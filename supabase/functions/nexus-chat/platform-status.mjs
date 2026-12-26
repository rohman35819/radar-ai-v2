export function buildPlatformSnapshot(platformOverview, platformOverviewError) {
  if (platformOverviewError || !platformOverview) {
    const rawCode = typeof platformOverviewError?.code === "string"
      ? platformOverviewError.code
      : null;
    const diagnosticCode = rawCode && /^[A-Z0-9_]{1,32}$/.test(rawCode)
      ? rawCode
      : null;
    const scopedRpcMissing = diagnosticCode === "PGRST202" || diagnosticCode === "42883";
    return {
      status: "PARTIAL",
      source: "server",
      registry_status: diagnosticCode === "42501"
        ? "ACCESS_SCOPE_BLOCKED"
        : scopedRpcMissing
          ? "SCOPED_RPC_NOT_DEPLOYED"
          : "NOT_VERIFIED",
      ...(diagnosticCode ? { registry_error_code: diagnosticCode } : {}),
      note: "The platform registry could not be verified for this session. This is not evidence that RADAR AI, its agents, divisions, or workers are unavailable. Report only the unverified registry scope; do not generalize this result into a platform outage."
    };
  }

  const ownerScoped = platformOverview.scope === "owner"
    && platformOverview.data_boundary === "OWNER_SCOPED_ONLY_NO_CROSS_OWNER_DATA";
  return {
    status: "VERIFIED",
    source: "live Supabase NEXUS registry",
    registry_scope: ownerScoped ? "OWNER_SCOPED" : "UNKNOWN",
    data_boundary: ownerScoped ? "OWNER_SCOPED_ONLY_NO_CROSS_OWNER_DATA" : "NOT_DECLARED",
    generated_at: platformOverview.generated_at,
    runtime: platformOverview.runtime,
    task_scope: ownerScoped ? "CURRENT_OWNER_ONLY" : "UNKNOWN",
    audit_scope: ownerScoped ? "CURRENT_OWNER_TASKS_ONLY" : "UNKNOWN",
    ...(typeof platformOverview.task_count === "number"
      ? { owner_task_count: platformOverview.task_count } : {}),
    ...(ownerScoped && typeof platformOverview.task_audit_count === "number"
      ? { owner_task_audit_count: platformOverview.task_audit_count } : {}),
    ...(ownerScoped && platformOverview.audit_summary
      ? { audit_summary: platformOverview.audit_summary } : {}),
    ...(ownerScoped && platformOverview.failure_summary
      ? {
          failure_summary: platformOverview.failure_summary,
          recent_errors: (Array.isArray(platformOverview.recent_errors)
            ? platformOverview.recent_errors.slice(0, 10) : [])
        } : {}),
    ...(platformOverview.monitoring
      ? {
          monitoring: {
            worker_last_tick_at: platformOverview.monitoring.worker_last_tick_at ?? null,
            worker_tick_count_24h: platformOverview.monitoring.worker_tick_count_24h ?? 0,
            worker_observed: platformOverview.monitoring.worker_observed === true,
            scheduler_observed_from_audit: platformOverview.monitoring.scheduler_observed_from_audit === true,
            worker_activity: platformOverview.monitoring.worker_observed === true
              ? "OBSERVED_IN_AUDIT" : "NOT_OBSERVED_IN_AUDIT",
            note: platformOverview.monitoring.note ??
              "Runtime flags are configuration, not proof of active execution."
          }
        } : {}),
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
    withdrawals: "PROHIBITED",
    scope_note: ownerScoped
      ? "Agent registry, runtime flags and worker.tick metadata are global non-sensitive metadata. Task counts, audit summaries and recent_errors are restricted to the current owner's tasks and must not be presented as platform-wide totals. Runtime flags are configuration, not proof that a worker or scheduler is active; report worker_activity only from observed audit evidence."
      : "Registry scope was not declared by the source; do not present these counts as platform-wide."
  };
}

 
const PLATFORM_WIDE_OUTAGE_CLAIM = /\bUNAVAILABLE\b|seluruh\s+(?:sistem|platform)|platform\s+(?:saat ini\s+)?(?:tidak dapat|sedang tidak)|semua\s+(?:antrian|agen|divisi|worker)\b.{0,80}\b(?:tidak|gagal|mati|unavailable)|tidak ada\s+(?:tugas|pekerjaan)\b.{0,100}\b(?:karena|akibat|sebab)\b.{0,60}\b(?:unavailable|platform|queue|antrian|worker)\b/i;

export function guardPlatformClaims(answer, platformSnapshot) {
  if (platformSnapshot?.status !== "PARTIAL" || typeof answer !== "string") return answer;
  if (!PLATFORM_WIDE_OUTAGE_CLAIM.test(answer)) return answer;
  const code = platformSnapshot.registry_error_code
    ? " (" + platformSnapshot.registry_error_code + ")"
    : "";
  return "Bos Besar, saya koreksi: saya tidak memiliki bukti bahwa seluruh RADAR AI sedang UNAVAILABLE. " +
    "Yang terverifikasi hanya pemeriksaan registry yang belum berhasil untuk sesi ini" + code + ". " +
    "Kegagalan membaca registry bukan bukti bahwa queue, worker, atau semua divisi sedang mati. " +
    "Karena snapshot belum lengkap, saya belum dapat memastikan seluruh agen/divisi maupun menyimpulkan tidak ada pekerjaan yang berjalan. " +
    "Saya perlu melaporkan status yang belum terverifikasi secara terpisah, bukan mengarang kondisi platform.";
}
