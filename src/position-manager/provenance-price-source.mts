/**
 * Provenance bridge for public price ticks used by the paper Position Manager.
 *
 * A tick is only handed to the decision engine after a canonical, signed
 * `market-observation.v1` record has been durably appended to
 * `radar_market.market_observations`. If signing or persistence fails the tick
 * is discarded (fail closed). No private account field ever enters the payload.
 */
import {
  hasValidObservationChecksum, isMarketObservationV1, observationChecksum,
} from '../exchange/observation.mts';
import type { MarketObservationV1 } from '../exchange/observation.mts';
import type { PmPriceSource, PmTick } from './contracts.mts';
import type { PmQueryExecutor } from './sql-ledger.mts';

export interface PmObservationSink {
  append(observation: MarketObservationV1): Promise<{ readonly status: 'recorded' | 'duplicate' }>;
}

function asValue(raw: unknown): { status?: string } | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) as { status?: string }; } catch { return null; }
  }
  return typeof raw === 'object' ? raw as { status?: string } : null;
}

export class SqlObservationSink implements PmObservationSink {
  private readonly executor: PmQueryExecutor;

  constructor(executor: PmQueryExecutor) {
    if (!executor || typeof executor.query !== 'function') throw new Error('PM_OBSERVATION_EXECUTOR_INVALID');
    this.executor = executor;
  }

  async append(observation: MarketObservationV1): Promise<{ readonly status: 'recorded' | 'duplicate' }> {
    const rows = await this.executor.query(
      'SELECT radar_market.record_pm_observation($1::jsonb) AS result',
      [JSON.stringify(observation)]);
    const first = rows[0];
    const result = asValue(first ? Object.values(first)[0] : null);
    if (!result || (result.status !== 'recorded' && result.status !== 'duplicate')) {
      throw new Error('PM_OBSERVATION_WRITE_FAILED');
    }
    return { status: result.status };
  }
}

export interface ProvenancePriceSourceOptions {
  readonly inner: PmPriceSource;
  readonly sink: PmObservationSink;
  readonly now?: () => number;
  readonly max_freshness_ms?: number;
}

export class ProvenancePriceSource implements PmPriceSource {
  private readonly inner: PmPriceSource;
  private readonly sink: PmObservationSink;
  private readonly now: () => number;
  private readonly maxFreshnessMs: number;

  constructor(options: ProvenancePriceSourceOptions) {
    if (!options.inner || typeof options.inner.price !== 'function'
      || !options.sink || typeof options.sink.append !== 'function') {
      throw new Error('PM_PROVENANCE_DEPS_INVALID');
    }
    this.inner = options.inner;
    this.sink = options.sink;
    this.now = options.now ?? (() => Date.now());
    const max = options.max_freshness_ms ?? 90_000;
    if (!Number.isFinite(max) || max <= 0 || max > 300_000) throw new Error('PM_PROVENANCE_FRESHNESS_INVALID');
    this.maxFreshnessMs = max;
  }

  async price(symbol: string): Promise<PmTick | null> {
    const tick = await this.inner.price(symbol);
    if (!tick || tick.symbol !== symbol || !Number.isFinite(tick.price) || tick.price <= 0) return null;
    const nowMs = this.now();
    if (nowMs - tick.observed_at_ms > this.maxFreshnessMs || tick.observed_at_ms > nowMs) return null;
    const observedAt = new Date(tick.observed_at_ms).toISOString();
    const receivedAt = new Date(nowMs).toISOString();
    const signed = {
      schema_version: 'market-observation.v1' as const,
      source: 'binance:ticker',
      symbol,
      interval: '24h',
      observed_at: observedAt,
      received_at: receivedAt,
      is_complete: true,
      freshness: 'fresh' as const,
      payload: { observed_at: observedAt, price: tick.price },
    };
    const checksum = observationChecksum(signed);
    const observation = { ...signed, checksum, provenance_ref: checksum, payload_hash: checksum };
    if (!isMarketObservationV1(observation) || !hasValidObservationChecksum(observation)) return null;
    try {
      await this.sink.append(observation as MarketObservationV1);
    } catch {
      return null;
    }
    return tick;
  }
}
