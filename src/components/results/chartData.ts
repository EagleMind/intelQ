/**
 * Turns a query result (strings and NULLs, any size) into something drawable.
 *
 *   profileColumns  what each column is: number, date, category, or not chartable
 *   recommend       which chart fits, and whether it is good enough to open by itself
 *   buildChart      aggregates the rows down to a few hundred marks at most
 *
 * No React and no DOM here. Every reduction (combining, bucketing, top-N,
 * skipped values) is reported in `notes`, so a chart never hides what it did.
 */
import type { CellValue, Row, TableColumn } from '../../types/api';

export type ColumnKind = 'number' | 'time' | 'category' | 'none';
export type ChartType = 'bar' | 'stacked' | 'line' | 'scatter' | 'histogram' | 'stat';
export type Agg = 'sum' | 'avg' | 'min' | 'max' | 'count';
export type TimeUnit = 'minute' | 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface ColumnProfile {
  /** Position in the row. Names can repeat (`SELECT a.id, b.id`), positions can't. */
  index: number;
  name: string;
  kind: ColumnKind;
  /** Values parse as numbers, even when the column is used as a category (a year, an ID). */
  numeric: boolean;
  isId: boolean;
  /** Numbers with a natural order that shouldn't be summed: year, month, hour. */
  ordinal: boolean;
  empty: boolean;
}

export interface ChartSpec {
  type: ChartType;
  x: number | null;
  /** Columns to measure. Empty means "count the rows". */
  y: number[];
  /** Column that splits the measure into colored series. */
  series: number | null;
  /** How rows that share an x (and series) are combined. */
  agg: 'auto' | Agg;
  bucket: 'auto' | 'none' | TimeUnit;
  /** Most categories to draw. */
  limit: number;
}

export interface Recommendation {
  spec: ChartSpec;
  /** Good enough to show without being asked. */
  auto: boolean;
}

/** `null`: the rows are there but the value is NULL. `undefined`: no such row. */
export type PlotValue = number | null | undefined;

export interface Series {
  name: string;
  /** Color slot 0-7, or -1 for "Other". */
  slot: number;
  values: PlotValue[];
}

export interface Panel {
  title: string;
  series: Series[];
}

export type XAxis =
  | { kind: 'time'; values: number[]; unit: TimeUnit }
  | { kind: 'category'; labels: string[]; ordinal: boolean };

export type ChartData =
  | { type: 'stat'; caption: string | null; items: { label: string; value: number | null }[]; notes: string[] }
  | { type: 'cartesian'; form: 'bar' | 'stacked' | 'line'; xName: string; x: XAxis; panels: Panel[]; combined: boolean; xTotal: number; notes: string[] }
  | { type: 'scatter'; xName: string; yName: string; xTime: boolean; xs: Float64Array; ys: Float64Array; notes: string[] }
  | { type: 'histogram'; name: string; bins: { from: number; to: number; count: number }[]; notes: string[] }
  | { type: 'empty'; message: string };

export const MAX_SERIES = 8;
const SAMPLE_ROWS = 500;
/** Categories with a natural order (hours, weeks, years) are kept whole up to this. */
const MAX_ORDINAL = 60;
const AUTO_POINTS = { line: 400, bar: 120 };
/** Upper bound on points when the user picks a date grouping themselves. */
const MAX_POINTS = 2000;

const NO_VALUE = '(no value)';
const BLANK = '(blank)';
const OTHER = 'Other';

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const NUMBER_RE = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** Strict: "12", "-3.5", "1e6". Not "1,200", "12 kg", "NaN" or "inf". */
export function parseNumber(v: CellValue | undefined): number | null {
  if (v == null || !NUMBER_RE.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const TIME_RE =
  /^([12]\d{3})-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(Z|UTC|[+-]\d{2}(?::?\d{2})?)?)?)?$/;

/**
 * ISO-style dates to epoch ms. A value without an offset is read as UTC and
 * everything is shown in UTC, so a date never shifts by the viewer's timezone.
 */
export function parseTime(v: CellValue | undefined): number | null {
  if (v == null) return null;
  const m = TIME_RE.exec(v);
  if (!m) return null;
  const month = Number(m[2]);
  const day = m[3] ? Number(m[3]) : 1;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let ms = Date.UTC(Number(m[1]), month - 1, day, Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
  if (m[7]) ms += Math.floor(Number(m[7]) * 1000);
  const offset = m[8];
  if (offset && offset !== 'Z' && offset !== 'UTC') {
    const digits = offset.slice(1).replace(':', '');
    const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0);
    ms += (offset[0] === '-' ? 1 : -1) * minutes * 60_000;
  }
  return ms;
}

// ---------------------------------------------------------------------------
// Column profiles
// ---------------------------------------------------------------------------

const snake = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

const ID_RE = /(^|[_ .])(id|uuid|guid|pk|key|code|zip|zipcode|postcode|postal_code|phone|sku|isbn)$/;

const ORDINAL_RANGES: [RegExp, number, number][] = [
  [/(^|[_ ])(year|yr)$/, 1000, 2999],
  [/(^|[_ ])(quarter|qtr)$/, 1, 4],
  [/(^|[_ ])month([_ ](no|num|number))?$/, 1, 12],
  [/(^|[_ ])week([_ ](no|num|number))?$/, 0, 53],
  [/(^|[_ ])(dow|weekday|day_of_week)$/, 0, 7],
  [/(^|[_ ])day([_ ]of_month)?$/, 1, 31],
  [/(^|[_ ])hour([_ ]of_day)?$/, 0, 23],
];
/** "orders_per_day", "revenue_this_month": measures that end in a time word. */
const NOT_ORDINAL_RE = /(^|[_ ])(per|this|last|total|avg|sum|count|num)[_ ]/;

function sampleRows(rows: Row[]): Row[] {
  if (rows.length <= SAMPLE_ROWS) return rows;
  const step = rows.length / SAMPLE_ROWS;
  return Array.from({ length: SAMPLE_ROWS }, (_, i) => rows[Math.floor(i * step)]);
}

/** Works from an even sample across the whole result, so size doesn't matter. */
export function profileColumns(columns: TableColumn[], rows: Row[]): ColumnProfile[] {
  const sample = sampleRows(rows);
  const used = new Map<string, number>();
  return columns.map((col, index) => {
    const key = snake(col.name);
    const nth = (used.get(col.name) ?? 0) + 1;
    used.set(col.name, nth);
    const name = nth > 1 ? `${col.name} (${nth})` : col.name;
    const values = sample.map(r => r[index]).filter((v): v is string => v != null);
    const isId = ID_RE.test(key);
    const base = { index, name, isId, numeric: false, ordinal: false, empty: values.length === 0 };
    if (values.length === 0) return { ...base, kind: 'none' };

    const mostly = (test: (v: string) => boolean) =>
      values.filter(test).length >= values.length * 0.95;

    if (mostly(v => parseTime(v) !== null)) return { ...base, kind: 'time' };

    // "00420" is a code, not the number 420.
    const paddedCodes = values.some(v => /^-?0\d/.test(v));
    if (!paddedCodes && mostly(v => parseNumber(v) !== null)) {
      const numbers = values.map(parseNumber).filter((n): n is number => n !== null);
      const whole = numbers.every(Number.isInteger);
      const ordinal =
        whole &&
        !NOT_ORDINAL_RE.test(key) &&
        ORDINAL_RANGES.some(([re, lo, hi]) => re.test(key) && numbers.every(n => n >= lo && n <= hi));
      // Whole numbers kept in a text column are nearly always labels.
      const label = whole && /char|text|clob|string|enum/i.test(col.data_type);
      return { ...base, numeric: true, ordinal, kind: isId || ordinal || label ? 'category' : 'number' };
    }

    const length = values.reduce((sum, v) => sum + v.length, 0) / values.length;
    const blobOrJson = mostly(v => /^0x[0-9a-f]{8,}/i.test(v) || /^[[{].*[\]}]$/s.test(v));
    return { ...base, kind: length > 60 || blobOrJson ? 'none' : 'category' };
  });
}

// ---------------------------------------------------------------------------
// Recommendation
// ---------------------------------------------------------------------------

/** Distinct values in a column, giving up once there are more than `cap`. */
function distinct(rows: Row[], index: number, cap = Infinity): number {
  const seen = new Set<CellValue>();
  for (const r of rows) {
    seen.add(r[index]);
    if (seen.size > cap) break;
  }
  return seen.size;
}

const BASE = { series: null, agg: 'auto', bucket: 'auto', limit: 20 } as const;

function pickCategoryAxes(cats: ColumnProfile[], rows: Row[]): { x: number; series: number | null } {
  const [a, b] = cats;
  if (!b) return { x: a.index, series: null };
  const da = distinct(rows, a.index);
  if (da === rows.length) return { x: a.index, series: null };
  const db = distinct(rows, b.index);
  if (db === rows.length) return { x: b.index, series: null };
  if (a.ordinal && db <= MAX_SERIES) return { x: a.index, series: b.index };
  if (b.ordinal && da <= MAX_SERIES) return { x: b.index, series: a.index };
  if (Math.min(da, db) > MAX_SERIES) return { x: a.index, series: null };
  return da >= db ? { x: a.index, series: b.index } : { x: b.index, series: a.index };
}

/** A bar or line spec, or null when there is nothing to put along the x axis. */
function cartesianSpec(profiles: ColumnProfile[], rows: Row[]): ChartSpec | null {
  const measures = profiles.filter(p => p.kind === 'number').map(p => p.index);
  const cats = profiles.filter(p => p.kind === 'category' && !p.isId);
  const time = profiles.find(p => p.kind === 'time' && distinct(rows, p.index, 1) > 1);

  if (time) {
    const split = cats.find(c => {
      const n = distinct(rows, c.index, MAX_SERIES);
      return n > 1 && n <= MAX_SERIES;
    });
    const series = split && measures.length <= 1 ? split.index : null;
    return { ...BASE, type: 'line', x: time.index, y: measures.slice(0, 3), series };
  }
  const labels = cats.length > 0 ? cats : profiles.filter(p => p.kind === 'category');
  if (labels.length === 0) return null;
  const axes = pickCategoryAxes(labels, rows);
  // Several measures already use color to tell each other apart.
  const series = measures.length > 1 ? null : axes.series;
  return { ...BASE, type: 'bar', x: axes.x, y: measures.slice(0, 3), series };
}

export function recommend(profiles: ColumnProfile[], rows: Row[]): Recommendation | null {
  if (rows.length === 0) return null;
  const measures = profiles.filter(p => p.kind === 'number').map(p => p.index);

  if (rows.length === 1) {
    if (measures.length === 0) return null;
    return {
      spec: { ...BASE, type: 'stat', x: null, y: measures },
      auto: profiles.length <= 6 && measures.length >= profiles.length - 1,
    };
  }

  // Many columns, long text, or an ID beside several fields: a list of records
  // the person wants to read. A chart is offered, not imposed.
  const isListing =
    profiles.length > 5 ||
    profiles.some(p => p.kind === 'none' && !p.empty) ||
    (profiles.length >= 4 && profiles.some(p => p.isId));

  const spec = cartesianSpec(profiles, rows);
  if (spec) {
    const varies = distinct(rows, spec.x!, 1) > 1;
    return { spec, auto: !isListing && varies && spec.y.length > 0 };
  }
  if (measures.length >= 2) {
    return {
      spec: { ...BASE, type: 'scatter', x: measures[0], y: [measures[1]] },
      auto: !isListing && rows.length >= 5,
    };
  }
  if (measures.length === 1) {
    return { spec: { ...BASE, type: 'histogram', x: null, y: measures }, auto: rows.length >= 10 };
  }
  return null;
}

export const xOptions = (profiles: ColumnProfile[], type: ChartType) =>
  profiles.filter(p =>
    type === 'scatter' ? p.kind === 'number' || p.kind === 'time' : p.kind === 'time' || p.kind === 'category'
  );

export const yOptions = (profiles: ColumnProfile[]) =>
  profiles.filter(p => p.kind === 'number' || (p.numeric && !p.isId));

/** Move the x axis to another column. A line needs an order; names get bars. */
export function specForX(x: number, spec: ChartSpec, profiles: ColumnProfile[]): ChartSpec {
  const col = profiles[x];
  const type =
    spec.type === 'line' && col.kind === 'category' && !col.ordinal ? 'bar'
    : spec.type === 'bar' && col.kind === 'time' ? 'line'
    : spec.type;
  const y = spec.type === 'scatter' ? spec.y : spec.y.filter(i => i !== x);
  return { ...spec, type, x, y, series: spec.series === x ? null : spec.series, bucket: 'auto' };
}

/** The same data as another chart type, or null when it doesn't fit. */
export function specForType(
  type: ChartType,
  current: ChartSpec,
  profiles: ColumnProfile[],
  rows: Row[]
): ChartSpec | null {
  if (type === current.type) return current;
  const measures = profiles.filter(p => p.kind === 'number');
  const isCartesian = (t: ChartType) => t === 'bar' || t === 'line' || t === 'stacked';
  if (rows.length === 1) return null;
  if (isCartesian(type)) {
    const spec = isCartesian(current.type) ? current : cartesianSpec(profiles, rows);
    if (!spec) return null;
    if (type === 'stacked' && spec.series === null && spec.y.length < 2) return null;
    return { ...spec, type };
  }
  if (type === 'histogram') {
    const y = measures.find(m => m.index === current.y[0]) ?? measures[0];
    return y ? { ...current, type, x: null, y: [y.index], series: null } : null;
  }
  if (type === 'scatter' && measures.length >= 2) {
    return { ...current, type, x: measures[0].index, y: [measures[1].index], series: null };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const TIME_UNITS: TimeUnit[] = ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
const UNIT_MS: Record<TimeUnit, number> = {
  minute: MINUTE,
  hour: HOUR,
  day: DAY,
  week: 7 * DAY,
  month: 30.4 * DAY,
  quarter: 91.3 * DAY,
  year: 365.25 * DAY,
};

/** Start of the unit that contains `ms`. Weeks start on Monday. */
export function floorTime(ms: number, unit: TimeUnit): number {
  if (unit === 'minute' || unit === 'hour' || unit === 'day') {
    return Math.floor(ms / UNIT_MS[unit]) * UNIT_MS[unit];
  }
  // 1970-01-01 was a Thursday, so Mondays sit 4 days off a multiple of 7.
  if (unit === 'week') return Math.floor((ms - 4 * DAY) / (7 * DAY)) * 7 * DAY + 4 * DAY;
  const d = new Date(ms);
  const month = d.getUTCMonth();
  return Date.UTC(
    d.getUTCFullYear(),
    unit === 'month' ? month : unit === 'quarter' ? month - (month % 3) : 0,
    1
  );
}

const smallestUnit = (span: number, maxPoints: number): TimeUnit =>
  TIME_UNITS.find(u => span / UNIT_MS[u] <= maxPoints) ?? 'year';

/** The coarsest unit every value sits exactly on, for labels. */
function naturalUnit(values: number[]): TimeUnit {
  const aligned = (u: TimeUnit) => values.every(v => floorTime(v, u) === v);
  // Not week or quarter: a daily list of Mondays should still read as dates.
  return (['year', 'month', 'day', 'hour'] as const).find(aligned) ?? 'minute';
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

const count = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

const MEAN_RE =
  /(^|[^a-z])(avg|average|mean|median|rate|ratio|pct|percent|percentage|share|score|rating|temp|temperature|price|age|balance|stock|level)([^a-z]|$)/;

/** Summing an average or a price is meaningless, so the name decides. */
export function defaultAgg(name: string): Agg {
  const key = snake(name);
  if (/(^|[^a-z])min([^a-z]|$)/.test(key)) return 'min';
  if (/(^|[^a-z])max([^a-z]|$)/.test(key)) return 'max';
  return MEAN_RE.test(key) ? 'avg' : 'sum';
}

export const AGG_LABEL: Record<Agg, string> = {
  sum: 'sum',
  avg: 'average',
  min: 'lowest',
  max: 'highest',
  count: 'count',
};

interface Cell {
  rows: number;
  n: number;
  sum: number;
  min: number;
  max: number;
}

const newCell = (): Cell => ({ rows: 0, n: 0, sum: 0, min: Infinity, max: -Infinity });

function mergeCell(into: Cell, from: Cell) {
  into.rows += from.rows;
  into.n += from.n;
  into.sum += from.sum;
  into.min = Math.min(into.min, from.min);
  into.max = Math.max(into.max, from.max);
}

function readCell(c: Cell | undefined, agg: Agg): PlotValue {
  if (!c) return undefined;
  if (agg === 'count') return c.n;
  if (c.n === 0) return null;
  if (agg === 'avg') return c.sum / c.n;
  return c[agg];
}

const labelOf = (v: CellValue | undefined) => (v == null ? NO_VALUE : v.trim() === '' ? BLANK : v);

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

const isMonotone = (compare: (i: number) => number, n: number): boolean => {
  let up = true;
  let down = true;
  for (let i = 1; i < n; i++) {
    const c = compare(i);
    if (c < 0) up = false;
    if (c > 0) down = false;
  }
  return up || down;
};

function buildCartesian(spec: ChartSpec, profiles: ColumnProfile[], rows: Row[]): ChartData {
  const xCol = profiles[spec.x!];
  const isTime = xCol.kind === 'time';
  const notes: string[] = [];

  // --- x positions -------------------------------------------------------
  let unit: TimeUnit | null = null;
  let times: (number | null)[] = [];
  if (isTime) {
    times = rows.map(r => parseTime(r[xCol.index]));
    let min = Infinity;
    let max = -Infinity;
    const seen = new Set<number>();
    let skipped = 0;
    for (const t of times) {
      if (t === null) {
        skipped++;
        continue;
      }
      if (t < min) min = t;
      if (t > max) max = t;
      if (seen.size <= MAX_POINTS) seen.add(t);
    }
    if (seen.size === 0) return { type: 'empty', message: `No dates to plot in ${xCol.name}.` };
    if (skipped > 0) notes.push(`${plural(skipped, 'row', 'rows')} without a date in ${xCol.name} left out.`);

    const auto = spec.type === 'line' ? AUTO_POINTS.line : AUTO_POINTS.bar;
    if (spec.bucket === 'auto') {
      if (seen.size > auto) unit = smallestUnit(max - min, auto);
    } else {
      const floor = smallestUnit(max - min, MAX_POINTS);
      if (spec.bucket !== 'none') {
        unit = spec.bucket;
        if (TIME_UNITS.indexOf(unit) < TIME_UNITS.indexOf(floor)) {
          notes.push(`Too many points to draw by ${unit}.`);
          unit = floor;
        }
      } else if (seen.size > MAX_POINTS) {
        notes.push('Too many dates to draw one by one.');
        unit = floor;
      }
    }
    if (unit) notes.push(`Dates are grouped by ${unit}.`);
  }

  // --- one pass over the rows --------------------------------------------
  const measures: (ColumnProfile | null)[] = spec.y.length > 0 ? spec.y.map(i => profiles[i]) : [null];
  const aggs: Agg[] = measures.map(m =>
    m === null ? 'count' : spec.agg === 'auto' ? defaultAgg(m.name) : spec.agg
  );
  const xIndex = new Map<string | number, number>();
  const seriesIndex = new Map<string, number>();
  // cells[measure][series][x]
  const cells: Cell[][][] = measures.map(() => []);
  let combined = false;
  let notNumbers = 0;

  rows.forEach((row, r) => {
    let key: string | number;
    if (isTime) {
      const t = times[r];
      if (t === null) return;
      key = unit ? floorTime(t, unit) : t;
    } else {
      key = labelOf(row[xCol.index]);
    }
    let xi = xIndex.get(key);
    if (xi === undefined) xIndex.set(key, (xi = xIndex.size));

    const name = spec.series === null ? '' : labelOf(row[spec.series]);
    let si = seriesIndex.get(name);
    if (si === undefined) seriesIndex.set(name, (si = seriesIndex.size));

    for (let m = 0; m < measures.length; m++) {
      const col = measures[m];
      const cell = ((cells[m][si] ??= [])[xi] ??= newCell());
      if (++cell.rows > 1) combined = true;
      if (col === null) {
        cell.n++;
        continue;
      }
      const raw = row[col.index];
      const v = parseNumber(raw);
      if (v === null) {
        if (raw != null) notNumbers++;
        continue;
      }
      cell.n++;
      cell.sum += v;
      if (v < cell.min) cell.min = v;
      if (v > cell.max) cell.max = v;
    }
  });

  if (combined && spec.y.length > 0) {
    const how = [...new Set(aggs)].length === 1
      ? AGG_LABEL[aggs[0]]
      : measures.map((m, i) => `${m!.name}: ${AGG_LABEL[aggs[i]]}`).join(', ');
    notes.push(`Rows with the same ${unit ?? xCol.name} are combined (${how}).`);
  }
  if (notNumbers > 0) notes.push(`${plural(notNumbers, 'value', 'values')} left out for not being a number.`);

  // --- series: at most 8, ordered by name so colors don't follow rank -----
  const additive = aggs.every(a => a === 'sum' || a === 'count');
  let seriesList = [...seriesIndex].map(([name, si]) => ({ name, slot: 0, from: [si] }));
  if (seriesList.length > MAX_SERIES) {
    const weight = (si: number) =>
      (cells[0][si] ?? []).reduce((sum, c) => sum + Math.abs(readCell(c, aggs[0]) ?? 0), 0);
    const ranked = seriesList
      .map(s => ({ s, w: weight(s.from[0]) }))
      .sort((a, b) => b.w - a.w)
      .map(({ s }) => s);
    const total = ranked.length;
    const seriesName = profiles[spec.series!].name;
    if (additive) {
      const rest = ranked.slice(MAX_SERIES - 1);
      seriesList = ranked.slice(0, MAX_SERIES - 1);
      seriesList.push({ name: OTHER, slot: -1, from: rest.map(s => s.from[0]) });
      notes.push(`${count(rest.length)} smaller values of ${seriesName} are added up as "${OTHER}".`);
    } else {
      seriesList = ranked.slice(0, MAX_SERIES);
      notes.push(`Showing the ${MAX_SERIES} largest of ${count(total)} values of ${seriesName}.`);
    }
  }
  seriesList.sort((a, b) => a.slot - b.slot || collator.compare(a.name, b.name));
  if (seriesList[0]?.slot === -1) seriesList.push(seriesList.shift()!);
  seriesList.forEach((s, i) => {
    if (s.slot !== -1) s.slot = i;
  });

  const merged = cells.map(bySeries =>
    seriesList.map(({ from }) => {
      if (from.length === 1) return bySeries[from[0]] ?? [];
      const out: Cell[] = [];
      for (const si of from) {
        (bySeries[si] ?? []).forEach((c, xi) => mergeCell((out[xi] ??= newCell()), c));
      }
      return out;
    })
  );

  // --- order and trim x ----------------------------------------------------
  const keys = [...xIndex.keys()];
  let order = keys.map((_, i) => i);
  let x: XAxis;
  if (isTime) {
    order.sort((a, b) => (keys[a] as number) - (keys[b] as number));
    const values = order.map(i => keys[i] as number);
    x = { kind: 'time', values, unit: unit ?? naturalUnit(values) };
  } else {
    const labels = keys as string[];
    const totals = keys.map((_, xi) =>
      merged[0].reduce((sum, s) => sum + (readCell(s[xi], aggs[0]) ?? 0), 0)
    );
    // The biggest losses matter as much as the biggest gains when choosing what
    // to keep, but the kept bars still read from highest to lowest.
    const bySize = (a: number, b: number) => Math.abs(totals[b]) - Math.abs(totals[a]) || a - b;
    const highToLow = (a: number, b: number) => totals[b] - totals[a] || a - b;
    const limit = xCol.ordinal ? Math.max(MAX_ORDINAL, spec.limit) : spec.limit;
    if (keys.length > limit) {
      const ranked = [...order].sort(bySize);
      order = ranked.slice(0, limit).sort(highToLow);
      let note = `Showing the ${limit} largest of ${count(keys.length)} values of ${xCol.name}.`;
      const all = totals.reduce((s, v) => s + v, 0);
      if (additive && all > 0 && totals.every(v => v >= 0)) {
        const rest = ranked.slice(limit).reduce((s, i) => s + totals[i], 0);
        note += ` The rest hold ${formatPercent(rest / all)} of the total.`;
      }
      notes.push(note);
      if (xCol.ordinal) order.sort((a, b) => collator.compare(labels[a], labels[b]));
    } else if (xCol.ordinal) {
      order.sort((a, b) => collator.compare(labels[a], labels[b]));
    } else if (spec.type !== 'line') {
      // Respect an ORDER BY when the result clearly has one; otherwise rank.
      const sorted =
        isMonotone(i => totals[i] - totals[i - 1], totals.length) ||
        isMonotone(i => collator.compare(labels[i], labels[i - 1]), labels.length);
      if (!sorted) order.sort(highToLow);
    }
    x = { kind: 'category', labels: order.map(i => labels[i]), ordinal: xCol.ordinal };
  }

  // --- panels --------------------------------------------------------------
  const valuesOf = (m: number, s: number) => order.map(xi => readCell(merged[m][s][xi], aggs[m]));
  const measureName = (m: number) => measures[m]?.name ?? 'Number of rows';
  let panels: Panel[];
  if (spec.series !== null) {
    panels = measures.map((_, m) => ({
      title: measureName(m),
      series: seriesList.map((s, i) => ({ name: s.name, slot: s.slot, values: valuesOf(m, i) })),
    }));
  } else {
    panels = splitByScale(
      measures.map((_, m) => ({ name: measureName(m), slot: m % MAX_SERIES, values: valuesOf(m, 0) }))
    );
    if (panels.length > 1) notes.push('Measures on very different scales get their own chart.');
  }
  if (!panels.some(p => p.series.some(s => s.values.some(v => v != null)))) {
    return { type: 'empty', message: `No numbers to plot in ${measures.map((_, m) => measureName(m)).join(', ')}.` };
  }

  let form: 'bar' | 'stacked' | 'line' = spec.type === 'line' || spec.type === 'stacked' ? spec.type : 'bar';
  if (form === 'stacked') {
    const negative = panels.some(p => p.series.some(s => s.values.some(v => v != null && v < 0)));
    if (negative || !additive) {
      form = 'bar';
      notes.push(negative ? "Negative values can't be stacked." : "Averages, lowest and highest values can't be stacked.");
    }
  }
  return { type: 'cartesian', form, xName: xCol.name, x, panels, combined, xTotal: keys.length, notes };
}

/**
 * One axis per chart: measures share a panel only when their largest values are
 * within 10x of each other. Otherwise the small one would be a flat line.
 */
function splitByScale(all: Series[]): Panel[] {
  const panels: { top: number; series: Series[] }[] = [];
  for (const s of all) {
    let top = 0;
    for (const v of s.values) if (v != null && Math.abs(v) > top) top = Math.abs(v);
    const home = panels.find(p => top > 0 && p.top > 0 && Math.max(p.top / top, top / p.top) <= 10);
    if (home) home.series.push(s);
    else panels.push({ top, series: [s] });
  }
  return panels.map(p => ({ title: p.series.map(s => s.name).join(', '), series: p.series }));
}

function buildScatter(spec: ChartSpec, profiles: ColumnProfile[], rows: Row[]): ChartData {
  const xCol = profiles[spec.x!];
  const yCol = profiles[spec.y[0]];
  const parseX = xCol.kind === 'time' ? parseTime : parseNumber;
  const xs = new Float64Array(rows.length);
  const ys = new Float64Array(rows.length);
  let n = 0;
  for (const row of rows) {
    const x = parseX(row[xCol.index]);
    const y = parseNumber(row[yCol.index]);
    if (x === null || y === null) continue;
    xs[n] = x;
    ys[n++] = y;
  }
  if (n === 0) return { type: 'empty', message: `No rows have both ${xCol.name} and ${yCol.name}.` };
  const notes = n < rows.length
    ? [`${plural(rows.length - n, 'row', 'rows')} missing ${xCol.name} or ${yCol.name} left out.`]
    : [];
  return {
    type: 'scatter',
    xName: xCol.name,
    yName: yCol.name,
    xTime: xCol.kind === 'time',
    xs: xs.subarray(0, n),
    ys: ys.subarray(0, n),
    notes,
  };
}

function buildHistogram(spec: ChartSpec, profiles: ColumnProfile[], rows: Row[]): ChartData {
  const col = profiles[spec.y[0]];
  const parsed = new Float64Array(rows.length);
  let n = 0;
  let whole = true;
  for (const row of rows) {
    const v = parseNumber(row[col.index]);
    if (v === null) continue;
    if (whole && !Number.isInteger(v)) whole = false;
    parsed[n++] = v;
  }
  if (n === 0) return { type: 'empty', message: `No numbers to plot in ${col.name}.` };
  const values = parsed.subarray(0, n).sort();
  const min = values[0];
  const max = values[n - 1];
  const notes = n < rows.length ? [`${plural(rows.length - n, 'row', 'rows')} without a number left out.`] : [];
  if (min === max) {
    return { type: 'histogram', name: col.name, bins: [{ from: min, to: max, count: n }], notes };
  }
  // Freedman-Diaconis width, held between 5 and 40 bins so outliers can't explode it.
  const iqr = values[Math.floor(n * 0.75)] - values[Math.floor(n * 0.25)];
  const ideal = iqr > 0 ? (2 * iqr) / Math.cbrt(n) : (max - min) / 20;
  const width = Math.min((max - min) / 5, Math.max((max - min) / 40, ideal));
  let step = niceStep(width);
  if (whole) step = Math.max(1, Math.round(step));
  const start = Math.floor(min / step);
  const bins = Array.from({ length: Math.floor(max / step) - start + 1 }, (_, i) => ({
    from: tidy((start + i) * step),
    to: tidy((start + i + 1) * step),
    count: 0,
  }));
  for (const v of values) {
    bins[Math.min(bins.length - 1, Math.max(0, Math.floor(v / step) - start))].count++;
  }
  return { type: 'histogram', name: col.name, bins, notes };
}

export function buildChart(spec: ChartSpec, profiles: ColumnProfile[], rows: Row[]): ChartData {
  switch (spec.type) {
    case 'stat': {
      const label = profiles.find(p => p.kind === 'category' || p.kind === 'time');
      return {
        type: 'stat',
        caption: label ? `${label.name}: ${labelOf(rows[0][label.index])}` : null,
        items: spec.y.map(i => ({ label: profiles[i].name, value: parseNumber(rows[0][i]) })),
        notes: [],
      };
    }
    case 'scatter':
      return buildScatter(spec, profiles, rows);
    case 'histogram':
      return buildHistogram(spec, profiles, rows);
    default:
      return buildCartesian(spec, profiles, rows);
  }
}

// ---------------------------------------------------------------------------
// Scales and labels
// ---------------------------------------------------------------------------

const tidy = (n: number) => Number(n.toPrecision(12));

function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw));
  const f = raw / power;
  return tidy((f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * power);
}

/** Round tick values that cover [min, max]. The first and last are the axis ends. */
export function niceTicks(min: number, max: number, target = 5): number[] {
  if (min === max) {
    if (min === 0) max = 1;
    else if (min > 0) min = 0;
    else max = 0;
  }
  const step = niceStep((max - min) / target);
  const first = Math.floor(tidy(min / step));
  const last = Math.ceil(tidy(max / step));
  return Array.from({ length: last - first + 1 }, (_, i) => tidy((first + i) * step));
}

export function timeTicks(min: number, max: number, target: number): { values: number[]; unit: TimeUnit } {
  const span = Math.max(max - min, 1);
  const steps: [TimeUnit, number][] = [
    ['minute', 1], ['minute', 5], ['minute', 15], ['minute', 30],
    ['hour', 1], ['hour', 3], ['hour', 6], ['hour', 12],
    ['day', 1], ['day', 2], ['week', 1], ['week', 2],
    ['month', 1], ['month', 3], ['month', 6],
    ['year', 1], ['year', 2], ['year', 5], ['year', 10], ['year', 25], ['year', 100],
  ];
  const [unit, n] = steps.find(([u, k]) => span / (UNIT_MS[u] * k) <= target) ?? steps[steps.length - 1];
  const values: number[] = [];
  if (unit === 'month' || unit === 'year') {
    const d = new Date(min);
    const months = unit === 'year' ? 12 * n : n;
    let m = Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / months) * months;
    for (; ; m += months) {
      const t = Date.UTC(Math.floor(m / 12), m % 12, 1);
      if (t > max) break;
      if (t >= min) values.push(t);
    }
  } else {
    const step = UNIT_MS[unit] * n;
    const origin = unit === 'week' ? 4 * DAY : 0;
    for (let t = Math.ceil((min - origin) / step) * step + origin; t <= max; t += step) values.push(t);
  }
  return { values: values.length > 0 ? values : [min], unit };
}

const FULL = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const SMALL = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 });
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** Exact enough to read off: "1,284.5". Small fractions keep their digits. */
export function formatNumber(v: number): string {
  return v !== 0 && Math.abs(v) < 1 ? SMALL.format(v) : FULL.format(v);
}

/** For axes: in full below 10,000, compact above ("12.5K"). */
export const formatAxis = (v: number, axisMax: number): string =>
  axisMax >= 10_000 ? COMPACT.format(v) : formatNumber(v);

export const formatCompact = (v: number): string =>
  Math.abs(v) >= 100_000 ? COMPACT.format(v) : formatNumber(v);

const formatPercent = (share: number): string =>
  share > 0 && share < 0.01 ? 'under 1%' : share < 1 && share > 0.99 ? 'over 99%' : `${Math.round(share * 100)}%`;

const dateFormat = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
const TIME_FORMATS = {
  minute: dateFormat({ month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  day: dateFormat({ month: 'short', day: 'numeric', year: 'numeric' }),
  month: dateFormat({ month: 'short', year: 'numeric' }),
  year: dateFormat({ year: 'numeric' }),
  shortTime: dateFormat({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  shortDay: dateFormat({ month: 'short', day: 'numeric' }),
};

export function formatTime(ms: number, unit: TimeUnit): string {
  switch (unit) {
    case 'minute':
    case 'hour':
      return TIME_FORMATS.minute.format(ms);
    case 'day':
      return TIME_FORMATS.day.format(ms);
    case 'week':
      return `Week of ${TIME_FORMATS.day.format(ms)}`;
    case 'month':
      return TIME_FORMATS.month.format(ms);
    case 'quarter': {
      const d = new Date(ms);
      return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
    }
    case 'year':
      return TIME_FORMATS.year.format(ms);
  }
}

/** Short tick label. Midnight shows the date, January shows the year. */
export function formatTimeTick(ms: number, unit: TimeUnit): string {
  if (unit === 'minute' || unit === 'hour') {
    return ms % DAY === 0 ? TIME_FORMATS.shortDay.format(ms) : TIME_FORMATS.shortTime.format(ms);
  }
  if (unit === 'day' || unit === 'week') return TIME_FORMATS.shortDay.format(ms);
  return unit === 'year' ? TIME_FORMATS.year.format(ms) : TIME_FORMATS.month.format(ms);
}
