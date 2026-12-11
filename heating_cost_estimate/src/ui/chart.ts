/** Inline SVG line chart with a flat reference line (R37). No chart library. */
import type { IsoDate } from '../shared/api.js';
import { s } from './dom.js';
import { formatDate, formatNumber } from './format.js';

export interface ChartPoint {
  date: IsoDate;
  value: number;
}

export interface ChartInput {
  points: ChartPoint[];
  /** Value of the flat horizontal line (the bill amount). */
  flatValue: number;
  /** First and last day of the x axis; widened to include every point. */
  from: IsoDate;
  to: IsoDate;
  /** Accessible name of the chart. */
  label: string;
  /** Tooltip text of one point. */
  pointTitle: (point: ChartPoint) => string;
}

const WIDTH = 640;
const HEIGHT = 260;
const PAD_LEFT = 84;
const PAD_RIGHT = 16;
const PAD_TOP = 12;
const PAD_BOTTOM = 32;
const Y_TICKS = 4;
const POINT_RADIUS = 3;
const TICK_GAP = 6;
const X_LABEL_OFFSET = 20;
/** Share of the value range added above and below the data. */
const Y_MARGIN = 0.08;
/** Half-height of the y range when every value is the same, as a share of that value. */
const FLAT_RANGE_SHARE = 0.1;
const MS_PER_DAY = 86_400_000;

function dayNumber(date: IsoDate): number {
  return Date.parse(`${date}T00:00:00Z`) / MS_PER_DAY;
}

/** The y range: all values plus a margin, or a band around one value. */
function yRange(values: number[]): { low: number; high: number } {
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (high === low) {
    const half = Math.abs(high) * FLAT_RANGE_SHARE || 1;
    return { low: low - half, high: high + half };
  }
  const margin = (high - low) * Y_MARGIN;
  return { low: low - margin, high: high + margin };
}

export function lineChart(input: ChartInput): SVGSVGElement {
  const plotWidth = WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const days = [input.from, input.to, ...input.points.map((p) => p.date)].map(dayNumber);
  const firstDay = Math.min(...days);
  const lastDay = Math.max(...days);
  const { low, high } = yRange([input.flatValue, ...input.points.map((p) => p.value)]);

  const x = (date: IsoDate) =>
    lastDay === firstDay
      ? PAD_LEFT + plotWidth / 2
      : PAD_LEFT + ((dayNumber(date) - firstDay) / (lastDay - firstDay)) * plotWidth;
  const y = (value: number) => PAD_TOP + ((high - value) / (high - low)) * plotHeight;

  const svg = s('svg', {
    class: 'chart',
    viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
    role: 'img',
    'aria-label': input.label,
  });

  for (let i = 0; i <= Y_TICKS; i += 1) {
    const value = low + ((high - low) * i) / Y_TICKS;
    const tickY = y(value);
    svg.append(
      s('line', { class: 'chart-grid', x1: PAD_LEFT, x2: WIDTH - PAD_RIGHT, y1: tickY, y2: tickY }),
      s('text', { class: 'chart-tick', x: PAD_LEFT - TICK_GAP, y: tickY, 'text-anchor': 'end' }, [
        formatNumber(value),
      ]),
    );
  }

  const labelY = HEIGHT - PAD_BOTTOM + X_LABEL_OFFSET;
  svg.append(
    s('text', { class: 'chart-tick', x: PAD_LEFT, y: labelY, 'text-anchor': 'start' }, [
      formatDate(input.from),
    ]),
    s('text', { class: 'chart-tick', x: WIDTH - PAD_RIGHT, y: labelY, 'text-anchor': 'end' }, [
      formatDate(input.to),
    ]),
  );

  const flatY = y(input.flatValue);
  svg.append(
    s('line', { class: 'chart-bill', x1: PAD_LEFT, x2: WIDTH - PAD_RIGHT, y1: flatY, y2: flatY }),
  );

  const sorted = [...input.points].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length > 1) {
    const path = sorted.map((p) => `${x(p.date)},${y(p.value)}`).join(' ');
    svg.append(s('polyline', { class: 'chart-line', points: path }));
  }
  for (const point of sorted) {
    svg.append(
      s(
        'circle',
        { class: 'chart-point', cx: x(point.date), cy: y(point.value), r: POINT_RADIUS },
        [s('title', {}, [input.pointTitle(point)])],
      ),
    );
  }
  return svg;
}
