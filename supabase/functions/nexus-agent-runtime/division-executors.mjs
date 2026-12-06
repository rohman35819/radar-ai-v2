// Pure, bounded division executors. They consume verified context only and never
// call paid providers, mutate production, read secrets, trade or withdraw.
export const EXECUTION_SCHEMA = 'division-execution.v1';

const cap = (value, max) => String(value ?? '').slice(0, max);
const redact = (value) => cap(value, 400)
  .replace(/(api[ _-]?key|password|secret|token|authorization|mnemonic|private[ _-]?key)\s*[:=]\s*\S+/gi, '$1=[REDACTED]');

function build(input, ctx, findings, recommendations, blockers, evidence, status) {
  const summary = findings.length
    ? `${input.division_code}: ${findings.length} verified observation(s); ${blockers.length} blocker(s).`
    : `${input.division_code}: no verified observations; ${blockers.length} blocker(s).`;
  return {
    schema_version: EXECUTION_SCHEMA,
    division_code: input.division_code,
    task_type: input.task_type,
    goal: cap(input.goal, 500),
    correlation_id: cap(input.correlation_id ?? '', 128),
    status,
    summary,
    findings: findings.slice(0, 8).map((f) => ({
      code: cap(f.code, 60),
      severity: ['info', 'warning', 'critical'].includes(f.severity) ? f.severity : 'info',
      detail: redact(f.detail),
      evidence: cap(f.evidence, 240),
    })),
    recommendations: recommendations.slice(0, 8).map((r) => redact(r)),
    blockers: blockers.slice(0, 8).map((b) => redact(b)),
    evidence: evidence.slice(0, 8).map((e) => ({ source: cap(e.source, 120), observed_at: cap(e.observed_at, 40) })),
    safety: {
      mode: 'OBSERVE_PROPOSE_ONLY',
      merge_code: false,
      deploy: false,
      change_permissions: false,
      read_secrets: false,
      execute_trade: false,
      withdraw: false,
    },
    generated_at: new Date().toISOString(),
  };
}

function insufficient(input, ctx, reason) {
  return build(input, ctx, [], [], [reason], [], 'INSUFFICIENT_DATA');
}

const healthDivisions = (ctx) => {
  const health = ctx.health;
  return Array.isArray(health?.divisions) ? health.divisions : null;
};

export function executeDivisionTask(input, ctx = {}) {
  if (!input || !/^0[1-8]$/.test(String(input.division_code ?? ''))) {
    return insufficient({ division_code: '00', task_type: 'unknown', goal: '' }, ctx, 'INVALID_DIVISION_CODE');
  }
  const now = new Date().toISOString();
  const findings = [];
  const recommendations = [];
  const blockers = [];
  const evidence = [];

  switch (input.division_code) {
    case '01': {
      const headers = ctx.publicHeaders;
      if (!headers || typeof headers !== 'object') return insufficient(input, ctx, 'PUBLIC_SECURITY_HEADERS_UNAVAILABLE');
      const required = [
        ['strict-transport-security', 'HSTS_MISSING', 'HSTS header is absent on the public application response.'],
        ['content-security-policy', 'CSP_MISSING', 'Content-Security-Policy header is absent.'],
        ['x-content-type-options', 'X_CONTENT_TYPE_OPTIONS_MISSING', 'MIME sniffing protection is absent.'],
        ['referrer-policy', 'REFERRER_POLICY_MISSING', 'Referrer-Policy header is absent.'],
      ];
      for (const [key, code, detail] of required) {
        const value = headers[key] ?? headers[key.toUpperCase()];
        if (!value) findings.push({ code, severity: 'warning', detail, evidence: key });
        else evidence.push({ source: key, observed_at: now });
      }
      recommendations.push('Keep secrets server-side; never expose credentials in headers, logs or chat.');
      recommendations.push('Any auth/permission change requires the owner approval gate and QA review.');
      return build(input, ctx, findings, recommendations, blockers, evidence, 'EXECUTED_PROPOSAL');
    }
    case '02': {
      const html = typeof ctx.publicHtml === 'string' ? ctx.publicHtml : '';
      if (!html) return insufficient(input, ctx, 'PUBLIC_PAGE_UNAVAILABLE');
      const tokens = ['nexus', 'market', 'quant', 'command'].filter((t) => html.toLowerCase().includes(t));
      findings.push({ code: 'PAGE_REACHABLE', severity: 'info', detail: `Public page returned ${html.length} bytes.`, evidence: 'GET /' });
      findings.push({ code: 'NAV_TOKENS', severity: 'info', detail: `Observed navigation tokens: ${tokens.join(',') || 'none'}.`, evidence: 'public HTML' });
      const versioned = /\?v=/.test(html);
      findings.push({
        code: versioned ? 'ASSET_VERSIONING_PRESENT' : 'ASSET_VERSIONING_MISSING',
        severity: versioned ? 'info' : 'warning',
        detail: versioned ? 'Dashboard assets carry a cache-busting version.' : 'No versioned asset reference was observed; stale CDN cache is possible.',
        evidence: 'public HTML',
      });
      recommendations.push('Preserve all existing menus and API contracts; validate any UI change on desktop and mobile.');
      evidence.push({ source: 'public page', observed_at: now });
      return build(input, ctx, findings, recommendations, blockers, evidence, 'EXECUTED_PROPOSAL');
    }
    case '03': {
      const status = ctx.exchangeStatus;
      if (!status || typeof status !== 'object') return insufficient(input, ctx, 'EXCHANGE_STATUS_UNAVAILABLE');
      const binance = status.exchanges?.binance;
      const adapter = binance?.order_adapter;
      if (!adapter) {
        blockers.push('ORDER_ADAPTER_NOT_PRESENT');
        return build(input, ctx, findings, recommendations, blockers, evidence, 'INSUFFICIENT_DATA');
      }
      findings.push({
        code: 'ADAPTER_ENVIRONMENT',
        severity: 'info',
        detail: `Reported environment=${String(adapter.environment ?? 'unknown')}; live_orders_supported=${String(adapter.live_orders_supported)}; live_trading_enabled=${String(adapter.live_trading_enabled)}.`,
        evidence: 'exchange status endpoint',
      });
      if (adapter.environment !== 'testnet' || adapter.live_orders_supported !== false || adapter.live_trading_enabled !== false) {
        findings.push({ code: 'EXCHANGE_SAFETY_CONTRACT', severity: 'critical', detail: 'Adapter safety contract failed: not testnet-only or live path enabled.', evidence: 'exchange status endpoint' });
      }
      if (adapter.configured !== true) blockers.push('TESTNET_CREDENTIALS_NOT_CONFIGURED');
      if (adapter.enabled !== true) blockers.push('TESTNET_ORDER_GATE_CLOSED');
      if (adapter.ready !== true) blockers.push('TESTNET_ADAPTER_NOT_READY');
      recommendations.push('Keep read-only market/account access; no order, withdrawal or secret in chat.');
      evidence.push({ source: 'exchange status endpoint', observed_at: now });
      return build(input, ctx, findings, recommendations, blockers, evidence, 'EXECUTED_PROPOSAL');
    }
    case '04': {
      const quant = ctx.quantResult;
      if (!quant || quant.status !== 'analysis_complete') return insufficient(input, ctx, 'QUANT_ANALYSIS_UNAVAILABLE');
      findings.push({
        code: 'QUANT_SIGNAL',
        severity: 'info',
        detail: `signal_state=${String(quant.snapshot?.signal_state ?? 'unknown')}; direction=${String(quant.snapshot?.direction ?? 'unknown')}; risk_filter=${String(quant.snapshot?.risk_filter_strength ?? 'unknown')}.`,
        evidence: 'quant agent result',
      });
      findings.push({
        code: 'QUANT_ENGINE',
        severity: 'info',
        detail: `formulas=${String(quant.engine?.formula_count ?? 0)}; evaluated=${String(quant.engine?.evaluated_count ?? 0)}; history_ready=${String(quant.engine?.history_ready_count ?? 0)}.`,
        evidence: 'quant agent result',
      });
      recommendations.push('Signals are deterministic proposals only; no paper, testnet or live order follows automatically.');
      evidence.push({ source: 'nexus-quant-agent', observed_at: now });
      return build(input, ctx, findings, recommendations, blockers, evidence, 'EXECUTED_PROPOSAL');
    }
    case '05': {
      const divisions = healthDivisions(ctx);
      if (!divisions) return insufficient(input, ctx, 'DIVISION_HEALTH_UNAVAILABLE');
      for (const d of divisions) {
        if (Number(d.agents ?? 0) < 1) findings.push({ code: 'AGENT_MISSING', severity: 'critical', detail: `Division ${d.division_code} has no approved agent.`, evidence: 'nexus_division_health' });
        if (Number(d.failed_tasks_24h ?? 0) > 0) findings.push({ code: 'RECENT_FAILURES', severity: 'warning', detail: `Division ${d.division_code}: ${d.failed_tasks_24h} failed/dead-letter task(s) in 24h.`, evidence: 'nexus_division_health' });
        if (Number(d.pending_escalations ?? 0) > 0) findings.push({ code: 'PENDING_ESCALATION', severity: 'warning', detail: `Division ${d.division_code}: ${d.pending_escalations} unresolved escalation(s).`, evidence: 'nexus_division_health' });
      }
      recommendations.push('Require independent QA before merge; keep GitHub CI, Hostless build and LIVE verification separate.');
      evidence.push({ source: 'nexus_division_health', observed_at: now });
      return build(input, ctx, findings, recommendations, blockers, evidence, 'EXECUTED_PROPOSAL');
    }
    case '06': {
      const divisions = healthDivisions(ctx);
      if (!divisions) return insufficient(input, ctx, 'DIVISION_HEALTH_UNAVAILABLE');
      const approved = divisions.filter((d) => Number(d.agents ?? 0) > 0).length;
      findings.push({ code: 'REGISTRY_COVERAGE', severity: approved === 8 ? 'info' : 'critical', detail: `${approved}/8 divisions have an approved agent.`, evidence: 'nexus_division_health' });
      findings.push({ code: 'WORKER_MODE', severity: 'info', detail: 'Queue execution is fenced with lease, heartbeat and first-wins result persistence.', evidence: 'nexus-agent-runtime' });
      if (approved < 8) blockers.push('REGISTRY_INCOMPLETE');
      recommendations.push('Keep concurrency 1, Rp0 budget, stage 0/1 and kill switch; enable routines only by owner decision.');
      evidence.push({ source: 'nexus_division_health', observed_at: now });
      return build(input, ctx, findings, recommendations, blockers, evidence, approved === 8 ? 'EXECUTED_PROPOSAL' : 'INSUFFICIENT_DATA');
    }
    case '07': {
      const stats = ctx.memoryStats;
      if (!stats || typeof stats !== 'object') return insufficient(input, ctx, 'MEMORY_STATS_UNAVAILABLE');
      findings.push({ code: 'MEMORY_SCOPES', severity: 'info', detail: `approved=${String(stats.approved ?? 0)}; division_records=${String(stats.division_records ?? 0)}; shared=${String(stats.shared ?? 0)}; stale=${String(stats.stale ?? 0)}.`, evidence: 'nexus.memory_records' });
      if (Number(stats.stale ?? 0) > 0) findings.push({ code: 'STALE_MEMORY', severity: 'warning', detail: `${stats.stale} approved memory record(s) are expired or past retention.`, evidence: 'nexus.memory_records' });
      recommendations.push('Store only durable facts; never transcript, reasoning logs or credentials; scope reads to own division plus shared.');
      evidence.push({ source: 'nexus.memory_records', observed_at: now });
      return build(input, ctx, findings, recommendations, blockers, evidence, 'EXECUTED_PROPOSAL');
    }
    case '08': {
      const docs = Array.isArray(ctx.knowledgeDocs) ? ctx.knowledgeDocs : [];
      if (!docs.length) return insufficient(input, ctx, 'PROCUREMENT_KNOWLEDGE_UNAVAILABLE');
      for (const doc of docs.slice(0, 5)) {
        findings.push({ code: 'TOOL_DOCUMENT', severity: 'info', detail: `${doc.title ?? 'untitled'} (${doc.source_uri ?? 'no source'})`, evidence: 'nexus.knowledge_documents' });
      }
      recommendations.push('Verify free-tier terms and quotas before recommending any tool; no paid activation or payment method.');
      evidence.push({ source: 'nexus.knowledge_documents', observed_at: now });
      return build(input, ctx, findings, recommendations, blockers, evidence, 'EXECUTED_PROPOSAL');
    }
    default:
      return insufficient(input, ctx, 'UNSUPPORTED_DIVISION');
  }
}
