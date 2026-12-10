const SYMBOL_PATTERN = /\b([A-Z0-9]{2,15})\s*(?:\/|-)?\s*USDT\b/i;
const TIMEFRAME_PATTERNS = [
  [/\b(M5|M15|M30|H1|H4|D1|W1)\b/i, "token"],
  [/\b(5|15|30)\s*(?:m|min|mins|minute|minutes|menit)\b/i, "minutes"],
  [/\btime\s*(?:frame|prime)\s*(5|15|30)\b/i, "minutes"],
  [/\b(1\s*(?:w|week|weeks|minggu)|weekly|mingguan)\b/i, "weekly"],
];
function extractSymbol(value) {
  const match = value.match(SYMBOL_PATTERN);
  return match ? (match[1] + "USDT").toUpperCase() : null;
}
function extractTimeframe(value) {
  for (const [pattern, kind] of TIMEFRAME_PATTERNS) {
    const match = value.match(pattern);
    if (!match) continue;
    if (kind === "token") return match[1].toUpperCase();
    if (kind === "weekly") return "W1";
    return "M" + match[1];
  }
  return null;
}
export function extractQuantRequest(content, priorMessages = []) {
  const directSymbol = extractSymbol(content);
  const directTimeframe = extractTimeframe(content);
  const hasAnalysisIntent = /\b(long|short|buy|sell|beli|jual|arah|sinyal|signal|analisis|analisa|scan|evaluasi|cek|lihat|sambungkan|hubungkan|otomatisasi)\b/i.test(content);
  const directRequest = Boolean(directSymbol && directTimeframe && hasAnalysisIntent);
  const confirmation = /^(?:coba|ya|lanjut|silakan|proses|kerjakan|gas|ok|oke|boleh|setuju)(?:[.,!\s]|$)/i.test(content.trim());
  const previousOffer = [...priorMessages].reverse().find((message) => message.role === "assistant")?.content ?? "";
  const confirmedOffer = confirmation && /quant\.analyze/i.test(previousOffer)
    && /(?:memulai|melanjutkan|jalankan|proses|kirim)/i.test(previousOffer);
  if (!directRequest && !confirmedOffer) return { shouldDispatch: false, symbol: null, timeframe: null, reason: "no_explicit_market_analysis_request" };
  const context = confirmedOffer ? [...priorMessages.slice(-12).map((message) => message.content ?? ""), content].join(" ") : content;
  const symbol = directSymbol ?? extractSymbol(context);
  const timeframe = directTimeframe ?? extractTimeframe(context);
  if (!symbol || !timeframe) return { shouldDispatch: false, symbol: null, timeframe: null, reason: "symbol_or_timeframe_missing" };
  return { shouldDispatch: true, symbol, timeframe, reason: directRequest ? "explicit_market_analysis" : "confirmed_prior_quant_offer" };
}
