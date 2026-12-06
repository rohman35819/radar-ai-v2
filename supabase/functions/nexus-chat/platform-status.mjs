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

 
const PLATFORM_WIDE_OUTAGE_CLAIM = /\\bUNAVAILABLE\\b|seluruh\\s+(?:sistem|platform)|platform\\s+(?:saat ini\\s+)?(?:tidak dapat|sedang tidak)|semua\\s+(?:antrian|agen|divisi|worker)\\b.{0,80}\\b(?:tidak|gagal|mati|unavailable)|tidak ada\\s+(?:tugas|pekerjaan)\\b.{0,100}\\b(?:karena|akibat|sebab)\\b.{0,60}\\b(?:unavailable|platform|queue|antrian|worker)\\b/i;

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
