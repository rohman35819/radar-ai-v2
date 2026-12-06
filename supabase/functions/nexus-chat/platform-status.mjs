export function buildPlatformSnapshot(platformOverview, platformOverviewError) {
  if (platformOverviewError || !platformOverview) {
    const rawCode = typeof platformOverviewError?.code === "string"
      ? platformOverviewError.code
      : null;
    const diagnosticCode = rawCode && /^[A-Z0-9_]{1,32}$/.test(rawCode)
      ? rawCode
      : null;
    return {
      status: "PARTIAL",
      source: "server",
      registry_status: diagnosticCode === "42501" ? "ACCESS_SCOPE_BLOCKED" : "NOT_VERIFIED",
      ...(diagnosticCode ? { registry_error_code: diagnosticCode } : {}),
      note: "The platform registry could not be verified for this session. This is not evidence that RADAR AI, its agents, divisions, or workers are unavailable. Report only the unverified registry scope; do not generalize this result into a platform outage."
    };
  }

  return {
    status: "VERIFIED",
    source: "live Supabase NEXUS registry",
    generated_at: platformOverview.generated_at,
    runtime: platformOverview.runtime,
    registered_agents: (platformOverview.agents ?? []).map((agent) => ({
      division: agent.division_code,
      name: agent.name,
      status: agent.status,
      version: agent.version
    })),
    task_queue: (platformOverview.tasks ?? []).reduce((counts, task) => {
      const key = String(task.type) + ":" + String(task.status);
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    }, {}),
    quant_signal_mode: "PROPOSAL_ONLY_NO_ORDERS",
    exchange_order_adapter: "TESTNET_ONLY_READ_ONLY_PREFLIGHT_AVAILABLE_NO_ORDER_DISPATCH",
    exchange_preflight_mode: "READ_ONLY_PREFLIGHT_ONLY_NO_ORDERS",
    exchange_credentials: "NO_NEXUS_SCOPED_ORDER_CREDENTIALS_VERIFIED",
    live_orders: "OFF",
    withdrawals: "PROHIBITED"
  };
}
