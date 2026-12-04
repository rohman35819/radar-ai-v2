/** Public entry point for the RADAR AI V2 Autonomous Position Manager. */
export * from './contracts.mts';
export * from './lease-store.mts';
export * from './discovery.mts';
export * from './manager.mts';
export * from './worker-path.mts';

import type { ExchangeAdapter } from '../protection/exchange-adapter.mts';
import type { ApmPlan } from './contracts.mts';
import { AutonomousPositionManager } from './manager.mts';
import type { ApmConfig } from './manager.mts';

/** Factory: constructs an isolated APM with no network, worker or scheduler side effect. */
export function createApm(config: {
  readonly adapter: ExchangeAdapter;
  readonly plans: readonly ApmPlan[];
  readonly symbols: readonly string[];
  readonly store?: ApmConfig['store'];
  readonly now?: () => number;
  readonly worker_id?: string;
}) {
  return new AutonomousPositionManager({
    adapter: config.adapter, plans: config.plans, symbols: config.symbols,
    ...(config.store ? { store: config.store } : {}),
    ...(config.now ? { now: config.now } : {}),
    ...(config.worker_id ? { worker_id: config.worker_id } : {}),
  });
}
