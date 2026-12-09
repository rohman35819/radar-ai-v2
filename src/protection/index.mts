/** Public entry point for the RADAR AI V2 protection engine (paper/testnet only). */
export * from './contracts.mts';
export * from './capability-matrix.mts';
export * from './filters.mts';
export * from './exit-policy.mts';
export * from './risk-validator.mts';
export * from './risk-budget.mts';
export * from './exchange-adapter.mts';
export * from './durable-store.mts';
export * from './sql-protection-store.mts';
export * from './leased-worker.mts';
export * from './protection-engine.mts';
export * from './watchdog.mts';

import type { ExchangeAdapter } from './exchange-adapter.mts';
import type { SymbolFilters } from './contracts.mts';
import { DurableStateStore } from './durable-store.mts';
import type { StorageAdapter } from './durable-store.mts';
import { ProtectionEngine } from './protection-engine.mts';
import { Watchdog } from './watchdog.mts';
import type { ExitPolicyV1 } from './contracts.mts';

/** Orchestration factory: no network action, no live venue, no paid resource. */
export function createProtectionSystem(config: {
  readonly adapter: ExchangeAdapter;
  readonly storage: StorageAdapter;
  readonly filters: SymbolFilters;
  readonly now?: () => number;
  readonly policy?: ExitPolicyV1;
}) {
  const now = config.now ?? Date.now;
  const store = new DurableStateStore(config.storage);
  const engine = new ProtectionEngine({ adapter: config.adapter, store, filters: config.filters, now });
  const key = config.policy
    ? `${config.policy.symbol}|${config.policy.side}|${config.policy.position_mode}` : '';
  const watchdog = new Watchdog({ engine, adapter: config.adapter, policy: config.policy ?? null, key, now });
  return { store, engine, watchdog };
}
