import { formatTokenPrice } from './readout.mjs';

/** One SVG chart for price candles, volume bars, and mention counts. */
export function lineChart(values, width = 320, height = 96) {
  const rows = values.filter(value => Number.isFinite(value));
  if (rows.length < 2) return null;
  const low = Math.min(...rows);
  const high = Math.max(...rows);
  const span = high - low || 1;
  const step = (width - 8) / (rows.length - 1);
  const points = rows.map((value, index) => {
    const x = 4 + index * step;
    const y = 8 + (1 - (value - low) / span) * (height - 20);
    return x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
  return { width, height, points, low, high };
}

/** Compact line for mention volume. Same geometry as lineChart. */
export function sparkline(values, width = 96, height = 28) {
  return lineChart(values, width, height);
}

/** Horizontal share meter with caution (20%) and risk (50%) markers. */
export function meter(percent, width = 148, height = 18) {
  if (!Number.isFinite(percent)) return null;
  const value = Math.max(0, Math.min(100, percent));
  const track = width - 4;
  return {
    width, height, value,
    x: 2, y: Math.round(height / 2) - 3, h: 6, track,
    fill: (value / 100) * track,
    caution: 2 + 0.2 * track,
    risk: 2 + 0.5 * track,
  };
}

function axisPrice(value) {
  return formatTokenPrice(value) || '';
}

/** Candles with price and time axes, plus a volume strip. */
export function candleChart(candles, width = 320, height = 148) {
  const rows = (Array.isArray(candles) ? candles : []).filter(row =>
    [row?.open, row?.high, row?.low, row?.close].every(Number.isFinite) && row.high >= Math.max(row.open, row.close) && row.low <= Math.min(row.open, row.close) && row.low > 0);
  if (!rows.length) return null;
  const padL = 8;
  const padR = 84;
  const padT = 8;
  const labelH = 18;
  const volH = Math.min(22, Math.round(height * 0.22));
  const padB = labelH + volH + 6;
  const plotW = Math.max(20, width - padL - padR);
  const plotH = Math.max(20, height - padT - padB);
  const low = Math.min(...rows.map(row => row.low));
  const high = Math.max(...rows.map(row => row.high));
  const span = high - low || Math.abs(high) || 1;
  const yOf = value => padT + (1 - (value - low) / span) * plotH;
  const slot = plotW / rows.length;
  const maxVol = Math.max(...rows.map(row => Number.isFinite(row.volume) ? row.volume : 0), 1);
  const candlesOut = rows.map((row, index) => {
    const w = Math.max(2, slot * 0.62);
    const x = padL + index * slot + (slot - w) / 2;
    const yOpen = yOf(row.open);
    const yClose = yOf(row.close);
    const volume = Number.isFinite(row.volume) ? row.volume : 0;
    const bar = volume > 0 ? (volume / maxVol) * volH : 0;
    const volTop = height - labelH - volH;
    return {
      x, w, cx: x + w / 2,
      y: Math.min(yOpen, yClose),
      h: Math.max(1, Math.abs(yClose - yOpen)),
      yHigh: yOf(row.high), yLow: yOf(row.low),
      up: row.close >= row.open,
      time: row.time, open: row.open, high: row.high, low: row.low, close: row.close, volume,
      volH: bar,
      volY: volume > 0 ? volTop + volH - bar : 0,
    };
  });
  const yLabels = [high, low + span / 2, low].map(value => ({ y: yOf(value), text: axisPrice(value) }));
  const steps = rows.length === 1 ? [0] : [0, Math.round((rows.length - 1) / 3), Math.round((rows.length - 1) * 2 / 3), rows.length - 1];
  const marks = [...new Set(steps)];
  const xLabels = [...new Set(marks)].map(index => {
    const time = rows[index].time;
    const label = Number.isFinite(time) ? new Date(time * 1000).toISOString().slice(5, 16).replace('T', ' ') + ' UTC' : '';
    return { x: candlesOut[index].cx, text: label };
  }).filter(row => row.text);
  return { width, height, candles: candlesOut, yLabels, xLabels, low, high, plotLeft: padL, plotRight: padL + plotW, areaBase: height - padB };
}

/** @returns {{ width: number, height: number, max: number, bars: { x: number, y: number, h: number, w: number, kind: string }[] } | null} */
export function barChart(rows, width = 320, height = 72) {
  const values = rows.filter(row => Number.isFinite(row.value) && row.value >= 0);
  if (!values.length) return null;
  const max = Math.max(...values.map(row => row.value), 1);
  const gap = 3;
  const bar = Math.max(2, (width - gap * values.length) / values.length);
  return {
    width, height, max,
    bars: values.map((row, index) => ({
      x: index * (bar + gap),
      y: height - (row.value / max) * (height - 8),
      h: (row.value / max) * (height - 8),
      w: bar,
      kind: row.kind || 'neutral',
    })),
  };
}
