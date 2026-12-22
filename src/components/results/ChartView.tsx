import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  formatAxis,
  formatCompact,
  formatNumber,
  formatTime,
  formatTimeTick,
  niceTicks,
  timeTicks,
  type ChartData,
  type Panel,
  type PlotValue,
  type Series,
  type XAxis,
} from './chartData';

type Of<T extends ChartData['type']> = Extract<ChartData, { type: T }>;

const seriesColor = (slot: number) => (slot < 0 ? 'var(--chart-other)' : `var(--chart-${slot + 1})`);
const show = (v: PlotValue) => (v == null ? 'no value' : formatNumber(v));

/** Rough width of 11px UI text; only used to decide which axis labels fit. */
const textWidth = (s: string) => s.length * 6.4;

const MARGIN = { top: 12, right: 16, bottom: 26 };

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const Legend: React.FC<{ series: Series[]; line?: boolean }> = ({ series, line }) =>
  series.length < 2 ? null : (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground mb-2 list-none p-0 m-0">
      {series.map(s => (
        <li key={s.name} className="flex items-center gap-1.5 max-w-[220px]" title={s.name}>
          <span
            className={`shrink-0 ${line ? 'w-3.5 h-0.5' : 'w-2.5 h-2.5 rounded-sm'}`}
            style={{ background: seriesColor(s.slot) }}
          />
          <span className="truncate">{s.name}</span>
        </li>
      ))}
    </ul>
  );

interface TipRow {
  value: string;
  name?: string;
  slot?: number;
}

/** Sits beside the pointer and flips to the other side near the right edge. */
const Tooltip: React.FC<{ x: number; y: number; width: number; title: string; rows: TipRow[] }> = ({
  x,
  y,
  width,
  title,
  rows,
}) => (
  <div
    role="status"
    className="absolute z-20 pointer-events-none bg-popover text-popover-foreground border border-border rounded-md shadow-lg px-3 py-2 text-xs max-w-[280px]"
    style={{
      top: y,
      ...(x > width / 2 ? { right: width - x + 12 } : { left: x + 12 }),
    }}
  >
    <div className="text-muted-foreground mb-1 break-words">{title}</div>
    {rows.map((r, i) => (
      <div key={i} className="flex items-center gap-2 whitespace-nowrap">
        {r.slot !== undefined && (
          <span className="w-3 h-0.5 shrink-0" style={{ background: seriesColor(r.slot) }} />
        )}
        <span className="font-semibold tabular-nums">{r.value}</span>
        {r.name && <span className="text-muted-foreground truncate">{r.name}</span>}
      </div>
    ))}
  </div>
);

function valueRange(series: Series[], stacked: boolean): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  const n = series[0]?.values.length ?? 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (const s of series) {
      const v = s.values[i];
      if (v == null) continue;
      sum += v;
      if (!stacked) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    if (stacked && sum > max) max = sum;
  }
  if (stacked) min = 0;
  return max === -Infinity ? [0, 1] : [min, max];
}

const YAxis: React.FC<{ ticks: number[]; y: (v: number) => number; left: number; right: number }> = ({
  ticks,
  y,
  left,
  right,
}) => {
  const top = Math.max(...ticks.map(Math.abs));
  return (
    <g>
      {ticks.map(t => (
        <g key={t}>
          <line x1={left} x2={right} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--chart-axis)' : 'var(--border)'} />
          <text x={left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tabular-nums">
            {formatAxis(t, top)}
          </text>
        </g>
      ))}
    </g>
  );
};

const XLabels: React.FC<{ ticks: { x: number; label: string }[]; y: number; right: number }> = ({
  ticks,
  y,
  right,
}) => (
  <g>
    {ticks.map(t => {
      // Keep the outermost labels inside the drawing.
      const anchor = t.x + textWidth(t.label) / 2 > right + MARGIN.right ? 'end' : 'middle';
      return (
        <text key={`${t.x}`} x={t.x} y={y} textAnchor={anchor}>
          {t.label}
        </text>
      );
    })}
  </g>
);

const leftMargin = (ticks: number[]) => {
  const top = Math.max(...ticks.map(Math.abs));
  return Math.ceil(Math.max(...ticks.map(t => textWidth(formatAxis(t, top))))) + 14;
};

/** Column with a rounded data end and a square foot on the zero line. */
function columnPath(x: number, w: number, y0: number, y1: number): string {
  const r = Math.min(4, w / 2, Math.abs(y1 - y0));
  const s = y1 < y0 ? 1 : -1;
  return `M${x},${y0}V${y1 + s * r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + s * r}V${y0}Z`;
}

// ---------------------------------------------------------------------------
// Lines and columns
// ---------------------------------------------------------------------------

const UNIT_DAYS = { minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 28, quarter: 90, year: 365 };

const XYChart: React.FC<{
  panel: Panel;
  x: XAxis;
  xName: string;
  form: 'bar' | 'stacked' | 'line';
  height: number;
}> = ({ panel, x, xName, form, height }) => {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const { series } = panel;
  const n = x.kind === 'time' ? x.values.length : x.labels.length;

  const geometry = useMemo(() => {
    if (width === 0) return null;
    let [min, max] = valueRange(series, form === 'stacked');
    // Bars must start at zero. A line may zoom in when zero is far away.
    if (form !== 'line' || (min >= 0 && min < max * 0.5)) min = Math.min(0, min);
    if (form !== 'line' || (max <= 0 && max > min * 0.5)) max = Math.max(0, max);
    const ticks = niceTicks(min, max, height < 240 ? 4 : 5);
    const left = leftMargin(ticks);
    const right = width - MARGIN.right;
    const bottom = height - MARGIN.bottom;
    const lo = ticks[0];
    const hi = ticks[ticks.length - 1];
    const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - MARGIN.top);

    let slot = (right - left) / Math.max(1, n);
    let px: (i: number) => number = i => left + slot * (i + 0.5);
    let xTicks: { x: number; label: string }[];
    if (x.kind === 'time') {
      const first = x.values[0];
      const last = x.values[n - 1];
      const unit = UNIT_DAYS[x.unit] * 86_400_000;
      // Columns need half a slot of room at both ends; lines run edge to edge.
      const pad = form === 'line' && last > first ? 0 : unit / 2;
      const span = last - first + pad * 2;
      const scale = (t: number) => left + ((t - first + pad) / span) * (right - left);
      slot = ((right - left) * unit) / span;
      px = i => scale(x.values[i]);
      const few = n <= Math.max(2, (right - left) / 110);
      const { values, unit: tickUnit } = timeTicks(first, last, Math.max(2, Math.floor((right - left) / 90)));
      xTicks = few
        ? x.values.map((t, i) => ({ x: px(i), label: formatTime(t, x.unit).replace('Week of ', '') }))
        : values.map(t => ({ x: scale(t), label: formatTimeTick(t, tickUnit) }));
    } else {
      const longest = Math.max(...x.labels.map(l => textWidth(l.slice(0, 18))));
      const every = Math.max(1, Math.ceil((longest + 12) / slot));
      xTicks = x.labels
        .map((l, i) => ({ x: px(i), label: l.length > 18 ? `${l.slice(0, 17)}…` : l, i }))
        .filter(t => t.i % every === 0);
    }
    return { ticks, left, right, bottom, y, px, slot, xTicks };
  }, [width, height, series, form, x, n]);

  const title = (i: number) => (x.kind === 'time' ? formatTime(x.values[i], x.unit) : `${xName}: ${x.labels[i]}`);

  const move = (e: React.PointerEvent) => {
    if (!geometry || !ref.current) return;
    const mx = e.clientX - ref.current.getBoundingClientRect().left;
    let best = 0;
    for (let i = 1; i < n; i++) {
      if (Math.abs(geometry.px(i) - mx) < Math.abs(geometry.px(best) - mx)) best = i;
    }
    setActive(best);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    setActive(a => (a === null ? (step > 0 ? 0 : n - 1) : Math.min(n - 1, Math.max(0, a + step))));
  };

  // A re-run can shrink the data under a hovered index.
  const at = active !== null && active < n ? active : null;

  const marks = useMemo(() => {
    if (!geometry) return null;
    const { y, px, slot } = geometry;
    // The wash fills down to zero, so it needs zero on the axis.
    const shade = series.length === 1 && geometry.ticks[0] <= 0 && geometry.ticks[geometry.ticks.length - 1] >= 0;
    if (form === 'line') return series.map(s => <LineMark key={s.name} s={s} px={px} y={y} area={shade} />);

    const lanes = form === 'stacked' ? 1 : series.length;
    const gap = slot / lanes >= 5 ? 2 : slot / lanes >= 2.5 ? 1 : 0;
    const barWidth = Math.max(0.75, Math.min(24, (slot * (lanes > 1 ? 0.8 : 0.9)) / lanes - gap));
    const full = barWidth * lanes + gap * (lanes - 1);
    const base = new Array<number>(n).fill(0);
    return series.map((s, lane) => {
      let d = '';
      s.values.forEach((v, i) => {
        if (v == null || v === 0) return;
        if (form === 'stacked') {
          const from = y(base[i]) - (base[i] > 0 ? 2 : 0);
          base[i] += v;
          const to = y(base[i]);
          if (from - to > 0) d += `M${px(i) - full / 2},${from}V${to}h${barWidth}V${from}Z`;
        } else {
          d += columnPath(px(i) - full / 2 + lane * (barWidth + gap), barWidth, y(0), y(v));
        }
      });
      return <path key={s.name} d={d} fill={seriesColor(s.slot)} />;
    });
  }, [geometry, series, form, n]);

  return (
    <div>
      <Legend series={series} line={form === 'line'} />
      <div
        ref={ref}
        className="relative rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        style={{ height }}
        tabIndex={0}
        role="group"
        aria-label={`${panel.title} by ${xName}, ${n} points. Use the arrow keys to read values.`}
        onPointerMove={move}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        {geometry && (
          <svg width={width} height={height} fontSize={11} fill="var(--muted-foreground)" aria-hidden="true">
            <YAxis ticks={geometry.ticks} y={geometry.y} left={geometry.left} right={geometry.right} />
            {at !== null &&
              (form === 'line' ? (
                <line
                  x1={geometry.px(at)}
                  x2={geometry.px(at)}
                  y1={MARGIN.top}
                  y2={geometry.bottom}
                  stroke="var(--chart-axis)"
                />
              ) : (
                <rect
                  x={geometry.px(at) - geometry.slot / 2}
                  width={geometry.slot}
                  y={MARGIN.top}
                  height={geometry.bottom - MARGIN.top}
                  fill="var(--accent)"
                />
              ))}
            {marks}
            {at !== null &&
              form === 'line' &&
              series.map(s =>
                s.values[at] == null ? null : (
                  <circle
                    key={s.name}
                    cx={geometry.px(at)}
                    cy={geometry.y(s.values[at]!)}
                    r={4}
                    fill={seriesColor(s.slot)}
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                )
              )}
            <XLabels ticks={geometry.xTicks} y={height - 8} right={geometry.right} />
          </svg>
        )}
        {geometry && at !== null && (
          <Tooltip
            x={geometry.px(at)}
            y={MARGIN.top}
            width={width}
            title={title(at)}
            rows={series
              .filter(s => series.length === 1 || s.values[at] !== undefined)
              .map(s => ({ value: show(s.values[at]), name: s.name, slot: s.slot }))}
          />
        )}
      </div>
    </div>
  );
};

/**
 * A NULL breaks the line; a period the query simply didn't return doesn't. A
 * point with no neighbor on either side is drawn as a dot so it can't vanish.
 */
const LineMark: React.FC<{ s: Series; px: (i: number) => number; y: (v: number) => number; area: boolean }> = ({
  s,
  px,
  y,
  area,
}) => {
  const runs: number[][] = [];
  let run: number[] = [];
  s.values.forEach((v, i) => {
    if (v === null) {
      if (run.length) runs.push(run);
      run = [];
    } else if (v !== undefined) {
      run.push(i);
    }
  });
  if (run.length) runs.push(run);
  const color = seriesColor(s.slot);
  const line = (r: number[]) => r.map((i, k) => `${k ? 'L' : 'M'}${px(i).toFixed(1)},${y(s.values[i]!).toFixed(1)}`).join('');
  const long = runs.filter(r => r.length > 1);
  return (
    <g>
      {area &&
        long.map(r => (
          <path
            key={r[0]}
            d={`${line(r)}L${px(r[r.length - 1])},${y(0)}L${px(r[0])},${y(0)}Z`}
            fill={color}
            opacity={0.1}
          />
        ))}
      <path d={long.map(line).join('')} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {runs
        .filter(r => r.length === 1)
        .map(([i]) => (
          <circle key={i} cx={px(i)} cy={y(s.values[i]!)} r={4} fill={color} />
        ))}
    </g>
  );
};

// ---------------------------------------------------------------------------
// Horizontal bars: names stay readable however long they are
// ---------------------------------------------------------------------------

const HBars: React.FC<{ panel: Panel; labels: string[]; stacked: boolean }> = ({ panel, labels, stacked }) => {
  const { series } = panel;
  const [min, max] = valueRange(series, stacked);
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  const span = hi - lo || 1;
  const zero = (-lo / span) * 100;
  const single = series.length === 1;
  const thickness = single || stacked ? 18 : series.length <= 3 ? 12 : 8;

  return (
    <div>
      <Legend series={series} />
      <div
        className="grid gap-x-3 items-center text-xs"
        style={{ gridTemplateColumns: 'fit-content(min(260px, 35%)) minmax(0, 1fr)', rowGap: single || stacked ? 6 : 12 }}
        role="list"
        aria-label={panel.title}
      >
        {labels.map((label, i) => {
          const total = series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0);
          const summary = series
            .filter(s => s.values[i] !== undefined)
            .map(s => (single ? show(s.values[i]) : `${s.name}: ${show(s.values[i])}`))
            .join('\n');
          return (
            <React.Fragment key={i}>
              <div className="truncate text-right text-foreground" title={label}>
                {label}
              </div>
              {/* Room on the right for the value beside the longest bar. */}
              <div role="listitem" aria-label={`${label}: ${summary}`} title={`${label}\n${summary}`} className="pr-16">
                {stacked ? (
                  <div className="flex items-center" style={{ height: thickness }}>
                    {series.map(s => {
                      const v = s.values[i];
                      return v ? (
                        <div
                          key={s.name}
                          className="h-full mr-0.5 last-of-type:rounded-r"
                          style={{ width: `calc(${(v / span) * 100}% - 2px)`, minWidth: 1, background: seriesColor(s.slot) }}
                        />
                      ) : null;
                    })}
                    <span className="ml-1.5 text-muted-foreground tabular-nums whitespace-nowrap">{formatCompact(total)}</span>
                  </div>
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {series.map(s => {
                      const v = s.values[i];
                      if (v === undefined && !single) return null;
                      const size = (Math.abs(v ?? 0) / span) * 100;
                      const negative = (v ?? 0) < 0;
                      return (
                        <div key={s.name} className="relative" style={{ height: Math.max(thickness, single ? 18 : 12) }}>
                          <div
                            className={`absolute top-1/2 -translate-y-1/2 ${negative ? 'rounded-l' : 'rounded-r'}`}
                            style={{
                              left: `${negative ? zero - size : zero}%`,
                              width: `${size}%`,
                              minWidth: v ? 1 : 0,
                              height: thickness,
                              background: seriesColor(s.slot),
                            }}
                          />
                          {/* A negative bar's value sits on the empty side of zero. */}
                          <span
                            className="absolute top-1/2 -translate-y-1/2 ml-1.5 text-muted-foreground tabular-nums whitespace-nowrap leading-none"
                            style={{ left: `${negative ? zero : zero + size}%` }}
                          >
                            {v == null ? 'no value' : formatCompact(v)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Scatter
// ---------------------------------------------------------------------------

const DOT_CELL = 6;

/**
 * Dots closer than a dot's own width are drawn once and darker, so 100,000 rows
 * cost no more than the pixels they cover and no outlier is ever sampled away.
 */
const Scatter: React.FC<{ data: Of<'scatter'>; height: number }> = ({ data, height }) => {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);

  const g = useMemo(() => {
    if (width === 0) return null;
    const { xs, ys, xTime } = data;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < xs.length; i++) {
      if (xs[i] < x0) x0 = xs[i];
      if (xs[i] > x1) x1 = xs[i];
      if (ys[i] < y0) y0 = ys[i];
      if (ys[i] > y1) y1 = ys[i];
    }
    const yTicks = niceTicks(y0, y1);
    const left = leftMargin(yTicks);
    const right = width - MARGIN.right;
    const bottom = height - MARGIN.bottom - 16;
    const time = xTime ? timeTicks(x0, x1, Math.max(2, Math.floor((right - left) / 90))) : null;
    const xNumbers = time ? [] : niceTicks(x0, x1, Math.max(3, Math.floor((right - left) / 100)));
    const [xLo, xHi] = time ? [x0, x1 > x0 ? x1 : x0 + 1] : [xNumbers[0], xNumbers[xNumbers.length - 1]];
    const yLo = yTicks[0];
    const yHi = yTicks[yTicks.length - 1];
    const px = (v: number) => left + ((v - xLo) / (xHi - xLo)) * (right - left);
    const py = (v: number) => bottom - ((v - yLo) / (yHi - yLo)) * (bottom - MARGIN.top);

    const cells = new Map<number, { i: number; count: number }>();
    for (let i = 0; i < xs.length; i++) {
      const key = Math.round(px(xs[i]) / DOT_CELL) * 10_000 + Math.round(py(ys[i]) / DOT_CELL);
      const cell = cells.get(key);
      if (cell) cell.count++;
      else cells.set(key, { i, count: 1 });
    }
    const dots = [...cells.values()].map(c => ({ ...c, x: px(xs[c.i]), y: py(ys[c.i]) }));
    const crowded = dots.length < xs.length;
    const paths = ['', '', ''];
    for (const d of dots) {
      paths[!crowded ? 1 : d.count === 1 ? 0 : d.count < 6 ? 1 : 2] += `M${d.x.toFixed(1)},${d.y.toFixed(1)}h0`;
    }
    const xMax = Math.max(...xNumbers.map(Math.abs));
    const xTicks = time
      ? time.values.map(t => ({ x: px(t), label: formatTimeTick(t, time.unit) }))
      : xNumbers.map(t => ({ x: px(t), label: formatAxis(t, xMax) }));
    return { yTicks, xTicks, left, right, bottom, py, dots, paths, crowded };
  }, [width, height, data]);

  const move = (e: React.PointerEvent) => {
    if (!g || !ref.current) return;
    const box = ref.current.getBoundingClientRect();
    const mx = e.clientX - box.left;
    const my = e.clientY - box.top;
    let best = -1;
    let distance = 24 ** 2;
    g.dots.forEach((d, i) => {
      const q = (d.x - mx) ** 2 + (d.y - my) ** 2;
      if (q < distance) {
        distance = q;
        best = i;
      }
    });
    setActive(best === -1 ? null : best);
  };

  const dot = g && active !== null ? g.dots[active] : undefined;
  const showX = (v: number) => (data.xTime ? formatTime(v, 'minute') : formatNumber(v));

  return (
    <div>
      <div className="text-xs text-muted-foreground mb-1">{data.yName}</div>
      <div
        ref={ref}
        className="relative"
        style={{ height }}
        role="img"
        aria-label={`${data.yName} against ${data.xName}, ${data.xs.length} points. Switch to Table to read values.`}
        onPointerMove={move}
        onPointerLeave={() => setActive(null)}
      >
        {g && (
          <svg width={width} height={height} fontSize={11} fill="var(--muted-foreground)" aria-hidden="true">
            <YAxis ticks={g.yTicks} y={g.py} left={g.left} right={g.right} />
            {g.paths.map((d, i) =>
              d ? (
                <path key={i} d={d} stroke="var(--chart-1)" strokeWidth={8} strokeLinecap="round" opacity={[0.35, 0.65, 1][i]} />
              ) : null
            )}
            {dot && <circle cx={dot.x} cy={dot.y} r={5} fill="var(--chart-1)" stroke="var(--foreground)" strokeWidth={1.5} />}
            <XLabels ticks={g.xTicks} y={g.bottom + 18} right={g.right} />
            <text x={(g.left + g.right) / 2} y={height - 6} textAnchor="middle">
              {data.xName}
            </text>
          </svg>
        )}
        {dot && (
          <Tooltip
            x={dot.x}
            y={Math.min(dot.y, height - 90)}
            width={width}
            title={dot.count > 1 ? `One of ${dot.count.toLocaleString('en-US')} rows around here` : 'One row'}
            rows={[
              { value: formatNumber(data.ys[dot.i]), name: data.yName },
              { value: showX(data.xs[dot.i]), name: data.xName },
            ]}
          />
        )}
      </div>
      {g?.crowded && (
        <div className="text-xs text-muted-foreground mt-1">Darker dots are several rows close together.</div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Histogram
// ---------------------------------------------------------------------------

const Histogram: React.FC<{ data: Of<'histogram'>; height: number }> = ({ data, height }) => {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const { bins } = data;
  const ticks = niceTicks(0, Math.max(...bins.map(b => b.count)));
  const left = leftMargin(ticks);
  const right = Math.max(left + 1, width - MARGIN.right);
  const bottom = height - MARGIN.bottom - 16;
  const slot = Math.min(80, (right - left) / bins.length);
  const y = (v: number) => bottom - (v / ticks[ticks.length - 1]) * (bottom - MARGIN.top);
  const edges = [...bins.map(b => b.from), bins[bins.length - 1].to];
  const axisMax = Math.max(...edges.map(Math.abs));
  const every = Math.max(1, Math.ceil(64 / slot));
  const at = active !== null && active < bins.length ? active : null;
  const total = bins.reduce((sum, b) => sum + b.count, 0);

  const move = (e: React.PointerEvent) => {
    if (!ref.current) return;
    const i = Math.floor((e.clientX - ref.current.getBoundingClientRect().left - left) / slot);
    setActive(i >= 0 && i < bins.length ? i : null);
  };

  return (
    <div>
      <div className="text-xs text-muted-foreground mb-1">Number of rows</div>
      <div
        ref={ref}
        className="relative"
        style={{ height }}
        role="img"
        aria-label={`How ${data.name} is spread across ${total} rows. Switch to Table to read values.`}
        onPointerMove={move}
        onPointerLeave={() => setActive(null)}
      >
        {width > 0 && (
          <svg width={width} height={height} fontSize={11} fill="var(--muted-foreground)" aria-hidden="true">
            <YAxis ticks={ticks} y={y} left={left} right={right} />
            {bins.map((b, i) =>
              b.count === 0 ? null : (
                <path
                  key={b.from}
                  d={columnPath(left + i * slot + 1, Math.max(1, slot - 2), y(0), y(b.count))}
                  fill="var(--chart-1)"
                  opacity={at === null || at === i ? 1 : 0.55}
                />
              )
            )}
            <XLabels
              ticks={edges
                .map((e, i) => ({ x: left + i * slot, label: formatAxis(e, axisMax), i }))
                .filter(t => t.i % every === 0)}
              y={bottom + 18}
              right={right}
            />
            <text x={(left + right) / 2} y={height - 6} textAnchor="middle">
              {data.name}
            </text>
          </svg>
        )}
        {at !== null && (
          <Tooltip
            x={left + (at + 0.5) * slot}
            y={MARGIN.top}
            width={width}
            title={
              bins[at].from === bins[at].to
                ? formatNumber(bins[at].from)
                : `${formatNumber(bins[at].from)} up to ${formatNumber(bins[at].to)}`
            }
            rows={[{ value: formatNumber(bins[at].count), name: bins[at].count === 1 ? 'row' : 'rows' }]}
          />
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

const Stats: React.FC<{ data: Of<'stat'> }> = ({ data }) => (
  <div>
    {data.caption && <div className="text-sm text-muted-foreground mb-3">{data.caption}</div>}
    <dl className="flex flex-wrap gap-x-12 gap-y-5 m-0">
      {data.items.map((item, i) => (
        <div key={i} className="min-w-0">
          <dt className="text-sm text-muted-foreground truncate" title={item.label}>
            {item.label}
          </dt>
          <dd
            className={`m-0 font-semibold text-foreground leading-tight break-words ${data.items.length <= 3 ? 'text-5xl' : 'text-3xl'}`}
          >
            {item.value === null ? '—' : formatNumber(item.value)}
          </dd>
        </div>
      ))}
    </dl>
  </div>
);

// ---------------------------------------------------------------------------

/** `height` is for a single plot; bars by name take what their rows need. */
const ChartView: React.FC<{ data: ChartData; height: number }> = ({ data, height }) => {
  switch (data.type) {
    case 'empty':
      return <div className="py-8 text-center text-sm text-muted-foreground">{data.message}</div>;
    case 'stat':
      return <Stats data={data} />;
    case 'scatter':
      return <Scatter data={data} height={height} />;
    case 'histogram':
      return <Histogram data={data} height={height} />;
    case 'cartesian': {
      const { panels, x, form, xName } = data;
      return (
        <div className={panels.length > 1 ? 'grid grid-cols-1 2xl:grid-cols-2 gap-x-8 gap-y-6' : ''}>
          {panels.map(panel => (
            <div key={panel.title} className="min-w-0">
              <div className="text-sm text-foreground font-medium mb-2 truncate" title={panel.title}>
                {panel.title} <span className="font-normal text-muted-foreground">by {xName}</span>
              </div>
              {form !== 'line' && x.kind === 'category' && !x.ordinal ? (
                <HBars panel={panel} labels={x.labels} stacked={form === 'stacked'} />
              ) : (
                <XYChart panel={panel} x={x} xName={xName} form={form} height={panels.length > 1 ? 240 : height} />
              )}
            </div>
          ))}
        </div>
      );
    }
  }
};

export default React.memo(ChartView);
