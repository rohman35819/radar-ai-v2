export const ICT_TIMEFRAMES = Object.freeze({
  M5: { interval: "5m", seconds: 300, label: "5 Menit" },
  M15: { interval: "15m", seconds: 900, label: "15 Menit" },
  H1: { interval: "1h", seconds: 3600, label: "1 Jam" },
  H4: { interval: "4h", seconds: 14400, label: "4 Jam" },
  D1: { interval: "1d", seconds: 86400, label: "1 Hari" },
  W1: { interval: "1w", seconds: 604800, label: "1 Minggu" },
});

const finite = (value) => Number.isFinite(Number(value));
const overlap = (candle, low, high) => candle.low <= high && candle.high >= low;

export function parseBinanceKlines(rows) {
  if (!Array.isArray(rows)) throw new Error("BINANCE_KLINES_INVALID");
  return rows.map((row) => {
    if (!Array.isArray(row) || row.length < 7) throw new Error("BINANCE_KLINE_ROW_INVALID");
    const candle = {
      openTime: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
      closeTime: Number(row[6]),
    };
    if (![candle.openTime, candle.open, candle.high, candle.low, candle.close,
      candle.volume, candle.closeTime].every(Number.isFinite)
      || candle.openTime < 0 || candle.closeTime < candle.openTime
      || candle.low <= 0 || candle.high < candle.low || candle.volume < 0) {
      throw new Error("BINANCE_KLINE_ROW_INVALID");
    }
    return candle;
  });
}

function isPivotHigh(candles, index, left, right) {
  const value = candles[index].high;
  for (let i = index - left; i <= index + right; i += 1) {
    if (i !== index && candles[i].high >= value) return false;
  }
  return true;
}

function isPivotLow(candles, index, left, right) {
  const value = candles[index].low;
  for (let i = index - left; i <= index + right; i += 1) {
    if (i !== index && candles[i].low <= value) return false;
  }
  return true;
}

function confirmedStructure(candles, left = 2, right = 2) {
  let swingHigh = null;
  let swingLow = null;
  let bias = "NEUTRAL";
  let previousClose = candles[0].close;
  const events = [];
  for (let i = 0; i < candles.length; i += 1) {
    const confirmedIndex = i - right;
    if (confirmedIndex >= left && confirmedIndex + right < candles.length) {
      if (isPivotHigh(candles, confirmedIndex, left, right)) {
        swingHigh = { price: candles[confirmedIndex].high, index: confirmedIndex };
      }
      if (isPivotLow(candles, confirmedIndex, left, right)) {
        swingLow = { price: candles[confirmedIndex].low, index: confirmedIndex };
      }
    }
    const candle = candles[i];
    if (i > 0 && swingHigh && previousClose <= swingHigh.price && candle.close > swingHigh.price) {
      const kind = bias === "BEARISH" ? "CHOCH_BULLISH" : "BOS_BULLISH";
      events.push({ index: i, direction: "BULLISH", kind, level: swingHigh.price });
      bias = "BULLISH";
    } else if (i > 0 && swingLow && previousClose >= swingLow.price && candle.close < swingLow.price) {
      const kind = bias === "BULLISH" ? "CHOCH_BEARISH" : "BOS_BEARISH";
      events.push({ index: i, direction: "BEARISH", kind, level: swingLow.price });
      bias = "BEARISH";
    }
    previousClose = candle.close;
  }
  return { swingHigh, swingLow, bias, events };
}

function findActiveFvg(candles, minimumGap, minimumDisplacement) {
  const start = Math.max(0, candles.length - 24);
  for (let i = candles.length - 3; i >= start; i -= 1) {
    const first = candles[i];
    const third = candles[i + 2];
    const middle = candles[i + 1];
    const displacement = Math.abs(middle.close - middle.open);
    if (first.high < third.low && middle.close > middle.open && third.low - first.high >= minimumGap && displacement >= minimumDisplacement) {
      const low = first.high;
      const high = third.low;
      const mitigated = candles.slice(i + 3).some((candle) => overlap(candle, low, high));
      if (!mitigated) return { direction: "BULLISH", low, high, formedAt: third.closeTime ?? third.openTime };
    }
    if (first.low > third.high && middle.close < middle.open && first.low - third.high >= minimumGap && displacement >= minimumDisplacement) {
      const low = third.high;
      const high = first.low;
      const mitigated = candles.slice(i + 3).some((candle) => overlap(candle, low, high));
      if (!mitigated) return { direction: "BEARISH", low, high, formedAt: third.closeTime ?? third.openTime };
    }
  }
  return null;
}

function findOrderBlock(candles, event) {
  if (!event) return null;
  const start = Math.max(0, event.index - 6);
  for (let i = event.index - 1; i >= start; i -= 1) {
    const candle = candles[i];
    const opposing = event.direction === "BULLISH" ? candle.close < candle.open : candle.close > candle.open;
    if (!opposing) continue;
    const low = candle.low;
    const high = candle.high;
    const mitigated = candles.slice(event.index + 1).some((later) => overlap(later, low, high));
    if (!mitigated) {
      return { direction: event.direction, low, high, formedAt: candle.closeTime ?? candle.openTime };
    }
    return null;
  }
  return null;
}

/**
 * Deterministic ICT-style structure scanner. It uses only closed candles and
 * confirmed pivots; the score is a confluence heuristic, not a probability.
 */
/**
 * @param {{
 *   candles: Array<{openTime:number,closeTime?:number,open:number,high:number,low:number,close:number,volume:number}>,
 *   timeframe: string,
 *   now?: number,
 *   minCandles?: number,
 *   maxCandleAgeIntervals?: number
 * }} options
 */
export function detectIctSetup({
  candles,
  timeframe,
  now = Date.now(),
  minCandles = 60,
  maxCandleAgeIntervals = 2,
} = {}) {
  const meta = ICT_TIMEFRAMES[timeframe];
  if (!meta) return { status: "BLOCKED", reason: "TIMEFRAME_UNSUPPORTED", bias: "NEUTRAL", confluenceScore: 0, setupTypes: [] };
  if (!Array.isArray(candles)) return { status: "BLOCKED", reason: "CANDLES_INVALID", bias: "NEUTRAL", confluenceScore: 0, setupTypes: [] };

  const valid = candles.filter((candle) => candle && [candle.openTime, candle.open, candle.high,
    candle.low, candle.close, candle.volume].every(finite)
    && Number(candle.openTime) >= 0 && Number(candle.low) > 0
    && Number(candle.high) >= Number(candle.low) && Number(candle.volume) >= 0
    && Number(candle.close) > 0);
  const sorted = [...valid].sort((a, b) => Number(a.openTime) - Number(b.openTime));
  const closed = sorted.filter((candle) => {
    const closeTime = finite(candle.closeTime)
      ? Number(candle.closeTime)
      : Number(candle.openTime) + meta.seconds * 1000 - 1;
    return closeTime < now;
  });
  for (let i = 1; i < closed.length; i += 1) {
    if (Number(closed[i].openTime) === Number(closed[i - 1].openTime)) {
      return { status: "BLOCKED", reason: "DUPLICATE_CANDLE", bias: "NEUTRAL", confluenceScore: 0, setupTypes: [] };
    }
  }
  if (closed.length < minCandles) {
    return { status: "BLOCKED", reason: "INSUFFICIENT_CLOSED_CANDLES", historyReady: closed.length, requiredCandles: minCandles, bias: "NEUTRAL", confluenceScore: 0, setupTypes: [] };
  }

  const last = closed[closed.length - 1];
  const closeTime = finite(last.closeTime) ? Number(last.closeTime) : Number(last.openTime) + meta.seconds * 1000 - 1;
  if (now - closeTime > meta.seconds * 1000 * maxCandleAgeIntervals) {
    return { status: "STALE", reason: "LATEST_CLOSED_CANDLE_STALE", historyReady: closed.length, bias: "NEUTRAL", confluenceScore: 0, setupTypes: [] };
  }

  const structure = confirmedStructure(closed);
  const recentEvents = structure.events.filter((event) => event.index >= closed.length - 8);
  const structureEvent = recentEvents[recentEvents.length - 1] ?? null;
  const previous = closed[closed.length - 2];
  const sellSideSweep = structure.swingLow
    && last.low < structure.swingLow.price && last.close > structure.swingLow.price;
  const buySideSweep = structure.swingHigh
    && last.high > structure.swingHigh.price && last.close < structure.swingHigh.price;
  const ambiguousSweep = Boolean(sellSideSweep && buySideSweep);
  const sweepDirection = ambiguousSweep ? null : sellSideSweep ? "BULLISH" : buySideSweep ? "BEARISH" : null;
  const atrWindow = closed.slice(-14);
  const averageRange = atrWindow.reduce((sum, candle) => sum + (candle.high - candle.low), 0) / atrWindow.length;
  const fvg = findActiveFvg(closed, Math.max(averageRange * 0.08, last.close * 0.0001), averageRange * 0.5);
  const orderBlock = findOrderBlock(closed, structureEvent);

  const rangeCandles = closed.slice(-50);
  const rangeHigh = Math.max(...rangeCandles.map((candle) => candle.high));
  const rangeLow = Math.min(...rangeCandles.map((candle) => candle.low));
  const equilibrium = (rangeHigh + rangeLow) / 2;
  const location = last.close < equilibrium ? "DISCOUNT" : last.close > equilibrium ? "PREMIUM" : "EQUILIBRIUM";

  let bias = structureEvent?.direction ?? sweepDirection ?? "NEUTRAL";
  if (structureEvent && sweepDirection && structureEvent.direction !== sweepDirection) {
    bias = structureEvent.index >= closed.length - 2 ? structureEvent.direction : sweepDirection;
  }
  const alignedStructure = structureEvent?.direction === bias;
  const alignedSweep = sweepDirection === bias;
  const alignedFvg = fvg?.direction === bias;
  const alignedOb = orderBlock?.direction === bias;
  const alignedLocation = (bias === "BULLISH" && location === "DISCOUNT")
    || (bias === "BEARISH" && location === "PREMIUM");
  let oteZone = null;
  if (structureEvent?.direction === "BULLISH" && structure.swingLow) {
    const impulseLow = structure.swingLow.price;
    const impulseHigh = Math.max(last.high, structureEvent.level);
    const impulseRange = impulseHigh - impulseLow;
    if (impulseRange > 0) {
      const low = impulseHigh - impulseRange * 0.79;
      const high = impulseHigh - impulseRange * 0.62;
      if (last.close >= low && last.close <= high) oteZone = { direction: "BULLISH", low, high };
    }
  } else if (structureEvent?.direction === "BEARISH" && structure.swingHigh) {
    const impulseHigh = structure.swingHigh.price;
    const impulseLow = Math.min(last.low, structureEvent.level);
    const impulseRange = impulseHigh - impulseLow;
    if (impulseRange > 0) {
      const low = impulseLow + impulseRange * 0.62;
      const high = impulseLow + impulseRange * 0.79;
      if (last.close >= low && last.close <= high) oteZone = { direction: "BEARISH", low, high };
    }
  }
  const alignedOte = oteZone?.direction === bias;
  const score = Math.min(100, (alignedStructure ? 30 : 0) + (alignedSweep ? 25 : 0)
    + (alignedFvg ? 20 : 0) + (alignedOb ? 15 : 0) + (alignedLocation ? 10 : 0) + (alignedOte ? 10 : 0));
  const coreConfluences = [alignedStructure, alignedSweep, alignedFvg, alignedOb, alignedOte].filter(Boolean).length;
  const setupTypes = [];
  if (alignedStructure && structureEvent) setupTypes.push(structureEvent.kind);
  if (alignedSweep) setupTypes.push(bias === "BULLISH" ? "SELL_SIDE_LIQUIDITY_SWEEP" : "BUY_SIDE_LIQUIDITY_SWEEP");
  if (alignedFvg && fvg) setupTypes.push(bias === "BULLISH" ? "BULLISH_FVG" : "BEARISH_FVG");
  if (alignedOb && orderBlock) setupTypes.push(bias === "BULLISH" ? "BULLISH_ORDER_BLOCK" : "BEARISH_ORDER_BLOCK");
  if (alignedLocation) setupTypes.push(location);
  if (alignedOte) setupTypes.push(bias === "BULLISH" ? "OTE_BULLISH" : "OTE_BEARISH");

  const status = bias !== "NEUTRAL" && score >= 55 && coreConfluences >= 2
    ? "SIGNAL_READY" : "NO_SIGNAL";
  const zone = alignedFvg ? fvg : alignedOb ? orderBlock : null;
  return {
    status,
    reason: status === "SIGNAL_READY" ? "ICT_CONFLUENCE_CONFIRMED" : "ICT_CONFLUENCE_INCOMPLETE",
    bias,
    confluenceScore: score,
    scoreKind: "HEURISTIC_NOT_PROBABILITY",
    setupTypes,
    historyReady: closed.length,
    closedCandleAt: new Date(closeTime).toISOString(),
    lastPrice: last.close,
    lastCandle: { openTime: last.openTime, open: last.open, high: last.high, low: last.low, close: last.close },
    structure: {
      bias: structure.bias,
      event: structureEvent,
      swingHigh: structure.swingHigh?.price ?? null,
      swingLow: structure.swingLow?.price ?? null,
    },
    liquiditySweep: sweepDirection ? {
      direction: sweepDirection,
      type: sellSideSweep ? "SELL_SIDE" : "BUY_SIDE",
      level: sellSideSweep ? structure.swingLow.price : structure.swingHigh.price,
    } : null,
    fvg,
    orderBlock,
    oteZone,
    ambiguousSweep,
    dealingRange: { high: rangeHigh, low: rangeLow, equilibrium, location },
    entryZone: zone ? { low: zone.low, high: zone.high, source: alignedFvg ? "FVG" : "ORDER_BLOCK" } : null,
    invalidationReference: bias === "BULLISH" ? structure.swingLow?.price ?? null
      : bias === "BEARISH" ? structure.swingHigh?.price ?? null : null,
    scannedAt: new Date(now).toISOString(),
    previousClose: previous.close,
  };
}
