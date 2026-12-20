export type NeuralesKind = "REQ" | "RES" | "EVT" | "ACK" | "ERR";
export type NeuralesOperation =
  | "SYS.PING" | "SYS.STATUS" | "AGENT.DISCOVER" | "AGENT.ROUTE"
  | "TASK.SUBMIT" | "TASK.CLAIM" | "TASK.PROGRESS" | "TASK.COMPLETE"
  | "TASK.FAIL" | "MEM.READ" | "MEM.WRITE" | "AUDIT.APPEND";

export interface NeuralesMessage {
  v: "N1";
  id: string;
  ts: string;
  src: string;
  dst: string;
  kind: NeuralesKind;
  op: NeuralesOperation;
  cid: string;
  body: Record<string, unknown>;
  ttl_ms?: number;
  seq?: number;
  trace?: string;
  idem?: string;
  authz?: string;
}
export interface NeuralesOptions {
  maxBytes?: number;
  authenticatedSource?: string;
  expectedDestination?: string;
  nowMs?: number;
}
export class NeuralesError extends Error {
  code: string;
}
export const VERSION: "N1";
export const KINDS: readonly NeuralesKind[];
export const OPERATIONS: readonly NeuralesOperation[];
export const DEFAULT_MAX_BYTES: number;
export function validateEnvelope(message: unknown, options?: NeuralesOptions): NeuralesMessage;
export function encode(message: NeuralesMessage, options?: NeuralesOptions): string;
export function decode(input: string, options?: NeuralesOptions): NeuralesMessage;
export function createMessage(fields: Partial<Omit<NeuralesMessage, "v" | "ts" | "cid" | "body">> & {
  id: string;
  src: string;
  dst: string;
  kind: NeuralesKind;
  op: NeuralesOperation;
  ts?: string;
  cid?: string;
  body?: Record<string, unknown>;
}): NeuralesMessage;
