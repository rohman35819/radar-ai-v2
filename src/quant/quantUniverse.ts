/**
 * quantUniverse.ts — Daftar koin Quant Scanner (HAMBATAN 9 lanjutan).
 *
 * Urutan penting: koin besar tetap di paling atas, altcoin hasil scan nyata
 * mengikuti di bawahnya. Tidak ada simbol rekaan.
 *
 * Sumber altcoin: bukti cycle `quant.universe_scan` 8 Des 2026 (DB disposable),
 * scan `285e8dd6-6584-4621-9fca-5f4496762d81`, kandidat dari public Binance
 * USD-M `exchangeInfo` + 24h tickers dengan filter TRADING USDT perpetual,
 * quoteVolumeUsd >= 5.000.000, top-5 volume: BTC, ETH, SOL, ZEC, ZETA.
 * Lihat `RADAR_AI_MASTER_CONTEXT.md` bab 258.
 */

/** Koin besar yang sudah berada di daftar atas (feeder & proxy lama). */
export const CORE_UNIVERSE: readonly string[] = Object.freeze([
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT',
]);

/** Altcoin kecil yang benar-benar keluar dari hasil scan, bukan rekaan. */
export const SCANNED_UNIVERSE: readonly string[] = Object.freeze([
  'ZECUSDT', 'ZETAUSDT',
]);

/** Gabungkan tanpa duplikat; `core` selalu mendahului `scanned`. */
export function mergeUniverse(
  core: readonly string[],
  scanned: readonly string[],
): readonly string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const symbol of [...core, ...scanned]) {
    if (!/^[A-Z0-9]{2,15}USDT$/.test(symbol)) continue;
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    merged.push(symbol);
  }
  return Object.freeze(merged);
}

/** Universe yang dipakai feeder, proxy, dan visualizer. */
export const QUANT_UNIVERSE: readonly string[] = mergeUniverse(CORE_UNIVERSE, SCANNED_UNIVERSE);

/** Buktikan posisi relatif: core tidak tergusur oleh hasil scan. */
export function assertCoreOrder(universe: readonly string[]): boolean {
  const corePositions = CORE_UNIVERSE.map((symbol) => universe.indexOf(symbol));
  if (corePositions.some((index) => index < 0)) return false;
  const scanPositions = SCANNED_UNIVERSE.map((symbol) => universe.indexOf(symbol)).filter((index) => index >= 0);
  return Math.max(...corePositions) < Math.min(...scanPositions);
}
