/**
 * Position discovery (Divisi 03).
 *
 * The exchange snapshot is the authority for quantity and side. Plans are only
 * a reference for risk limits; a stale, malformed or unreachable snapshot is
 * never silently treated as an empty or safe position. Manual positions are
 * detected and reported, but are not auto-managed without an approved plan.
 */
import type { ExchangeAdapter } from '../protection/exchange-adapter.mts';
import { DurableStateStore } from '../protection/durable-store.mts';
import type {
  ApmPlan, DiscoveredPosition, DiscoveryIssue, DiscoveryResult,
} from './contracts.mts';
import { apmKey } from './contracts.mts';

export interface DiscoveryConfig {
  readonly adapter: ExchangeAdapter;
  readonly plans: readonly ApmPlan[];
  /** Explicit universe; manual positions can only be seen for these symbols. */
  readonly symbols: readonly string[];
  readonly now: () => number;
  readonly max_data_age_ms?: number;
}

function planFor(snapshot: { symbol: string; side: 'LONG' | 'SHORT'; position_mode: 'one-way' | 'hedge' },
  plans: readonly ApmPlan[]): ApmPlan | null {
  return plans.find((p) => p.symbol === snapshot.symbol && p.side === snapshot.side
    && p.position_mode === snapshot.position_mode) ?? null;
}

export async function discoverPositions(config: DiscoveryConfig): Promise<DiscoveryResult> {
  const positions: DiscoveredPosition[] = [];
  const issues: DiscoveryIssue[] = [];
  const seen = new Set<string>();
  const limit = config.max_data_age_ms ?? 15000;

  for (const symbol of new Set(config.symbols)) {
    let snapshot;
    try {
      snapshot = await config.adapter.readPosition(symbol);
    } catch (error) {
      issues.push({ symbol, code: 'EXCHANGE_UNAVAILABLE',
        detail: DurableStateStore.safeReason(error) });
      continue;
    }
    const observedAt = Date.parse(snapshot.observed_at);
    const problems: string[] = [];
    if (!Number.isFinite(observedAt)) problems.push('OBSERVATION_TIMESTAMP_INVALID');
    else if (config.now() - observedAt > limit) problems.push('STALE_POSITION_SNAPSHOT');
    if (!Number.isFinite(snapshot.quantity) || snapshot.quantity <= 0) problems.push('NO_OPEN_POSITION');
    if (!Number.isFinite(snapshot.mark_price) || snapshot.mark_price <= 0) problems.push('INVALID_MARK_PRICE');

    const key = apmKey(snapshot.symbol, snapshot.side, snapshot.position_mode);
    if (seen.has(key)) issues.push({ symbol, code: 'DUPLICATE_DISCOVERY', detail: key });
    seen.add(key);

    const plan = planFor(snapshot, config.plans);
    if (plan === null && problems.length === 0) problems.push('MANUAL_POSITION_REQUIRES_REVIEW');
    const origin: DiscoveredPosition['origin'] = problems.length > 0 && problems.some((p) => p !== 'MANUAL_POSITION_REQUIRES_REVIEW')
      ? 'unknown' : plan === null ? 'manual' : 'planned';
    positions.push({ position_key: key, snapshot, origin, plan_id: plan?.plan_id ?? null,
      observed_at: new Date(config.now()).toISOString(), issues: problems });
    for (const code of problems) issues.push({ symbol, code, detail: key });
  }
  return { positions, issues };
}
