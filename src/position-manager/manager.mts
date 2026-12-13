/**
 * Paper Position Manager (Sesi 2).
 *
 * Owns no money and no orders. It reads open virtual positions from the
 * database, prices them from a public read-only price source, derives exits,
 * and asks the fenced, atomic ledger RPC to record them. Restart recovery is
 * explicit: every cycle re-reads the database, so no RAM state is authoritative.
 */
import type {
  PmAccount, PmConfig, PmCycleReport, PmDashboard, PmDb, PmExit, PmFence,
  PmPosition, PmPriceSource, PmProposal,
} from './contracts.mts';
import { DEFAULT_PM_CONFIG, isPmConfig } from './contracts.mts';
import { accountIsPaperOnly, evaluatePlan, planFromProposal } from './exit-plan.mts';

export interface PaperPositionManagerOptions {
  readonly db: PmDb;
  readonly prices: PmPriceSource;
  readonly config?: PmConfig;
  readonly now?: () => number;
}

export class PaperPositionManager {
  private readonly db: PmDb;
  private readonly prices: PmPriceSource;
  private readonly config: PmConfig;
  private readonly now: () => number;
  private fence: PmFence | null = null;
  private processed = new Set<string>();
  private cycleNumber = 0;
  private stopped = false;

  constructor(options: PaperPositionManagerOptions) {
    if (!options.db || !options.prices) throw new Error('PM_MANAGER_DEPS_INVALID');
    const config = options.config ?? DEFAULT_PM_CONFIG;
    if (!isPmConfig(config)) throw new Error('PM_CONFIG_INVALID');
    this.db = options.db;
    this.prices = options.prices;
    this.config = config;
    this.now = options.now ?? (() => Date.now());
  }

  /** Drop all in-memory caches and re-read authoritative database state. */
  async recover(): Promise<readonly PmPosition[]> {
    this.processed = new Set<string>();
    this.fence = null;
    this.stopped = false;
    return this.db.listOpenPositions();
  }

  private async lease(): Promise<PmFence | null> {
    const nowMs = this.now();
    if (this.fence && nowMs < this.fence.expires_at_ms - 1_000) {
      if (await this.db.renew(this.fence, nowMs)) return this.fence;
      this.fence = null;
    }
    const claimed = await this.db.claim(this.config.lease_key, this.config.worker_id, this.config.lease_seconds, nowMs);
    this.fence = claimed;
    return claimed;
  }

  private safetyReasons(account: PmAccount): readonly string[] {
    if (!accountIsPaperOnly(account)) {
      return ['PAPER_SAFETY_VIOLATION'];
    }
    if (account.cash_usd < -1e-6) return ['VIRTUAL_BALANCE_NEGATIVE'];
    return [];
  }

  async cycle(): Promise<PmCycleReport> {
    this.cycleNumber += 1;
    const reasons: string[] = [];
    const processed: string[] = [];
    const report = (ok: boolean, positions: readonly PmPosition[] = []): PmCycleReport => ({
      ok, cycle: this.cycleNumber, processed, reasons: [...reasons], positions: [...positions],
    });
    if (this.stopped) { reasons.push('MANAGER_STOPPED'); return report(false); }

    let account: PmAccount;
    try { account = await this.db.readSafety(); }
    catch { reasons.push('ACCOUNT_UNAVAILABLE'); return report(false); }
    const unsafe = this.safetyReasons(account);
    if (unsafe.length > 0) { reasons.push(...unsafe); return report(false); }

    const fence = await this.lease();
    if (!fence) { reasons.push('LEASE_UNAVAILABLE'); return report(false); }

    let positions: readonly PmPosition[];
    try { positions = await this.db.listOpenPositions(); }
    catch { reasons.push('POSITIONS_UNAVAILABLE'); return report(false); }

    const nowMs = this.now();
    for (const position of positions) {
      if (this.processed.has(position.plan_id)) { reasons.push('ALREADY_PROCESSED'); continue; }
      this.processed.add(position.plan_id);
      let tick = null;
      try { tick = await this.prices.price(position.symbol); }
      catch { reasons.push('PRICE_SOURCE_ERROR'); continue; }
      if (!tick) { reasons.push('PRICE_UNAVAILABLE'); continue; }

      let decision;
      try { decision = evaluatePlan(position, tick, this.config, nowMs); }
      catch (error) { reasons.push(`DECISION_ERROR:${(error as Error).message}`); continue; }
      reasons.push(...decision.reasons);

      if (decision.exits.length > 0) {
        let result;
        try { result = await this.db.applyExits(position.plan_id, decision.exits, fence); }
        catch (error) { reasons.push(`EXIT_WRITE_FAILED:${(error as Error).message}`); continue; }
        if (result.status === 'rejected') reasons.push('EXIT_REJECTED');
        if (result.duplicates.length > 0) reasons.push('EXIT_DUPLICATE_SKIPPED');
        processed.push(position.plan_id);
      }
      if (decision.trailing) {
        let result;
        try {
          result = await this.db.setTrailingStop(position.plan_id, decision.trailing.stop_price, fence);
        } catch (error) { reasons.push(`TRAILING_WRITE_FAILED:${(error as Error).message}`); continue; }
        if (result.status === 'rejected') reasons.push('TRAILING_REJECTED');
      }
    }
    return report(reasons.length === 0 || reasons.every((reason) => /_HIT$/.test(reason)), positions);
  }

  /** Record an accepted/rejected proposal and, when accepted, open its virtual position. */
  async submitProposal(proposal: PmProposal): Promise<{
    readonly status: 'opened' | 'duplicate' | 'rejected' | 'recorded';
    readonly reasons: readonly string[];
  }> {
    const reasons: string[] = [];
    let account: PmAccount;
    try { account = await this.db.readSafety(); }
    catch { return { status: 'rejected', reasons: ['ACCOUNT_UNAVAILABLE'] }; }
    if (this.safetyReasons(account).length > 0) return { status: 'rejected', reasons: this.safetyReasons(account) };

    try {
      const recorded = await this.db.recordProposal(proposal);
      if (recorded.status === 'duplicate') return { status: 'duplicate', reasons: ['PROPOSAL_DUPLICATE'] };
      if (recorded.status === 'rejected') {
        return { status: 'rejected', reasons: [recorded.reason || 'PROPOSAL_REJECTED'] };
      }
    } catch (error) {
      return { status: 'rejected', reasons: [`PROPOSAL_WRITE_FAILED:${(error as Error).message}`] };
    }
    if (proposal.decision === 'REJECTED') {
      return { status: 'recorded', reasons: proposal.reasons.length > 0 ? proposal.reasons : ['PROPOSAL_REJECTED'] };
    }

    const planned = planFromProposal(proposal, account, this.config, this.now());
    if (!planned.ok) return { status: 'rejected', reasons: [...reasons, ...planned.reasons] };
    const fence = await this.lease();
    if (!fence) return { status: 'rejected', reasons: ['LEASE_UNAVAILABLE'] };
    try {
      const opened = await this.db.openPosition(planned.position, fence);
      if (opened.status === 'duplicate') return { status: 'duplicate', reasons: ['POSITION_DUPLICATE'] };
      if (opened.status === 'rejected') return { status: 'rejected', reasons: [opened.reason || 'POSITION_REJECTED'] };
    } catch (error) {
      return { status: 'rejected', reasons: [`POSITION_WRITE_FAILED:${(error as Error).message}`] };
    }
    this.processed.delete(planned.position.plan_id);
    return { status: 'opened', reasons: [] };
  }

  async snapshot(marks: Readonly<Record<string, number>>): Promise<PmDashboard> {
    return this.db.dashboard(marks);
  }

  async listEvents(limit: number): Promise<readonly PmExit[]> {
    return this.db.listEvents(limit);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.fence) {
      await this.db.release(this.fence).catch(() => undefined);
      this.fence = null;
    }
  }
}
