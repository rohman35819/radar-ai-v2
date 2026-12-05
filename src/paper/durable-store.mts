/**
 * Durable, dependency-free paper trading state and intent ledger (Divisi 01/03/05/07).
 *
 * Server-side only. Every write goes through an atomic temp-file + rename,
 * mutations are serialized in-process, and all records are strictly validated
 * before being persisted or returned. The control gate defaults to paused and
 * kill_switch=true, so an absent or corrupt file can never enable entries.
 *
 * This store owns no network client, no exchange credentials and no live order
 * path. PaperState must always remain paperOnly=true and liveTrading=false.
 */
import type { PaperState } from '../quant/quantFeeder.ts';

export class PaperDurableError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'PaperDurableError';
    this.code = code;
  }
}

export interface PaperFs {
  readFile(path: string): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

export interface PaperControl {
  readonly paused: boolean;
  readonly kill_switch: boolean;
  readonly reason: string;
  readonly changed_by: string;
  readonly changed_at: string;
}

export interface PaperIntent {
  readonly idempotency_key: string;
  readonly intent_id: string;
  readonly symbol: string;
  readonly side: 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT';
  readonly reference_price: number;
  readonly quantity: number;
  readonly created_at: string;
  readonly provenance_ref: string;
  readonly status: 'recorded' | 'rejected';
}

export interface PaperFill {
  readonly fill_id: string;
  readonly intent_id: string;
  readonly symbol: string;
  readonly side: 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT';
  readonly quantity: number;
  readonly reference_price: number;
  readonly execution_price: number;
  readonly fee_usd: number;
  readonly slippage_usd: number;
  readonly realized_pnl_usd: number;
  readonly margin_usd?: number;
  readonly leverage?: number;
  readonly notional_usd?: number;
  readonly position_id?: string;
  readonly timestamp: string;
  readonly provenance_ref: string;
}

export interface PaperAuditEvent {
  readonly id: string;
  readonly timestamp: string;
  readonly event: string;
  readonly actor: string;
  readonly detail: string;
}

interface StateEnvelope {
  readonly schema_version: 1;
  readonly saved_at: string;
  readonly revision: number;
  readonly state: PaperState;
}

export interface PaperCycleCommit {
  readonly intent: PaperIntent;
  readonly fill: PaperFill;
  readonly state: PaperState;
}

interface CycleEnvelope extends PaperCycleCommit {
  readonly schema_version: 1;
  readonly committed_at: string;
  readonly revision: number;
}

const SCHEMA = 1;
const MAX_INTENTS = 500;
// Matches the default $10,000 paper capital and 10% gross-notional policy.
const MAX_PAPER_NOTIONAL_USD = 1_000;
const MAX_AUDIT = 1000;
const SECRET = /sk-[A-Za-z0-9_-]{16,}|sb_secret_[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}/i;

function fail(code: string): never { throw new PaperDurableError(code); }

function isIso(value: unknown): value is string {
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}

function isPaperState(value: unknown): value is PaperState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  if (s.paperOnly !== true || s.liveTrading !== false) return false;
  if (s.status !== 'SCANNING' && s.status !== 'SIGNAL_CONFIRMED') return false;
  if (typeof s.equityUsd !== 'number' || !Number.isFinite(s.equityUsd) || s.equityUsd <= 0) return false;
  if (typeof s.realisedPnlUsd !== 'number' || !Number.isFinite(s.realisedPnlUsd)) return false;
  if (typeof s.lastEvaluatedAt !== 'number' || !Number.isFinite(s.lastEvaluatedAt)) return false;
  return Array.isArray(s.openPositions) && s.openPositions.length <= 200
    && Array.isArray(s.log) && s.log.length <= 200
    && Array.isArray(s.equityCurve) && s.equityCurve.length <= 5000;
}

function isControl(value: unknown): value is PaperControl {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  return typeof c.paused === 'boolean' && typeof c.kill_switch === 'boolean'
    && typeof c.reason === 'string' && c.reason.length <= 512
    && typeof c.changed_by === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(c.changed_by)
    && isIso(c.changed_at);
}

function isIntent(value: unknown): value is PaperIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const i = value as Record<string, unknown>;
  return typeof i.idempotency_key === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(i.idempotency_key)
    && typeof i.intent_id === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(i.intent_id)
    && typeof i.symbol === 'string' && /^[A-Z0-9]{5,20}$/.test(i.symbol)
    && (i.side === 'ENTRY_LONG' || i.side === 'ENTRY_SHORT' || i.side === 'EXIT')
    && typeof i.reference_price === 'number' && Number.isFinite(i.reference_price) && i.reference_price > 0
    && typeof i.quantity === 'number' && Number.isFinite(i.quantity) && (i.status === 'rejected' ? i.quantity >= 0 : i.quantity > 0)
    && isIso(i.created_at) && typeof i.provenance_ref === 'string' && i.provenance_ref.length <= 512
    && !SECRET.test(i.provenance_ref) && (i.status === 'recorded' || i.status === 'rejected');
}

function isFill(value: unknown): value is PaperFill {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const f = value as Record<string, unknown>;
  return typeof f.fill_id === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(f.fill_id)
    && typeof f.intent_id === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(f.intent_id)
    && typeof f.symbol === 'string' && /^[A-Z0-9]{5,20}$/.test(f.symbol)
    && (f.side === 'ENTRY_LONG' || f.side === 'ENTRY_SHORT' || f.side === 'EXIT')
    && typeof f.quantity === 'number' && Number.isFinite(f.quantity) && f.quantity > 0
    && typeof f.reference_price === 'number' && Number.isFinite(f.reference_price) && f.reference_price > 0
    && typeof f.execution_price === 'number' && Number.isFinite(f.execution_price) && f.execution_price > 0
    && typeof f.fee_usd === 'number' && Number.isFinite(f.fee_usd) && f.fee_usd >= 0
    && typeof f.slippage_usd === 'number' && Number.isFinite(f.slippage_usd) && f.slippage_usd >= 0
    && typeof f.realized_pnl_usd === 'number' && Number.isFinite(f.realized_pnl_usd)
    && isIso(f.timestamp) && typeof f.provenance_ref === 'string' && f.provenance_ref.length <= 512
    && !SECRET.test(f.provenance_ref);
}

function isAudit(value: unknown): value is PaperAuditEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const a = value as Record<string, unknown>;
  return typeof a.id === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(a.id)
    && isIso(a.timestamp) && typeof a.event === 'string' && a.event.length <= 64
    && typeof a.actor === 'string' && a.actor.length <= 96
    && typeof a.detail === 'string' && a.detail.length <= 512 && !SECRET.test(a.detail);
}

function parseJson(text: string, code: string): unknown {
  try { return JSON.parse(text); } catch { fail(code); }
}

export interface PaperDurableStore {
  initialize(): Promise<PaperControl>;
  load(): Promise<{ state: PaperState; control: PaperControl; revision: number } | null>;
  save(state: PaperState): Promise<number>;
  getControl(): Promise<PaperControl>;
  setControl(patch: { paused?: boolean; kill_switch?: boolean }, actor: string, reason: string): Promise<PaperControl>;
  recordIntent(intent: PaperIntent): Promise<{ record: PaperIntent; duplicate: boolean }>;
  listIntents(): Promise<readonly PaperIntent[]>;
  recordFill(fill: PaperFill): Promise<{ record: PaperFill; duplicate: boolean }>;
  listFills(): Promise<readonly PaperFill[]>;
  commitCycle(commit: PaperCycleCommit): Promise<{ revision: number; duplicate: boolean }>;
  getCommittedCycle(idempotencyKey: string): Promise<{ revision: number; intent: PaperIntent; fill: PaperFill } | null>;
  appendAudit(event: PaperAuditEvent): Promise<void>;
  listAudit(): Promise<readonly PaperAuditEvent[]>;
}

export function createPaperDurableStore(options: {
  readonly dir: string;
  readonly fs: PaperFs;
  readonly now?: () => string;
}): PaperDurableStore {
  const dir = String(options.dir || '').trim().replace(/\/+$/, '');
  if (!dir || !/^\/|^[A-Za-z]:[\\/]/.test(dir)) fail('PAPER_STORE_INVALID_DIR');
  const fs = options.fs;
  if (!fs || typeof fs.readFile !== 'function' || typeof fs.writeFile !== 'function'
    || typeof fs.rename !== 'function' || typeof fs.mkdir !== 'function') fail('PAPER_STORE_INVALID_FS');
  const now = options.now || (() => new Date().toISOString());
  const statePath = `${dir}/paper-state.json`;
  const controlPath = `${dir}/paper-control.json`;
  const intentsPath = `${dir}/paper-intents.json`;
  const fillsPath = `${dir}/paper-fills.json`;
  const cyclesPath = `${dir}/paper-cycle-commits.json`;
  const auditPath = `${dir}/paper-audit.json`;
  let chain: Promise<unknown> = Promise.resolve();
  let tempCounter = 0;
  const serialize = async <T,>(work: () => Promise<T>): Promise<T> => {
    const result = chain.then(work);
    chain = result.catch(() => undefined);
    return result;
  };

  const read = async (path: string, code: string): Promise<unknown | null> => {
    let text: string;
    try { text = await fs.readFile(path); } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return null;
      fail(code);
    }
    if (!text || !text.trim()) fail(code);
    return parseJson(text, code);
  };

  const write = async (path: string, value: unknown): Promise<void> => {
    const payload = `${JSON.stringify(value, null, 2)}\n`;
    const temp = `${path}.${(tempCounter += 1)}.tmp`;
    try {
      await fs.writeFile(temp, payload);
      await fs.rename(temp, path);
    } catch { fail('PAPER_STORE_WRITE_FAILED'); }
  };

  const readCycles = async (): Promise<CycleEnvelope[]> => {
    const value = await read(cyclesPath, 'PAPER_STORE_CYCLES_CORRUPT');
    if (value === null) return [];
    if (!Array.isArray(value) || value.length > MAX_INTENTS) fail('PAPER_STORE_CYCLES_CORRUPT');
    for (const row of value) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) fail('PAPER_STORE_CYCLES_CORRUPT');
      const item = row as Record<string, unknown>;
      if (item.schema_version !== SCHEMA || !isIso(item.committed_at)
        || !Number.isInteger(item.revision) || Number(item.revision) < 1
        || !isIntent(item.intent) || !isFill(item.fill) || !isPaperState(item.state)) fail('PAPER_STORE_CYCLES_CORRUPT');
    }
    return value as CycleEnvelope[];
  };

  const defaultControl = (): PaperControl => ({
    paused: true, kill_switch: true, reason: 'initially disabled',
    changed_by: 'migration', changed_at: now(),
  });

  const readControl = async (): Promise<PaperControl> => {
    const value = await read(controlPath, 'PAPER_STORE_CONTROL_CORRUPT');
    if (value === null) return defaultControl();
    if (!isControl(value)) fail('PAPER_STORE_CONTROL_CORRUPT');
    return value;
  };

  return {
    async initialize(): Promise<PaperControl> {
      return serialize(async () => {
        await fs.mkdir(dir);
        const control = await readControl();
        await write(controlPath, control);
        return control;
      });
    },
    async load() {
      return serialize(async () => {
        const value = await read(statePath, 'PAPER_STORE_STATE_CORRUPT');
        let saved: StateEnvelope | null = null;
        if (value !== null) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) fail('PAPER_STORE_STATE_CORRUPT');
          const envelope = value as Record<string, unknown>;
          if (envelope.schema_version !== SCHEMA || !isIso(envelope.saved_at)
            || typeof envelope.revision !== 'number' || !Number.isInteger(envelope.revision)
            || envelope.revision < 0 || !isPaperState(envelope.state)) fail('PAPER_STORE_STATE_CORRUPT');
          saved = envelope as unknown as StateEnvelope;
        }
        const cycles = await readCycles();
        const latest = cycles[cycles.length - 1];
        if (!saved && !latest) return null;
        const useCycle = Boolean(latest && (!saved || latest.revision >= saved.revision));
        return {
          state: useCycle ? latest!.state : saved!.state,
          control: await readControl(),
          revision: useCycle ? latest!.revision : saved!.revision,
        };
      });
    },
    async save(state: PaperState): Promise<number> {
      if (!isPaperState(state)) fail('PAPER_STORE_INVALID_STATE');
      return serialize(async () => {
        await fs.mkdir(dir);
        const previous = await read(statePath, 'PAPER_STORE_STATE_CORRUPT');
        const cycles = await readCycles();
        const stateRevision = previous && typeof previous === 'object' && !Array.isArray(previous)
          && Number.isInteger((previous as Record<string, unknown>).revision)
          ? Number((previous as Record<string, unknown>).revision) : 0;
        const revision = Math.max(stateRevision, cycles[cycles.length - 1]?.revision ?? 0) + 1;
        const envelope: StateEnvelope = { schema_version: SCHEMA, saved_at: now(), revision, state };
        await write(statePath, envelope);
        return revision;
      });
    },
    async getControl(): Promise<PaperControl> {
      return serialize(() => readControl());
    },
    async setControl(patch, actor, reason): Promise<PaperControl> {
      if (!patch || (patch.paused !== undefined && typeof patch.paused !== 'boolean')
        || (patch.kill_switch !== undefined && typeof patch.kill_switch !== 'boolean')
        || !/^[A-Za-z0-9._:-]{1,96}$/.test(actor) || typeof reason !== 'string' || !reason.trim()
        || reason.length > 512 || SECRET.test(reason)) fail('PAPER_STORE_INVALID_CONTROL');
      return serialize(async () => {
        const current = await readControl();
        const next: PaperControl = {
          paused: patch.paused ?? current.paused,
          kill_switch: patch.kill_switch ?? current.kill_switch,
          reason, changed_by: actor, changed_at: now(),
        };
        await write(controlPath, next);
        return next;
      });
    },
    async recordIntent(intent: PaperIntent) {
      if (!isIntent(intent)) fail('PAPER_STORE_INVALID_INTENT');
      return serialize(async () => {
        await fs.mkdir(dir);
        const value = await read(intentsPath, 'PAPER_STORE_INTENTS_CORRUPT');
        const rows: PaperIntent[] = value === null ? [] : Array.isArray(value) && value.every(isIntent)
          ? value as PaperIntent[] : fail('PAPER_STORE_INTENTS_CORRUPT');
        if (rows.length >= MAX_INTENTS) fail('PAPER_STORE_INTENTS_FULL');
        const existing = rows.find((row) => row.idempotency_key === intent.idempotency_key);
        if (existing) {
          if (existing.intent_id !== intent.intent_id || existing.symbol !== intent.symbol
            || existing.side !== intent.side || existing.reference_price !== intent.reference_price
            || existing.quantity !== intent.quantity) fail('PAPER_STORE_IDEMPOTENCY_CONFLICT');
          return { record: existing, duplicate: true };
        }
        const next = [...rows, intent];
        await write(intentsPath, next);
        return { record: intent, duplicate: false };
      });
    },
    async listIntents(): Promise<readonly PaperIntent[]> {
      return serialize(async () => {
        const value = await read(intentsPath, 'PAPER_STORE_INTENTS_CORRUPT');
        if (value !== null && (!Array.isArray(value) || !value.every(isIntent))) fail('PAPER_STORE_INTENTS_CORRUPT');
        const legacy = value === null ? [] : value as PaperIntent[];
        const cycles = await readCycles();
        const byKey = new Map(legacy.map((item) => [item.idempotency_key, item]));
        for (const cycle of cycles) byKey.set(cycle.intent.idempotency_key, cycle.intent);
        return [...byKey.values()];
      });
    },
    async recordFill(fill: PaperFill) {
      if (!isFill(fill)) fail('PAPER_STORE_INVALID_FILL');
      return serialize(async () => {
        await fs.mkdir(dir);
        const value = await read(fillsPath, 'PAPER_STORE_FILLS_CORRUPT');
        const rows: PaperFill[] = value === null ? [] : Array.isArray(value) && value.every(isFill)
          ? value as PaperFill[] : fail('PAPER_STORE_FILLS_CORRUPT');
        if (rows.length >= MAX_INTENTS) fail('PAPER_STORE_FILLS_FULL');
        const existing = rows.find((row) => row.fill_id === fill.fill_id);
        if (existing) {
          if (existing.intent_id !== fill.intent_id || existing.symbol !== fill.symbol
            || existing.side !== fill.side || existing.execution_price !== fill.execution_price
            || existing.quantity !== fill.quantity || existing.fee_usd !== fill.fee_usd) {
            fail('PAPER_STORE_FILL_CONFLICT');
          }
          return { record: existing, duplicate: true };
        }
        const next = [...rows, fill];
        await write(fillsPath, next);
        return { record: fill, duplicate: false };
      });
    },
    async listFills(): Promise<readonly PaperFill[]> {
      return serialize(async () => {
        const value = await read(fillsPath, 'PAPER_STORE_FILLS_CORRUPT');
        if (value !== null && (!Array.isArray(value) || !value.every(isFill))) fail('PAPER_STORE_FILLS_CORRUPT');
        const legacy = value === null ? [] : value as PaperFill[];
        const cycles = await readCycles();
        const byId = new Map(legacy.map((item) => [item.fill_id, item]));
        for (const cycle of cycles) byId.set(cycle.fill.fill_id, cycle.fill);
        return [...byId.values()];
      });
    },
    async commitCycle(commit: PaperCycleCommit): Promise<{ revision: number; duplicate: boolean }> {
      const marginUsd = commit?.fill?.margin_usd;
      const leverage = commit?.fill?.leverage;
      const notionalUsd = commit?.fill?.notional_usd;
      if (!commit || !isIntent(commit.intent) || !isFill(commit.fill) || !isPaperState(commit.state)
        || commit.intent.status !== 'recorded' || commit.intent.intent_id !== commit.fill.intent_id
        || commit.intent.symbol !== commit.fill.symbol || commit.intent.side !== commit.fill.side
        || commit.intent.reference_price !== commit.fill.reference_price
        || commit.intent.quantity !== commit.fill.quantity
        || typeof marginUsd !== 'number' || !Number.isFinite(marginUsd) || marginUsd <= 0
        || typeof leverage !== 'number' || !Number.isFinite(leverage) || leverage <= 0
        || typeof notionalUsd !== 'number' || !Number.isFinite(notionalUsd) || notionalUsd <= 0
        || Math.abs(notionalUsd - marginUsd * leverage) > 1e-6
        || notionalUsd > MAX_PAPER_NOTIONAL_USD + 1e-8) fail('PAPER_STORE_INVALID_CYCLE');
      return serialize(async () => {
        await fs.mkdir(dir);
        const cycles = await readCycles();
        const existing = cycles.find((row) => row.intent.idempotency_key === commit.intent.idempotency_key);
        if (existing) {
          if (JSON.stringify(existing.intent) !== JSON.stringify(commit.intent)
            || JSON.stringify(existing.fill) !== JSON.stringify(commit.fill)) fail('PAPER_STORE_CYCLE_CONFLICT');
          return { revision: existing.revision, duplicate: true };
        }
        if (cycles.length >= MAX_INTENTS) fail('PAPER_STORE_CYCLES_FULL');
        if (commit.fill.side === 'ENTRY_LONG' || commit.fill.side === 'ENTRY_SHORT') {
          const position = commit.state.openPositions.find((row) => row.id === commit.fill.position_id);
          if (!position || position.symbol !== commit.fill.symbol || position.quantity !== commit.fill.quantity
            || position.referenceEntryPrice !== commit.fill.reference_price
            || position.entryPrice !== commit.fill.execution_price
            || position.entryFeeUsd !== commit.fill.fee_usd
            || position.entrySlippageUsd !== commit.fill.slippage_usd
            || Math.abs(position.marginUsd - marginUsd) > 1e-6
            || Math.abs(position.notionalUsd - notionalUsd) > 1e-6
            || Math.abs(position.notionalUsd - position.quantity * position.entryPrice) > 1e-6
            || Math.abs(position.leverage - leverage) > 1e-9
            || (commit.fill.side === 'ENTRY_LONG' && position.side !== 'LONG')
            || (commit.fill.side === 'ENTRY_SHORT' && position.side !== 'SHORT')) fail('PAPER_STORE_CYCLE_POSITION_MISMATCH');
        } else {
          const trade = commit.state.log.find((row) => row.id === commit.fill.position_id);
          if (!trade || commit.state.openPositions.some((row) => row.id === commit.fill.position_id)
            || trade.symbol !== commit.fill.symbol || trade.quantity !== commit.fill.quantity
            || trade.referenceExitPrice !== commit.fill.reference_price
            || trade.exitPrice !== commit.fill.execution_price
            || trade.exitFeeUsd !== commit.fill.fee_usd
            || trade.exitSlippageUsd !== commit.fill.slippage_usd
            || trade.grossPnlUsd !== commit.fill.realized_pnl_usd
            || Math.abs(trade.pnlUsd - (trade.grossPnlUsd - trade.entryFeeUsd - trade.exitFeeUsd)) > 1e-8
            || Math.abs(trade.feeUsd - (trade.entryFeeUsd + trade.exitFeeUsd)) > 1e-8
            || Math.abs(trade.slippageUsd - (trade.entrySlippageUsd + trade.exitSlippageUsd)) > 1e-8
            || Math.abs(trade.marginUsd - marginUsd) > 1e-6
            || Math.abs(trade.notionalUsd - notionalUsd) > 1e-6
            || Math.abs(trade.notionalUsd - trade.quantity * trade.entryPrice) > 1e-6
            || Math.abs(trade.leverage - leverage) > 1e-9) fail('PAPER_STORE_CYCLE_POSITION_MISMATCH');
        }
        const previous = await read(statePath, 'PAPER_STORE_STATE_CORRUPT');
        const stateRevision = previous && typeof previous === 'object' && !Array.isArray(previous)
          && Number.isInteger((previous as Record<string, unknown>).revision)
          ? Number((previous as Record<string, unknown>).revision) : 0;
        const revision = Math.max(stateRevision, cycles[cycles.length - 1]?.revision ?? 0) + 1;
        const envelope: CycleEnvelope = { schema_version: SCHEMA, committed_at: now(), revision,
          intent: commit.intent, fill: commit.fill, state: commit.state };
        await write(cyclesPath, [...cycles, envelope]);
        return { revision, duplicate: false };
      });
    },
    async getCommittedCycle(idempotencyKey: string): Promise<{ revision: number; intent: PaperIntent; fill: PaperFill } | null> {
      if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
        fail('PAPER_STORE_INVALID_IDEMPOTENCY_KEY');
      }
      return serialize(async () => {
        const cycle = (await readCycles()).find((row) => row.intent.idempotency_key === idempotencyKey);
        return cycle ? { revision: cycle.revision, intent: cycle.intent, fill: cycle.fill } : null;
      });
    },
    async appendAudit(event: PaperAuditEvent): Promise<void> {
      if (!isAudit(event)) fail('PAPER_STORE_INVALID_AUDIT');
      return serialize(async () => {
        await fs.mkdir(dir);
        const value = await read(auditPath, 'PAPER_STORE_AUDIT_CORRUPT');
        const rows: PaperAuditEvent[] = value === null ? [] : Array.isArray(value) && value.every(isAudit)
          ? value as PaperAuditEvent[] : fail('PAPER_STORE_AUDIT_CORRUPT');
        if (rows.some((row) => row.id === event.id)) fail('PAPER_STORE_AUDIT_DUPLICATE');
        if (rows.length >= MAX_AUDIT) fail('PAPER_STORE_AUDIT_FULL');
        await write(auditPath, [...rows, event]);
      });
    },
    async listAudit(): Promise<readonly PaperAuditEvent[]> {
      return serialize(async () => {
        const value = await read(auditPath, 'PAPER_STORE_AUDIT_CORRUPT');
        if (value === null) return [];
        if (!Array.isArray(value) || !value.every(isAudit)) fail('PAPER_STORE_AUDIT_CORRUPT');
        return value as PaperAuditEvent[];
      });
    },
  };
}
