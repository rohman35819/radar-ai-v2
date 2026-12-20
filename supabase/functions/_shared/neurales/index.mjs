'use strict';

const VERSION = 'N1';
const KINDS = new Set(['REQ', 'RES', 'EVT', 'ACK', 'ERR']);
const OPERATIONS = new Set([
  'SYS.PING', 'SYS.STATUS', 'AGENT.DISCOVER', 'AGENT.ROUTE',
  'TASK.SUBMIT', 'TASK.CLAIM', 'TASK.PROGRESS', 'TASK.COMPLETE',
  'TASK.FAIL', 'MEM.READ', 'MEM.WRITE', 'AUDIT.APPEND'
]);
const REQUIRED = ['v', 'id', 'ts', 'src', 'dst', 'kind', 'op', 'cid', 'body'];
const OPTIONAL = ['ttl_ms', 'seq', 'trace', 'idem', 'authz'];
const ALLOWED = new Set([...REQUIRED, ...OPTIONAL]);
const DEFAULT_MAX_BYTES = 64 * 1024;
const encoder = new TextEncoder();

class NeuralesError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'NeuralesError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new NeuralesError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function boundedString(value, field, max = 160) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || value.trim() !== value) {
    fail('INVALID_FIELD', field + ' must be a non-empty trimmed string (max ' + max + ')');
  }
}

function validateEnvelope(message, options = {}) {
  if (!isRecord(message)) fail('INVALID_ENVELOPE', 'Message must be a JSON object');
  const unknown = Object.keys(message).filter((key) => !ALLOWED.has(key));
  if (unknown.length) fail('UNKNOWN_FIELD', 'Unknown envelope field: ' + unknown[0]);

  for (const key of REQUIRED) {
    if (!Object.prototype.hasOwnProperty.call(message, key)) fail('MISSING_FIELD', 'Missing field: ' + key);
  }
  if (message.v !== VERSION) fail('UNSUPPORTED_VERSION', 'Unsupported NEURALESE version');
  boundedString(message.id, 'id');
  boundedString(message.src, 'src');
  boundedString(message.dst, 'dst');
  boundedString(message.cid, 'cid');
  boundedString(message.op, 'op');
  if (!KINDS.has(message.kind)) fail('INVALID_KIND', 'Unsupported message kind');
  if (!OPERATIONS.has(message.op)) fail('UNKNOWN_OPERATION', 'Unsupported operation code');
  if (typeof message.ts !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(message.ts) ||
      !Number.isFinite(Date.parse(message.ts))) {
    fail('INVALID_TIMESTAMP', 'ts must be a valid UTC ISO-8601 timestamp');
  }
  if (!isRecord(message.body)) fail('INVALID_BODY', 'body must be a JSON object');

  for (const key of ['trace', 'idem', 'authz']) {
    if (message[key] !== undefined) boundedString(message[key], key, 256);
  }
  if (message.ttl_ms !== undefined && (!Number.isSafeInteger(message.ttl_ms) || message.ttl_ms < 1 || message.ttl_ms > 86400000)) {
    fail('INVALID_TTL', 'ttl_ms must be an integer from 1 to 86400000');
  }
  if (message.seq !== undefined && (!Number.isSafeInteger(message.seq) || message.seq < 0)) {
    fail('INVALID_SEQUENCE', 'seq must be a non-negative safe integer');
  }

  const maxBytes = options.maxBytes === undefined ? DEFAULT_MAX_BYTES : options.maxBytes;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) fail('INVALID_LIMIT', 'maxBytes must be a positive safe integer');
  const encoded = JSON.stringify(message);
  if (encoder.encode(encoded).byteLength > maxBytes) fail('PAYLOAD_TOO_LARGE', 'Message exceeds configured byte limit');

  if (options.authenticatedSource !== undefined && message.src !== options.authenticatedSource) {
    fail('SENDER_MISMATCH', 'Envelope src does not match authenticated transport identity');
  }
  if (options.expectedDestination !== undefined && message.dst !== options.expectedDestination) {
    fail('DESTINATION_MISMATCH', 'Message is not addressed to this receiver');
  }
  if (options.nowMs !== undefined && message.ttl_ms !== undefined) {
    const age = options.nowMs - Date.parse(message.ts);
    if (age > message.ttl_ms) fail('MESSAGE_EXPIRED', 'Message TTL has expired');
    if (age < -30000) fail('FUTURE_TIMESTAMP', 'Message timestamp is too far in the future');
  }
  return message;
}

function encode(message, options = {}) {
  validateEnvelope(message, options);
  return JSON.stringify(message);
}

function decode(input, options = {}) {
  if (typeof input !== 'string') fail('INVALID_INPUT', 'Encoded message must be a UTF-8 string');
  const maxBytes = options.maxBytes === undefined ? DEFAULT_MAX_BYTES : options.maxBytes;
  if (encoder.encode(input).byteLength > maxBytes) fail('PAYLOAD_TOO_LARGE', 'Message exceeds configured byte limit');
  let message;
  try {
    message = JSON.parse(input);
  } catch {
    fail('INVALID_JSON', 'Message is not valid JSON');
  }
  return validateEnvelope(message, options);
}

function createMessage(fields) {
  if (!isRecord(fields)) fail('INVALID_INPUT', 'Message fields must be an object');
  return {
    v: VERSION,
    id: fields.id,
    ts: fields.ts || new Date().toISOString(),
    src: fields.src,
    dst: fields.dst,
    kind: fields.kind,
    op: fields.op,
    cid: fields.cid || fields.id,
    ...(fields.ttl_ms === undefined ? {} : { ttl_ms: fields.ttl_ms }),
    ...(fields.seq === undefined ? {} : { seq: fields.seq }),
    ...(fields.trace === undefined ? {} : { trace: fields.trace }),
    ...(fields.idem === undefined ? {} : { idem: fields.idem }),
    ...(fields.authz === undefined ? {} : { authz: fields.authz }),
    body: fields.body === undefined ? {} : fields.body
  };
}

const KINDS_EXPORT = Object.freeze([...KINDS]);
const OPERATIONS_EXPORT = Object.freeze([...OPERATIONS]);

export {
  VERSION,
  KINDS_EXPORT as KINDS,
  OPERATIONS_EXPORT as OPERATIONS,
  DEFAULT_MAX_BYTES,
  NeuralesError,
  validateEnvelope,
  encode,
  decode,
  createMessage
};
