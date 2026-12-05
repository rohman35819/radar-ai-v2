import {
  buildAtomicPaperPayload,
  type AtomicPaperPayloadInput,
  type AtomicPaperPayload,
} from './atomic-ledger-payload.mts';

export interface PaperLedgerRpcClient {
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: unknown }>;
}

export interface AtomicPaperCommitResult {
  readonly status: 'completed' | 'replayed';
  readonly task_id: string;
  readonly revision?: number;
  readonly equity_usd?: number;
}

/** Single RPC boundary: PostgreSQL owns atomicity, idempotency, finalization and audit. */
export async function commitAtomicPaperCycle(
  client: PaperLedgerRpcClient,
  input: AtomicPaperPayloadInput,
  lease: { readonly worker: string; readonly fencing_token: number },
): Promise<AtomicPaperCommitResult> {
  if (!client || typeof client.rpc !== 'function') throw new Error('PAPER_RPC_CLIENT_INVALID');
  if (!lease || typeof lease.worker !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(lease.worker)
    || !Number.isInteger(lease.fencing_token) || lease.fencing_token < 1) {
    throw new Error('PAPER_RPC_LEASE_INVALID');
  }
  const payload: AtomicPaperPayload = buildAtomicPaperPayload(input);
  const { data, error } = await client.rpc('nexus_commit_paper_cycle', {
    p_task_id: payload.p_task_id,
    p_worker: lease.worker,
    p_fencing_token: lease.fencing_token,
    p_intent: payload.p_intent,
    p_fill: payload.p_fill,
    p_state: payload.p_state,
  });
  if (error) throw new Error('PAPER_RPC_COMMIT_FAILED');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('PAPER_RPC_RESPONSE_INVALID');
  const result = data as Record<string, unknown>;
  if ((result.status !== 'completed' && result.status !== 'replayed')
    || result.task_id !== input.task_id
    || (result.revision !== undefined && (!Number.isInteger(result.revision) || Number(result.revision) < 1))) {
    throw new Error('PAPER_RPC_RESPONSE_INVALID');
  }
  return {
    status: result.status,
    task_id: input.task_id,
    ...(typeof result.revision === 'number' ? { revision: result.revision } : {}),
    ...(typeof result.equity_usd === 'number' ? { equity_usd: result.equity_usd } : {}),
  };
}
