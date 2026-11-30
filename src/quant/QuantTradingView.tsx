/**
 * QuantTradingView.tsx — NEXUS AI (radar-ai-v2) reactive canvas visualizer.
 *
 * TIDAK memakai JSX secara sengaja: komponen ini murni TypeScript + DOM/Canvas
 * agar dapat di-mount dari dashboard vanilla JS yang sudah ada tanpa React.
 * Ekstensi .tsx dipertahankan sesuai permintaan dan tetap lolos tsc strict.
 *
 * PEMAKAIAN:
 *   import { createQuantTradingStack } from './src/quant/QuantTradingView.tsx';
 *   const stack = createQuantTradingStack({ container: document.querySelector('#quant-root')! });
 *   // ... saat halaman ditutup:
 *   stack.destroy();
 *
 * Semua animasi (rotasi bola, aura, petir) digerakkan oleh data Binance Futures
 * publik dan hasil kalkulasi QuantFormulaEngine + PaperExecutionEngine.
 * PAPER ONLY — tidak ada order, kunci API, atau aksi finansional nyata.
 */
import {
  CATEGORY_LABELS,
  TIMEFRAMES,
  clamp,
  createDefaultEngine,
  type Candle,
  type EngineConfig,
  type FormulaCategory,
  type FormulaContext,
  type QuantFormulaEngine,
  type QuantSnapshot,
  type TimeframeId,
} from './quantEngine.ts';
import {
  BinanceFuturesFeeder,
  PaperExecutionEngine,
  type ExecutionEvent,
  type FeederConfig,
  type MarketSnapshot,
  type PaperConfig,
  type SymbolMarketData,
} from './quantFeeder.ts';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface QuantTheme {
  readonly background: string;
  readonly panel: string;
  readonly accent: string;
  readonly gold: string;
  readonly green: string;
  readonly red: string;
  readonly text: string;
  readonly muted: string;
  readonly line: string;
}

export const DEFAULT_THEME: QuantTheme = {
  background: '#060d1a',
  panel: '#0b1730',
  accent: '#5ad8ff',
  gold: '#ffd47a',
  green: '#5ce6a8',
  red: '#ff7b8a',
  text: '#e7edf7',
  muted: '#8fa3bf',
  line: '#1c3050',
};

export interface QuantTradingViewOptions {
  readonly container: HTMLElement;
  readonly engine: QuantFormulaEngine;
  readonly feeder: BinanceFuturesFeeder;
  readonly executor: PaperExecutionEngine;
  readonly symbol?: string;
  readonly theme?: Partial<QuantTheme>;
  readonly tickMs?: number;
}

interface BoltPoint {
  readonly x: number;
  readonly y: number;
}

interface Bolt {
  readonly id: string;
  readonly points: readonly BoltPoint[];
  readonly createdAt: number;
  readonly durationMs: number;
  readonly outward: boolean;
  readonly label: string;
  readonly warning: boolean;
}

interface LogEntry {
  readonly event: ExecutionEvent;
  readonly localTime: string;
}

const CATEGORY_KEYS: readonly FormulaCategory[] = [
  'return_momentum_volatility',
  'mean_reversion_statarb',
  'simulation_greeks_risk',
];

const TAU = Math.PI * 2;

/** Aman: tidak menjalankan kode user, hanya membaca metric engine yang sudah ada. */
type PluginMetric = 'sharpe' | 'momentum' | 'correlation' | 'volatility';

const PLUGIN_PROBES: Readonly<Record<PluginMetric, (context: FormulaContext) => number | null>> = {
  sharpe: (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.sharpe : null,
  momentum: (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.rollingMomentum : null,
  correlation: (ctx) => ctx.features.assetAlignedReturns.length >= ctx.config.minSamples ? ctx.features.correlation : null,
  volatility: (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.annualisedVolatility : null,
};

const PLUGIN_CATEGORIES: Readonly<Record<PluginMetric, FormulaCategory>> = {
  sharpe: 'return_momentum_volatility',
  momentum: 'return_momentum_volatility',
  correlation: 'mean_reversion_statarb',
  volatility: 'return_momentum_volatility',
};

const FEATURE_CYCLE_MS = 2600;

/** Bench mark benua dalam koordinat normal [0..1] untuk peta digital redup. */
const CONTINENTS: readonly (readonly (readonly [number, number])[])[] = [
  [[0.04, 0.18], [0.12, 0.12], [0.20, 0.16], [0.23, 0.27], [0.16, 0.36], [0.13, 0.46], [0.09, 0.36], [0.05, 0.27]],
  [[0.18, 0.48], [0.24, 0.46], [0.28, 0.56], [0.26, 0.70], [0.22, 0.86], [0.19, 0.72], [0.17, 0.60]],
  [[0.42, 0.17], [0.52, 0.14], [0.56, 0.22], [0.50, 0.30], [0.44, 0.28], [0.40, 0.23]],
  [[0.43, 0.34], [0.55, 0.32], [0.58, 0.44], [0.54, 0.62], [0.48, 0.76], [0.44, 0.62], [0.41, 0.46]],
  [[0.55, 0.14], [0.72, 0.10], [0.88, 0.18], [0.92, 0.30], [0.84, 0.38], [0.70, 0.34], [0.60, 0.28], [0.55, 0.22]],
  [[0.80, 0.62], [0.90, 0.60], [0.93, 0.72], [0.86, 0.79], [0.79, 0.72]],
];

// ---------------------------------------------------------------------------
// Styles (self-contained, scoped, tidak mengubah CSS dashboard existing)
// ---------------------------------------------------------------------------

const STYLE_ID = 'nq-quant-trading-view-styles';

const CSS = `
.nq-root{--nq-bg:#060d1a;--nq-panel:#0b1730;--nq-accent:#5ad8ff;--nq-gold:#ffd47a;--nq-green:#5ce6a8;--nq-red:#ff7b8a;--nq-text:#e7edf7;--nq-muted:#8fa3bf;--nq-line:#1c3050;
 position:relative;background:transparent;color:var(--nq-text);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;box-sizing:border-box}
.nq-stage{position:relative;min-width:0;min-height:720px;border:1px solid rgba(90,216,255,.18);border-radius:14px;overflow:hidden;background:radial-gradient(circle at 50% 48%,#0d2340 0%,#060d1a 62%)}
.nq-canvas{display:block;width:100%;height:100%;position:absolute;inset:0}
.nq-hud{position:absolute;left:50%;transform:translateX(-50%);top:13px;display:flex;justify-content:center;gap:8px;pointer-events:none;flex-wrap:wrap;max-width:calc(100% - 24px)}
.nq-hud-card{background:rgba(7,20,36,.58);border:1px solid rgba(90,216,255,.22);border-radius:9px;padding:7px 10px;min-width:116px;backdrop-filter:blur(6px)}
.nq-hud-card small{display:block;font-size:9px;letter-spacing:1px;color:var(--nq-muted)}
.nq-hud-card b{display:block;font-size:17px;margin-top:4px;letter-spacing:-.5px}
.nq-hud-card.left b{color:var(--nq-accent)}.nq-hud-card.good b{color:var(--nq-green)}.nq-hud-card.bad b{color:var(--nq-red)}
.nq-badge{display:inline-block;font-size:9px;letter-spacing:1px;border:1px solid var(--nq-gold);color:var(--nq-gold);border-radius:6px;padding:5px 8px;background:#ffd47a12}
.nq-foot{position:absolute;left:50%;transform:translateX(-50%);bottom:12px;text-align:center;font-size:9px;color:var(--nq-muted);line-height:1.6;pointer-events:none;white-space:nowrap}
.nq-fallback{position:absolute;left:50%;top:74px;transform:translateX(-50%);max-width:calc(100% - 32px);text-align:center;font-size:9px;line-height:1.6;color:var(--nq-gold);border:1px solid var(--nq-gold);border-radius:8px;background:rgba(70,48,10,.72);padding:7px 10px;pointer-events:none;display:none;z-index:4}
.nq-fallback.visible{display:block}
.nq-overlay{position:absolute;z-index:3;background:rgba(7,20,36,.58);border:1px solid rgba(90,216,255,.20);border-radius:11px;backdrop-filter:blur(7px);padding:10px;box-shadow:0 10px 26px rgba(0,0,0,.28)}
.nq-overlay-tf{top:104px;left:16px;width:238px;max-height:310px;overflow:auto}
.nq-overlay-coins{top:104px;right:16px;width:250px;max-height:350px;overflow:auto}
.nq-overlay-registry{bottom:54px;left:16px;width:262px;max-height:328px;overflow:auto}
.nq-overlay-log{bottom:54px;right:16px;width:300px;max-height:310px;overflow:auto}
.nq-overlay .nq-head{margin-bottom:7px}
.nq-overlay .nq-head h3{font-size:9px;letter-spacing:.9px}
.nq-overlay .nq-head span{font-size:8px}
.nq-block{border:0;background:transparent;padding:0;min-width:0}
.nq-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
.nq-head h3{margin:0;font-size:11px;letter-spacing:1.2px;color:var(--nq-text)}
.nq-head span{font-size:9px;color:var(--nq-muted)}
.nq-tfs{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:5px}
.nq-tf{border:1px solid var(--nq-line);background:#071425;color:var(--nq-muted);border-radius:7px;padding:8px 2px;font:inherit;font-size:10px;cursor:pointer}
.nq-tf.active,.nq-tf:hover{border-color:var(--nq-accent);color:var(--nq-accent);background:#5ad8ff12}
.nq-coin{display:grid;grid-template-columns:64px 1fr 52px;gap:7px;align-items:center;border-top:1px solid rgba(90,216,255,.14);padding:6px 0;cursor:pointer}
.nq-coin:first-of-type{border-top:0}
.nq-coin.active .nq-sym{color:var(--nq-accent)}
.nq-sym{font-size:11px;font-weight:700;color:var(--nq-text)}
.nq-sym small{display:block;font-size:8px;color:var(--nq-muted);font-weight:400}
.nq-mini{width:100%;height:34px;display:block}
.nq-score{text-align:right;font-size:13px;font-weight:700}
.nq-score small{display:block;font-size:8px;font-weight:400;color:var(--nq-muted)}
.nq-bars{display:grid;gap:7px}
.nq-bar-row{display:grid;grid-template-columns:1fr auto;gap:4px 8px;font-size:9px;color:var(--nq-muted)}
.nq-bar-row b{color:var(--nq-text);font-size:9px}
.nq-track{grid-column:1/-1;height:5px;border-radius:4px;background:#071425;border:1px solid var(--nq-line);overflow:hidden}
.nq-fill{height:100%;background:linear-gradient(90deg,var(--nq-red),var(--nq-gold),var(--nq-accent))}
.nq-log{display:grid;gap:6px;max-height:168px;overflow:auto}
.nq-log-row{display:grid;grid-template-columns:52px 70px 1fr;gap:6px;font-size:9px;border-bottom:1px dashed var(--nq-line);padding-bottom:5px;color:var(--nq-muted)}
.nq-log-row b{color:var(--nq-text)}
.nq-log-row.win b{color:var(--nq-green)}.nq-log-row.loss b{color:var(--nq-red)}
.nq-log-empty{font-size:9px;color:var(--nq-muted);line-height:1.6}
.nq-registry{display:grid;gap:3px;max-height:168px;overflow:auto}
.nq-registry-row{display:grid;grid-template-columns:1fr 48px 44px;gap:6px;align-items:center;font-size:9px;border-bottom:1px dashed var(--nq-line);padding:5px 0;color:var(--nq-muted)}
.nq-registry-row b{color:var(--nq-text);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nq-registry-row em{font-style:normal;color:var(--nq-gold);text-align:right}
.nq-registry-row span{text-align:right;color:var(--nq-accent)}
.nq-plugin-form{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:9px}
.nq-plugin-form select,.nq-plugin-form input{background:#071425;color:var(--nq-text);border:1px solid var(--nq-line);border-radius:6px;padding:6px;font:inherit;font-size:9px}
.nq-plugin-form input{width:62px}
.nq-plugin-form button{border:1px solid var(--nq-accent);background:transparent;color:var(--nq-accent);border-radius:6px;padding:6px 8px;font:inherit;font-size:9px;cursor:pointer}
.nq-registry-hint{font-size:8px;color:var(--nq-muted);line-height:1.6;margin-top:7px}
.nq-registry-hint code{color:var(--nq-accent)}
@media(max-width:1180px){.nq-overlay-tf{width:210px}.nq-overlay-coins{width:220px}.nq-overlay-registry{width:226px}.nq-overlay-log{width:252px}.nq-hud-card{min-width:104px}}
@media(max-width:900px){.nq-stage{min-height:0;height:auto;padding-top:470px}.nq-canvas{height:470px;bottom:auto}.nq-hud{top:10px}.nq-fallback{top:68px}.nq-overlay{position:relative;top:auto;bottom:auto;left:auto;right:auto;width:auto;max-height:none;margin:9px 12px}.nq-foot{position:relative;left:auto;transform:none;bottom:auto;margin:10px 12px;text-align:left;white-space:normal}}
`;

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

// ---------------------------------------------------------------------------
// Small DOM helpers
// ---------------------------------------------------------------------------

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pointInPolygon(x: number, y: number, polygon: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const first = polygon[i];
    const second = polygon[j];
    if (!first || !second) continue;
    const xi = first[0];
    const yi = first[1];
    const xj = second[0];
    const yj = second[1];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function formatScore(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
}

// ---------------------------------------------------------------------------
// Canvas painter
// ---------------------------------------------------------------------------

class CanvasPainter {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D | null;

  public constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
  }

  public resize(): void {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width * ratio));
    const height = Math.max(1, Math.floor(rect.height * ratio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.context?.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  public drawWorldMap(width: number, height: number): void {
    const ctx = this.context;
    if (!ctx) return;
    const columns = 76;
    const rows = 34;
    ctx.fillStyle = '#24456b';
    for (let row = 0; row < rows; row += 1) {
      const y = (row + 0.5) / rows;
      for (let column = 0; column < columns; column += 1) {
        const x = (column + 0.5) / columns;
        if (!CONTINENTS.some((polygon) => pointInPolygon(x, y, polygon))) continue;
        const flicker = (Math.sin(column * 12.9898 + row * 78.233) + 1) / 2;
        ctx.globalAlpha = 0.08 + flicker * 0.16;
        ctx.fillRect(x * width - 1, y * height - 1, 2, 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#112844';
    ctx.lineWidth = 1;
    for (let i = 1; i < 12; i += 1) {
      ctx.beginPath();
      ctx.moveTo((i / 12) * width, 0);
      ctx.lineTo((i / 12) * width, height);
      ctx.stroke();
    }
    for (let i = 1; i < 8; i += 1) {
      ctx.beginPath();
      ctx.moveTo(0, (i / 8) * height);
      ctx.lineTo(width, (i / 8) * height);
      ctx.stroke();
    }
  }

  public drawCore(
    width: number,
    height: number,
    rotation: number,
    volatilityIntensity: number,
    score: number,
    featured: { readonly name: string; readonly normalized: number } | null,
    activeCount: number,
    totalCount: number,
    now: number,
  ): { x: number; y: number } {
    const ctx = this.context;
    const centerX = width / 2;
    const centerY = height / 2 + 10;
    const radius = Math.max(70, Math.min(width, height) * 0.27);
    if (!ctx) return { x: centerX, y: centerY };

    const aura = ctx.createRadialGradient(centerX, centerY, radius * 0.6, centerX, centerY, radius * 1.9);
    aura.addColorStop(0, `rgba(90,216,255,${0.10 + volatilityIntensity * 0.22})`);
    aura.addColorStop(0.55, `rgba(90,216,255,${0.04 + volatilityIntensity * 0.10})`);
    aura.addColorStop(1, 'rgba(90,216,255,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius * 1.9, 0, TAU);
    ctx.fill();

    for (let i = 0; i < 3; i += 1) {
      const arcRadius = radius * (1.12 + i * 0.16);
      const start = now * 0.0007 * (i + 1) + i * 1.7;
      ctx.strokeStyle = `rgba(255,212,122,${(0.12 + volatilityIntensity * 0.35) / (i + 1)})`;
      ctx.lineWidth = 1 + volatilityIntensity;
      ctx.beginPath();
      ctx.arc(centerX, centerY, arcRadius, start, start + 1.1 + volatilityIntensity * 1.4);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, TAU);
    ctx.clip();
    const body = ctx.createRadialGradient(
      centerX - radius * 0.35, centerY - radius * 0.35, radius * 0.05,
      centerX, centerY, radius,
    );
    body.addColorStop(0, '#183a63');
    body.addColorStop(0.55, '#0b2340');
    body.addColorStop(1, '#05101f');
    ctx.fillStyle = body;
    ctx.fillRect(centerX - radius, centerY - radius, radius * 2, radius * 2);

    ctx.lineWidth = 1;
    for (const latitude of [-1.05, -0.52, 0, 0.52, 1.05]) {
      const scaled = radius * Math.cos(latitude);
      ctx.strokeStyle = 'rgba(90,216,255,0.20)';
      ctx.beginPath();
      ctx.ellipse(centerX, centerY + radius * Math.sin(latitude) * 0.95, scaled, radius * 0.16 * Math.cos(latitude), 0, 0, TAU);
      ctx.stroke();
    }
    for (let meridian = 0; meridian < 12; meridian += 1) {
      const angle = (meridian / 12) * Math.PI + rotation;
      const scaled = Math.abs(Math.cos(angle)) * radius;
      ctx.strokeStyle = `rgba(90,216,255,${0.07 + 0.16 * Math.abs(Math.cos(angle))})`;
      ctx.beginPath();
      ctx.ellipse(centerX, centerY, scaled, radius, 0, 0, TAU);
      ctx.stroke();
    }

    // Satu cuplikan rumus aktif, crossfade halus antar siklus — bukan semua teks sekaligus.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (featured) {
      const phase = (now % FEATURE_CYCLE_MS) / FEATURE_CYCLE_MS;
      const fade = clamp(Math.min(phase / 0.18, (1 - phase) / 0.18), 0, 1);
      ctx.globalAlpha = fade * 0.94;
      ctx.fillStyle = featured.normalized >= 0 ? '#9ff0ff' : '#ffd0a0';
      ctx.font = 'bold 12px ui-monospace, monospace';
      ctx.fillText(featured.name, centerX, centerY - 11);
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText(formatScore(featured.normalized), centerX, centerY + 8);
      ctx.globalAlpha = 1;
    }

    const coreGlow = ctx.createRadialGradient(centerX, centerY, 1, centerX, centerY, radius * 0.3);
    coreGlow.addColorStop(0, score >= 0 ? 'rgba(90,216,255,0.95)' : 'rgba(255,190,120,0.95)');
    coreGlow.addColorStop(1, 'rgba(90,216,255,0)');
    ctx.fillStyle = coreGlow;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius * 0.3, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = `rgba(90,216,255,${0.35 + volatilityIntensity * 0.45})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, TAU);
    ctx.stroke();
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = '#8fa3bf';
    ctx.textAlign = 'center';
    ctx.fillText('NEXUS · QUANT CORE', centerX, centerY + radius + 20);
    ctx.fillStyle = '#ffd47a';
    ctx.fillText(`${activeCount}/${totalCount} FORMULA AKTIF`, centerX, centerY + radius + 36);
    return { x: centerX, y: centerY };
  }

  public drawBolts(bolts: readonly Bolt[], now: number): void {
    const ctx = this.context;
    if (!ctx) return;
    for (const bolt of bolts) {
      const progress = clamp((now - bolt.createdAt) / bolt.durationMs, 0, 1);
      if (progress >= 1) continue;
      const points = bolt.outward ? bolt.points : [...bolt.points].reverse();
      const visibleCount = Math.max(2, Math.floor(progress * points.length));
      const alpha = 1 - progress * 0.55;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowBlur = 18;
      ctx.shadowColor = bolt.warning ? '#ff7b8a' : '#5ad8ff';
      ctx.strokeStyle = bolt.warning ? '#ff7b8a' : '#5ad8ff';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      for (let i = 0; i < visibleCount; i += 1) {
        const point = points[i];
        if (!point) continue;
        if (i === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
      ctx.shadowBlur = 8;
      ctx.shadowColor = '#ffd47a';
      ctx.strokeStyle = bolt.warning ? '#ffd0d5' : '#ffd47a';
      ctx.lineWidth = 1;
      ctx.stroke();
      const head = points[visibleCount - 1];
      if (head) {
        ctx.fillStyle = bolt.warning ? '#ff7b8a' : '#ffd47a';
        ctx.beginPath();
        ctx.arc(head.x, head.y, 3.5, 0, TAU);
        ctx.fill();
      }
      const tail = points[points.length - 1];
      if (tail) {
        ctx.font = 'bold 10px ui-monospace, monospace';
        ctx.textAlign = 'left';
        ctx.fillStyle = bolt.warning ? '#ff7b8a' : '#ffd47a';
        ctx.fillText(bolt.label, tail.x + 8, tail.y - 6);
      }
      ctx.restore();
    }
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export class QuantTradingView {
  private readonly options: QuantTradingViewOptions;
  private readonly theme: QuantTheme;
  private readonly root: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly painter: CanvasPainter;
  private readonly hudScore: HTMLElement;
  private readonly hudDirection: HTMLElement;
  private readonly hudVolatility: HTMLElement;
  private readonly hudFeed: HTMLElement;
  private readonly fallbackNotice: HTMLElement;
  private readonly timeframesHost: HTMLElement;
  private readonly coinsHost: HTMLElement;
  private readonly barsHost: HTMLElement;
  private readonly registryHost: HTMLElement;
  private readonly registryCount: HTMLElement;
  private readonly pluginMetric: HTMLSelectElement;
  private readonly pluginWeight: HTMLInputElement;
  private readonly logHost: HTMLElement;
  private readonly coinRows = new Map<string, HTMLElement>();
  private readonly miniCanvases = new Map<string, HTMLCanvasElement>();
  private readonly scoreNodes = new Map<string, HTMLElement>();
  private readonly timeframeButtons = new Map<TimeframeId, HTMLButtonElement>();
  private readonly snapshots = new Map<string, QuantSnapshot>();
  private readonly bolts: Bolt[] = [];
  private readonly logs: LogEntry[] = [];
  private readonly unsubscribeFeeder: () => void;
  private readonly unsubscribeExecutor: () => void;
  private readonly observer: ResizeObserver | null;
  private timer: number | null = null;
  private frame: number | null = null;
  private rotation = 0;
  private lastFrameAt = 0;
  private latestFeed: MarketSnapshot;
  private activeTimeframe: TimeframeId = 'M5';
  private activeSymbol: string;
  private formulaTotal = 0;
  private pluginCounter = 0;
  private destroyed = false;

  public constructor(options: QuantTradingViewOptions) {
    this.options = options;
    this.theme = { ...DEFAULT_THEME, ...(options.theme ?? {}) };
    ensureStyles();
    const symbols = options.feeder.getConfig().symbols;
    this.activeSymbol = options.symbol ?? symbols[0] ?? 'BTCUSDT';
    this.latestFeed = options.feeder.getSnapshot();

    this.root = element('div', 'nq-root');
    this.root.style.setProperty('--nq-bg', this.theme.background);
    this.root.style.setProperty('--nq-panel', this.theme.panel);
    this.root.style.setProperty('--nq-accent', this.theme.accent);
    this.root.style.setProperty('--nq-gold', this.theme.gold);
    this.root.style.setProperty('--nq-green', this.theme.green);
    this.root.style.setProperty('--nq-red', this.theme.red);
    this.root.style.setProperty('--nq-text', this.theme.text);
    this.root.style.setProperty('--nq-muted', this.theme.muted);
    this.root.style.setProperty('--nq-line', this.theme.line);

    this.stage = element('div', 'nq-stage');
    this.canvas = element('canvas', 'nq-canvas');
    this.stage.appendChild(this.canvas);
    this.painter = new CanvasPainter(this.canvas);

    const hud = element('div', 'nq-hud');
    const scoreCard = element('div', 'nq-hud-card left');
    scoreCard.appendChild(element('small', undefined, 'COMPOSITE ALPHA'));
    this.hudScore = element('b', undefined, '+0.00');
    scoreCard.appendChild(this.hudScore);
    const directionCard = element('div', 'nq-hud-card');
    directionCard.appendChild(element('small', undefined, 'SINYAL'));
    this.hudDirection = element('b', undefined, 'SCANNING');
    directionCard.appendChild(this.hudDirection);
    const volatilityCard = element('div', 'nq-hud-card');
    volatilityCard.appendChild(element('small', undefined, 'RV TAHUNAN'));
    this.hudVolatility = element('b', undefined, '0.0%');
    volatilityCard.appendChild(this.hudVolatility);
    const feedCard = element('div', 'nq-hud-card');
    feedCard.appendChild(element('small', undefined, 'DATA FEED'));
    this.hudFeed = element('b', undefined, 'IDLE');
    feedCard.appendChild(this.hudFeed);
    hud.append(scoreCard, directionCard, volatilityCard, feedCard);
    this.stage.appendChild(hud);

    this.fallbackNotice = element('div', 'nq-fallback');
    this.stage.appendChild(this.fallbackNotice);

    const foot = element('div', 'nq-foot');
    foot.append(
      element('div', undefined, 'PAPER ONLY · ISOLATED MARGIN · NO LIVE ORDER'),
      element('div', undefined, 'TP +3.0% / ATR · SL −1.5% · COOLDOWN AKTIF · THRESHOLD 0.65'),
    );
    this.stage.appendChild(foot);

    const overlayTf = element('div', 'nq-overlay nq-overlay-tf');
    const overlayCoins = element('div', 'nq-overlay nq-overlay-coins');
    const overlayRegistry = element('div', 'nq-overlay nq-overlay-registry');
    const overlayLog = element('div', 'nq-overlay nq-overlay-log');
    const tfBlock = element('section', 'nq-block');
    const tfHead = element('div', 'nq-head');
    tfHead.append(element('h3', undefined, 'MULTI-TIMEFRAME'), element('span', undefined, 'BINANCE FUTURES'));
    tfBlock.appendChild(tfHead);
    this.timeframesHost = element('div', 'nq-tfs');
    tfBlock.appendChild(this.timeframesHost);

    const coinBlock = element('section', 'nq-block');
    const coinHead = element('div', 'nq-head');
    coinHead.append(element('h3', undefined, 'COIN SCANNER'), element('span', undefined, 'CANDLESTICK LIVE'));
    coinBlock.appendChild(coinHead);
    this.coinsHost = element('div');
    coinBlock.appendChild(this.coinsHost);

    const scoreBlock = element('section', 'nq-block');
    const scoreHead = element('div', 'nq-head');
    scoreHead.append(element('h3', undefined, 'SKOR KATEGORI'), element('span', undefined, 'AKTIF'));
    scoreBlock.appendChild(scoreHead);
    this.barsHost = element('div', 'nq-bars');
    scoreBlock.appendChild(this.barsHost);

    const formulaBlock = element('section', 'nq-block');
    const formulaHead = element('div', 'nq-head');
    this.registryCount = element('span', undefined, '0/0 AKTIF');
    formulaHead.append(element('h3', undefined, 'FORMULA REGISTRY'), this.registryCount);
    formulaBlock.appendChild(formulaHead);
    this.registryHost = element('div', 'nq-registry');
    formulaBlock.appendChild(this.registryHost);

    const pluginForm = element('div', 'nq-plugin-form');
    this.pluginMetric = element('select');
    for (const metric of ['sharpe', 'momentum', 'correlation', 'volatility']) {
      const option = element('option', undefined, metric.toUpperCase());
      option.value = metric;
      this.pluginMetric.appendChild(option);
    }
    this.pluginWeight = element('input');
    this.pluginWeight.type = 'number';
    this.pluginWeight.min = '0.1';
    this.pluginWeight.max = '5';
    this.pluginWeight.step = '0.1';
    this.pluginWeight.value = '0.5';
    const addPlugin = element('button', undefined, '+ Daftarkan plugin');
    addPlugin.type = 'button';
    addPlugin.addEventListener('click', () => this.registerPlugin());
    pluginForm.append(this.pluginMetric, this.pluginWeight, addPlugin);
    formulaBlock.appendChild(pluginForm);
    const hint = element('div', 'nq-registry-hint');
    hint.appendChild(document.createTextNode('Tambah rumus tanpa menyentuh bola: '));
    hint.appendChild(element('code', undefined, 'engine.registerFormula({ id, name, category, weight, evaluate })'));
    formulaBlock.appendChild(hint);

    const logBlock = element('section', 'nq-block');
    const logHead = element('div', 'nq-head');
    logHead.append(element('h3', undefined, 'LOG EKSEKUSI OTOMATIS'), element('span', undefined, 'PAPER'));
    logBlock.appendChild(logHead);
    this.logHost = element('div', 'nq-log');
    logBlock.appendChild(this.logHost);

    overlayTf.append(tfBlock, scoreBlock);
    overlayCoins.appendChild(coinBlock);
    overlayRegistry.appendChild(formulaBlock);
    overlayLog.appendChild(logBlock);
    this.stage.append(overlayTf, overlayCoins, overlayRegistry, overlayLog);
    this.root.appendChild(this.stage);
    options.container.appendChild(this.root);

    this.buildTimeframes();
    this.buildCoins(symbols);
    this.buildBars();
    this.buildRegistry();

    this.unsubscribeFeeder = options.feeder.subscribe((snapshot) => {
      this.latestFeed = snapshot;
      this.hudFeed.textContent = snapshot.status.toUpperCase();
      const degraded = snapshot.status === 'degraded';
      const offline = snapshot.status === 'offline';
      this.fallbackNotice.classList.toggle('visible', degraded || offline);
      this.fallbackNotice.textContent = offline
        ? 'DATA FEED OFFLINE · MENAMPILKAN DATA TERAKHIR · TIDAK ADA SINYAL BARU DIBUKA'
        : degraded
          ? 'SEBAGIAN DATA GAGAL · MENAMPILKAN DATA TERAKHIR · FILTER RISIKO TETAP AKTIF'
          : '';
    });
    this.unsubscribeExecutor = options.executor.onEvent((event) => this.handleEvent(event));
    this.observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => this.painter.resize());
    this.observer?.observe(this.stage);
    this.painter.resize();
    this.logEmpty();

    this.timer = setInterval(() => this.refresh(), Math.max(250, options.tickMs ?? 1000));
    this.refresh();
    this.lastFrameAt = performance.now();
    this.frame = requestAnimationFrame((time) => this.animate(time));
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.timer !== null) clearInterval(this.timer);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.observer?.disconnect();
    this.unsubscribeFeeder();
    this.unsubscribeExecutor();
    this.root.remove();
  }

  private buildTimeframes(): void {
    for (const timeframe of TIMEFRAMES) {
      const button = element('button', 'nq-tf', timeframe);
      button.type = 'button';
      button.addEventListener('click', () => {
        this.activeTimeframe = timeframe;
        for (const [id, node] of this.timeframeButtons) node.classList.toggle('active', id === timeframe);
        this.refresh();
      });
      this.timeframeButtons.set(timeframe, button);
      this.timeframesHost.appendChild(button);
    }
    const active = this.timeframeButtons.get(this.activeTimeframe);
    active?.classList.add('active');
  }

  private buildCoins(symbols: readonly string[]): void {
    for (const symbol of symbols) {
      const row = element('div', 'nq-coin');
      row.dataset.quantSymbol = symbol;
      const name = element('div', 'nq-sym', symbol);
      name.appendChild(element('small', undefined, 'USDT-M'));
      const mini = element('canvas', 'nq-mini');
      const score = element('div', 'nq-score', '+0.00');
      score.appendChild(element('small', undefined, 'ALPHA'));
      row.append(name, mini, score);
      row.addEventListener('click', () => {
        this.activeSymbol = symbol;
        for (const [key, node] of this.coinRows) node.classList.toggle('active', key === symbol);
        this.refresh();
      });
      this.coinRows.set(symbol, row);
      this.miniCanvases.set(symbol, mini);
      this.scoreNodes.set(symbol, score);
      this.coinsHost.appendChild(row);
    }
    this.coinRows.get(this.activeSymbol)?.classList.add('active');
  }

  private buildBars(): void {
    for (const category of CATEGORY_KEYS) {
      const row = element('div', 'nq-bar-row');
      row.append(element('span', undefined, CATEGORY_LABELS[category]), element('b', undefined, '0.00'));
      const track = element('div', 'nq-track');
      const fill = element('div', 'nq-fill');
      fill.style.width = '50%';
      track.appendChild(fill);
      row.appendChild(track);
      row.dataset.quantCategory = category;
      this.barsHost.appendChild(row);
    }
  }

  private buildRegistry(): void {
    this.registryHost.replaceChildren();
    this.formulaTotal = this.options.engine.listFormulas().length;
    for (const definition of this.options.engine.listFormulas()) {
      const row = element('div', 'nq-registry-row');
      row.append(
        element('b', undefined, definition.name),
        element('em', undefined, definition.weight.toFixed(1)),
        element('span', undefined, '—'),
      );
      row.title = `${definition.category} · weight ${definition.weight.toFixed(2)}`;
      row.dataset.quantFormula = definition.id;
      this.registryHost.appendChild(row);
    }
    this.registryCount.textContent = `0/${this.formulaTotal} AKTIF`;
  }

  /** Plugin aman: hanya memilih metric yang sudah dihitung engine, bukan eval kode user. */
  private registerPlugin(): void {
    const metric = this.pluginMetric.value as PluginMetric;
    const probe = PLUGIN_PROBES[metric];
    const weight = Number(this.pluginWeight.value);
    if (!probe || !Number.isFinite(weight) || weight <= 0) return;
    this.pluginCounter += 1;
    try {
      this.options.engine.registerFormula({
        id: `custom_${metric}_${this.pluginCounter}`,
        name: `Custom ${metric.toUpperCase()} #${this.pluginCounter}`,
        category: PLUGIN_CATEGORIES[metric],
        weight,
        evaluate: probe,
      });
      this.buildRegistry();
      this.refresh();
    } catch {
      // id duplikat diabaikan; engine tidak berubah.
    }
  }

  private refresh(): void {
    if (this.destroyed) return;
    const market = this.latestFeed;
    const symbols = this.options.feeder.getConfig().symbols;
    const now = Date.now();
    for (const symbol of symbols) {
      const data = market.symbols[symbol];
      if (!data) continue;
      const timeframe = this.activeTimeframe;
      const candles = data.candlesByTimeframe[timeframe] ?? [];
      const benchmarkData = market.symbols[this.options.engine.getConfig().benchmarkSymbol];
      const benchmarkCandles = benchmarkData?.candlesByTimeframe[timeframe] ?? [];
      const peerCandles: Record<string, readonly Candle[]> = {};
      for (const peer of symbols) {
        if (peer === symbol) continue;
        const peerData = market.symbols[peer];
        if (peerData) peerCandles[peer] = peerData.candlesByTimeframe[timeframe] ?? [];
      }
      const snapshot = this.options.engine.evaluateAll({
        symbol,
        timeframe,
        candles,
        benchmarkCandles,
        ticker: data.ticker,
        orderBook: data.orderBook,
        peerCandles,
        now,
      });
      this.snapshots.set(symbol, snapshot);
      this.options.executor.evaluate(snapshot, data);
      this.updateCoin(symbol, snapshot, candles, data);
    }
    const active = this.snapshots.get(this.activeSymbol);
    if (active) {
      this.hudScore.textContent = formatScore(active.compositeAlphaScore);
      this.hudDirection.textContent = active.direction;
      this.hudDirection.style.color = active.direction === 'LONG'
        ? this.theme.green
        : active.direction === 'SHORT'
          ? this.theme.red
          : this.theme.muted;
      this.hudVolatility.textContent = `${(active.diagnostics.annualisedVolatility * 100).toFixed(1)}%`;
      this.updateBars(active);
      this.updateRegistry(active);
    }
  }

  private updateCoin(symbol: string, snapshot: QuantSnapshot, candles: readonly Candle[], data: SymbolMarketData): void {
    const scoreNode = this.scoreNodes.get(symbol);
    if (scoreNode) {
      scoreNode.replaceChildren(
        document.createTextNode(formatScore(snapshot.compositeAlphaScore)),
        element('small', undefined, data.lastPrice > 0 ? `$${data.lastPrice.toLocaleString('en-US')}` : 'NO DATA'),
      );
      scoreNode.style.color = snapshot.direction === 'LONG'
        ? this.theme.green
        : snapshot.direction === 'SHORT'
          ? this.theme.red
          : this.theme.text;
    }
    const mini = this.miniCanvases.get(symbol);
    if (mini) drawMiniChart(mini, candles, this.theme);
  }

  private updateBars(snapshot: QuantSnapshot): void {
    for (const category of CATEGORY_KEYS) {
      const row = this.barsHost.querySelector<HTMLElement>(`[data-quant-category="${category}"]`);
      if (!row) continue;
      const value = snapshot.categoryScores[category];
      const fill = row.querySelector<HTMLElement>('.nq-fill');
      const label = row.querySelector<HTMLElement>('b');
      if (fill) fill.style.width = `${((value + 1) / 2) * 100}%`;
      if (label) label.textContent = formatScore(value);
    }
  }

  private updateRegistry(snapshot: QuantSnapshot): void {
    this.formulaTotal = this.options.engine.listFormulas().length;
    const active = snapshot.formulas.filter((result) => result.raw !== null).length;
    this.registryCount.textContent = `${active}/${this.formulaTotal} AKTIF`;
    for (const result of snapshot.formulas) {
      const cell = this.registryHost.querySelector<HTMLElement>(`[data-quant-formula="${result.id}"] span`);
      if (cell) cell.textContent = result.raw === null ? '—' : formatScore(result.normalized);
    }
  }

  private logEmpty(): void {
    this.logHost.replaceChildren(element('div', 'nq-log-empty', 'Menunggu sinyal. Tidak ada petir saat mode SCANNING.'));
  }

  private handleEvent(event: ExecutionEvent): void {
    const entry: LogEntry = {
      event,
      localTime: new Date(event.timestamp).toLocaleTimeString('id-ID', { hour12: false }),
    };
    this.logs.unshift(entry);
    if (this.logs.length > 40) this.logs.pop();
    this.renderLog();

    if (event.type === 'SCANNING' || event.type === 'SIGNAL_REJECTED') return;
    const outward = event.type === 'SIGNAL_CONFIRMED' || event.type === 'ENTRY';
    const target = this.coinRows.get(event.symbol);
    if (!target) return;
    for (const [id, node] of this.timeframeButtons) node.classList.toggle('active', id === event.timeframe);
    this.activeTimeframe = event.timeframe;
    const stageRect = this.stage.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;
    const toX = targetRect.left + targetRect.width / 2 - stageRect.left;
    const toY = targetRect.top + targetRect.height / 2 - stageRect.top;
    const fromX = stageRect.width / 2;
    const fromY = stageRect.height / 2 + 10;
    const warning = event.type === 'EXIT_SL';
    const label = event.type === 'EXIT_TP'
      ? 'SELL - PROFIT LOCKED'
      : event.type === 'EXIT_SL'
        ? 'STOP LOSS HIT'
        : `${event.side === 'SHORT' ? 'SELL/SHORT' : 'BUY/LONG'} SIGNAL · ${event.symbol} · ${event.timeframe}`;
    this.bolts.push({
      id: event.id,
      points: buildBoltPoints(fromX, fromY, toX, toY, event.id),
      createdAt: performance.now(),
      durationMs: outward ? 1150 : 1500,
      outward,
      label,
      warning,
    });
    if (this.bolts.length > 8) this.bolts.shift();
  }

  private renderLog(): void {
    if (this.logs.length === 0) {
      this.logEmpty();
      return;
    }
    const rows = this.logs.slice(0, 30).map((entry) => {
      const event = entry.event;
      const className = event.type === 'EXIT_TP'
        ? 'nq-log-row win'
        : event.type === 'EXIT_SL'
          ? 'nq-log-row loss'
          : 'nq-log-row';
      const row = element('div', className);
      row.append(
        element('span', undefined, entry.localTime),
        element('b', undefined, event.type.replace('_', ' ')),
        element('span', undefined, `${event.symbol} ${event.message}`),
      );
      return row;
    });
    this.logHost.replaceChildren(...rows);
  }

  private animate(time: number): void {
    if (this.destroyed) return;
    const delta = Math.min(64, Math.max(0, time - this.lastFrameAt));
    this.lastFrameAt = time;
    const active = this.snapshots.get(this.activeSymbol);
    const annualisedVol = active?.diagnostics.annualisedVolatility ?? 0;
    const volatilityIntensity = clamp(annualisedVol / 1.2, 0, 1);
    this.rotation += (0.00006 + volatilityIntensity * 0.00042) * delta;
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const ctx = this.canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, width, height);
    this.painter.drawWorldMap(width, height);
    const score = active?.compositeAlphaScore ?? 0;
    const results = active?.formulas ?? [];
    const cycleIndex = results.length > 0 ? Math.floor(time / FEATURE_CYCLE_MS) % results.length : 0;
    const selected = results[cycleIndex];
    const featured = selected
      ? { name: selected.name.replaceAll('_', ' '), normalized: selected.normalized }
      : null;
    const activeCount = results.reduce((count, result) => count + (result.raw === null ? 0 : 1), 0);
    this.painter.drawCore(
      width, height, this.rotation, volatilityIntensity, score,
      featured, activeCount, this.formulaTotal, time,
    );
    for (let i = this.bolts.length - 1; i >= 0; i -= 1) {
      const bolt = this.bolts[i];
      if (!bolt) continue;
      if (time - bolt.createdAt > bolt.durationMs) {
        this.bolts.splice(i, 1);
        continue;
      }
    }
    this.painter.drawBolts(this.bolts, time);
    this.frame = requestAnimationFrame((next) => this.animate(next));
  }
}

function buildBoltPoints(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  seed: string,
): readonly BoltPoint[] {
  const segments = 16;
  const dx = toX - fromX;
  const dy = toY - fromY;
  const length = Math.max(1, Math.hypot(dx, dy));
  const normalX = -dy / length;
  const normalY = dx / length;
  let state = hashString(seed);
  const points: BoltPoint[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const progress = i / segments;
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const random = state / 4294967296;
    const envelope = Math.sin(progress * Math.PI);
    const offset = (random - 0.5) * 34 * envelope;
    points.push({
      x: fromX + dx * progress + normalX * offset,
      y: fromY + dy * progress + normalY * offset,
    });
  }
  return points;
}

function drawMiniChart(
  canvas: HTMLCanvasElement,
  candles: readonly Candle[],
  theme: QuantTheme,
): void {
  const context = canvas.getContext('2d');
  if (!context) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  canvas.width = Math.floor(width * ratio);
  canvas.height = Math.floor(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const visible = candles.slice(-32);
  if (visible.length < 2) {
    context.fillStyle = theme.muted;
    context.font = '9px ui-monospace, monospace';
    context.fillText('MENUNGGU DATA...', 4, height / 2);
    return;
  }
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const candle of visible) {
    min = Math.min(min, candle.low);
    max = Math.max(max, candle.high);
  }
  const span = Math.max(max - min, 1e-8);
  const step = width / visible.length;
  const bodyWidth = Math.max(1, step * 0.58);
  for (let i = 0; i < visible.length; i += 1) {
    const candle = visible[i];
    if (!candle) continue;
    const x = i * step + step / 2;
    const yHigh = 3 + ((max - candle.high) / span) * (height - 6);
    const yLow = 3 + ((max - candle.low) / span) * (height - 6);
    const yOpen = 3 + ((max - candle.open) / span) * (height - 6);
    const yClose = 3 + ((max - candle.close) / span) * (height - 6);
    const rising = candle.close >= candle.open;
    context.strokeStyle = rising ? theme.green : theme.red;
    context.fillStyle = rising ? `${theme.green}55` : `${theme.red}55`;
    context.beginPath();
    context.moveTo(x, yHigh);
    context.lineTo(x, yLow);
    context.stroke();
    context.fillRect(x - bodyWidth / 2, Math.min(yOpen, yClose), bodyWidth, Math.max(1, Math.abs(yClose - yOpen)));
  }
}

// ---------------------------------------------------------------------------
// Ready-to-use stack
// ---------------------------------------------------------------------------

export interface QuantStackOptions {
  readonly container: HTMLElement;
  readonly engineConfig?: Partial<EngineConfig>;
  readonly feederConfig?: Partial<FeederConfig>;
  readonly paperConfig?: Partial<PaperConfig>;
  readonly theme?: Partial<QuantTheme>;
}

export interface QuantStack {
  readonly engine: QuantFormulaEngine;
  readonly feeder: BinanceFuturesFeeder;
  readonly executor: PaperExecutionEngine;
  readonly view: QuantTradingView;
  destroy(): void;
}

export function createQuantTradingStack(options: QuantStackOptions): QuantStack {
  const engine = createDefaultEngine(options.engineConfig ?? {});
  const feeder = new BinanceFuturesFeeder(options.feederConfig ?? {});
  const executor = new PaperExecutionEngine(options.paperConfig ?? {});
  const view = new QuantTradingView({
    container: options.container,
    engine,
    feeder,
    executor,
    theme: options.theme ?? {},
  });
  feeder.start();
  return {
    engine,
    feeder,
    executor,
    view,
    destroy(): void {
      view.destroy();
      feeder.stop();
    },
  };
}
