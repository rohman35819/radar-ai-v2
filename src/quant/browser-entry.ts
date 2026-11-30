/**
 * Browser bootstrap untuk /quant.html — host canvas terpisah.
 *
 * Regenerasi bundle (zero runtime dependency, esbuild dipakai sekali saat build):
 *   npx --yes --package esbuild@0.25.12 esbuild src/quant/browser-entry.ts \
 *     --bundle --format=esm --target=es2022 --minify \
 *     --outfile=public/quant-live.js
 *
 * CSP aplikasi hanya mengizinkan connect-src 'self' + Supabase, jadi host
 * Binance langsung sengaja dikosongkan dan proxy same-origin dipakai. Jika proxy
 * gagal, feeder tetap fail-closed: status OFFLINE, tanpa petir dan tanpa entry.
 */
import { createQuantTradingStack } from './QuantTradingView.tsx';

declare global {
  interface Window {
    __nexusQuantStack?: ReturnType<typeof createQuantTradingStack>;
  }
}

function bootQuantLive(): void {
  const host = document.getElementById('quant-live-host');
  if (!host || window.__nexusQuantStack) return;
  try {
    window.__nexusQuantStack = createQuantTradingStack({
      container: host,
      feederConfig: {
        baseUrls: [],
        proxyBase: '/api/quant/binance',
        tickerRefreshMs: 20_000,
        klineRefreshMs: 120_000,
        maxRetries: 0,
        maxConcurrency: 5,
      },
      paperConfig: {
        signalThreshold: 0.65,
      },
    });
  } catch {
    // Visualisasi opsional: kegagalan init tidak boleh memutus menu Quant yang ada.
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootQuantLive, { once: true });
} else {
  bootQuantLive();
}
