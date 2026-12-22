import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChartColumn, ChevronDown, Download, Info, Table2 } from 'lucide-react';
import type { CellValue, Row, TableColumn } from '../../types/api';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import ChartView from './ChartView';
import {
  buildChart,
  profileColumns,
  recommend,
  specForType,
  specForX,
  TIME_UNITS,
  xOptions,
  yOptions,
  type ChartData,
  type ChartSpec,
  type ChartType,
  type ColumnProfile,
} from './chartData';

const PAGE_SIZE = 100;

export interface ResultData {
  /** The question this answers; empty for SQL somebody typed. */
  title: string;
  success: boolean;
  message?: string;
  rowCount: number;
  executionMs: number;
  /** Only the first `rows.length` rows were read; the query has more. */
  truncated: boolean;
  columns: TableColumn[];
  rows: Row[];
}

interface Props {
  result: ResultData;
  busy: boolean;
  onLoadAll: () => void;
  onExport: () => void;
  /** Shown under answers too short to fill the pane: one row, none, or an error. */
  next: React.ReactNode;
}

type ViewMode = 'table' | 'chart';

/**
 * How results open. `auto`: as a chart when the data suits one, else a table.
 * `table`: always a table. It is simply the last button pressed.
 */
type ViewPreference = 'auto' | 'table';
const PREFERENCE_KEY = 'intelquery-result-view';

const readPreference = (): ViewPreference =>
  localStorage.getItem(PREFERENCE_KEY) === 'table' ? 'table' : 'auto';

/** Choices made for one result. Kept across re-runs that return the same columns. */
interface Choices {
  columns: string;
  mode?: ViewMode;
  spec?: ChartSpec;
}

const cellText = (v: CellValue) => (v === null ? 'NULL' : v);

export const formatMs = (ms: number): string => {
  if (ms < 1) return '< 1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
};

const Heading: React.FC<{ title: string; detail: string; children?: React.ReactNode }> = ({ title, detail, children }) => (
  <div className="shrink-0 flex items-start gap-x-4 gap-y-2 flex-wrap px-6 pt-4 pb-3">
    <div className="flex-1 min-w-[200px]">
      <h2 className="m-0 text-lg font-semibold leading-snug text-foreground line-clamp-2" title={title || undefined}>
        {title.replace(/@(\w+)/g, '$1') || 'Query result'}
      </h2>
      <p className="m-0 text-xs text-muted-foreground">{detail}</p>
    </div>
    <div className="flex items-center gap-1">{children}</div>
  </div>
);

const ResultsView: React.FC<Props> = ({ result, busy, onLoadAll, onExport, next }) => {
  const { title, success, message, rowCount, executionMs, truncated, columns, rows } = result;

  const [preference, setPreference] = useState(readPreference);
  const [stored, setChoices] = useState<Choices>({ columns: '' });

  const signature = columns.map(c => c.name).join('\u0000');
  const choices: Choices = stored.columns === signature ? stored : { columns: signature };

  const profiles = useMemo(() => profileColumns(columns, rows), [columns, rows]);
  const recommended = useMemo(() => recommend(profiles, rows), [profiles, rows]);

  const nextSection = next && <div className="mt-6 px-6 py-6 border-t border-border">{next}</div>;

  if (!success) {
    return (
      <div className="h-full overflow-y-auto">
        <Heading title={title} detail={`Failed after ${formatMs(executionMs)}`} />
        <div className="mx-6 mb-6 bg-destructive/10 border border-destructive rounded-lg px-4 py-3 text-sm text-destructive whitespace-pre-wrap break-words">
          {message ?? 'Query execution failed'}
        </div>
        {nextSection}
      </div>
    );
  }
  if (rowCount === 0 || columns.length === 0) {
    return (
      <div className="h-full overflow-y-auto">
        <Heading title={title} detail={`No rows, ${formatMs(executionMs)}`} />
        <p className="px-6 m-0 text-sm text-muted-foreground">{message ?? 'The query ran and returned no rows.'}</p>
        {nextSection}
      </div>
    );
  }

  const mode: ViewMode = !recommended
    ? 'table'
    : choices.mode ?? (preference === 'auto' && recommended.auto ? 'chart' : 'table');

  const pickMode = (next: ViewMode) => {
    setChoices({ ...choices, mode: next });
    const pref: ViewPreference = next === 'table' ? 'table' : 'auto';
    setPreference(pref);
    localStorage.setItem(PREFERENCE_KEY, pref);
  };

  // One row is always numbers, several never are, whatever was picked before.
  const picked = choices.spec && (choices.spec.type === 'stat') === (rows.length === 1) ? choices.spec : undefined;

  const total = rowCount.toLocaleString('en-US');
  return (
    <div className="h-full flex flex-col">
      <Heading
        title={title}
        detail={`${truncated ? 'First ' : ''}${total} ${rowCount === 1 ? 'row' : 'rows'}, ${formatMs(executionMs)}`}
      >
        <div className="flex rounded-md border border-border overflow-hidden mr-1" role="group" aria-label="View results as">
          <ModeButton active={mode === 'table'} onClick={() => pickMode('table')} icon={<Table2 className="w-3.5 h-3.5" />}>
            Table
          </ModeButton>
          <ModeButton
            active={mode === 'chart'}
            onClick={() => pickMode('chart')}
            disabled={!recommended}
            title={recommended ? undefined : 'Nothing here to chart: it needs numbers, dates or repeating values'}
            icon={<ChartColumn className="w-3.5 h-3.5" />}
          >
            Chart
          </ModeButton>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={onExport}>
          <Download className="w-4 h-4" />
          Export CSV
        </button>
      </Heading>

      {truncated && (
        <div className="shrink-0 mx-6 mb-3 flex items-center gap-3 px-3 py-2 rounded-lg border border-border bg-surface-inset text-sm text-foreground">
          <Info className="w-4 h-4 shrink-0 text-muted-foreground" />
          <span className="flex-1">
            This query has more than {total} rows, so only the first {total} were loaded. Charts, totals and the
            CSV cover just those. For exact totals, ask for a summary (for example "per month"), or load everything.
          </span>
          <button className="btn btn-secondary btn-sm" onClick={onLoadAll} disabled={busy}>
            {busy ? 'Loading...' : 'Load all rows'}
          </button>
        </div>
      )}

      {mode === 'chart' && recommended ? (
        <ChartPane
          profiles={profiles}
          rows={rows}
          spec={picked ?? recommended.spec}
          onChange={spec => setChoices({ ...choices, mode: 'chart', spec })}
          onReset={picked ? () => setChoices({ ...choices, spec: undefined }) : undefined}
          next={nextSection}
        />
      ) : rows.length === 1 ? (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
          <div className="shrink-0 flex flex-col">
            <ResultTable columns={columns} rows={rows} />
          </div>
          {nextSection}
        </div>
      ) : (
        <ResultTable columns={columns} rows={rows} />
      )}
    </div>
  );
};

const ModeButton: React.FC<{
  active: boolean;
  disabled?: boolean;
  title?: string;
  icon: React.ReactNode;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ active, disabled, title, icon, onClick, children }) => (
  <button
    className={`px-3 py-1 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed ${
      active ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground enabled:hover:bg-accent'
    }`}
    aria-pressed={active}
    disabled={disabled}
    title={title}
    onClick={onClick}
  >
    {icon}
    {children}
  </button>
);

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

/** Only one page of rows is ever in the DOM. */
const ResultTable = React.memo<{ columns: TableColumn[]; rows: Row[] }>(({ columns, rows }) => {
  const [position, setPosition] = useState({ rows, page: 0 });
  // A new result starts on its first page.
  const page = position.rows === rows ? position.page : 0;
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const visible = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const go = (next: number) => setPosition({ rows, page: next });

  return (
    <>
      <div className="flex-1 min-h-0 overflow-auto border-t border-border">
        <table className="w-full text-sm border-collapse">
          <thead className="bg-card sticky top-0 z-10">
            <tr>
              {columns.map((c, i) => (
                <th
                  key={i}
                  className="px-3 first:pl-6 py-2 text-left text-foreground font-semibold border-b border-border whitespace-nowrap"
                >
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, idx) => (
              <tr key={idx} className="border-t border-border hover:bg-accent">
                {row.map((cell, cellIdx) => (
                  <td
                    key={cellIdx}
                    className={`px-3 first:pl-6 py-1.5 max-w-xs overflow-hidden text-ellipsis whitespace-nowrap ${cell === null ? 'text-muted-foreground italic' : 'text-foreground'}`}
                    title={cellText(cell)}
                  >
                    {cellText(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && (
        <div className="shrink-0 flex items-center gap-2 px-6 py-2 border-t border-border">
          <button className="btn btn-secondary btn-sm" onClick={() => go(page - 1)} disabled={page === 0}>
            Previous
          </button>
          <span className="text-xs text-muted-foreground">
            Page {(page + 1).toLocaleString('en-US')} of {totalPages.toLocaleString('en-US')}
          </span>
          <button className="btn btn-secondary btn-sm" onClick={() => go(page + 1)} disabled={page >= totalPages - 1}>
            Next
          </button>
        </div>
      )}
    </>
  );
});
ResultTable.displayName = 'ResultTable';

// ---------------------------------------------------------------------------
// Chart and its controls
// ---------------------------------------------------------------------------

const TYPE_LABEL: Record<Exclude<ChartType, 'stat'>, string> = {
  bar: 'Bars',
  stacked: 'Stacked bars',
  line: 'Line',
  scatter: 'Scatter',
  histogram: 'Spread of values',
};

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
    {label}
    {children}
  </label>
);

const CONTROL =
  'px-2 py-1 border border-input rounded bg-surface-inset text-foreground text-xs max-w-[180px] focus:outline-none focus:border-primary';

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <Field label={label}>
      <select className={CONTROL} value={value} onChange={e => onChange(e.target.value as T)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </Field>
  );
}

const NONE = '';

const ChartPane: React.FC<{
  profiles: ColumnProfile[];
  rows: Row[];
  spec: ChartSpec;
  onChange: (spec: ChartSpec) => void;
  /** Present once the chart differs from the suggested one. */
  onReset?: () => void;
  /** Goes under single-row numbers, which leave most of the pane free. */
  next: React.ReactNode;
}> = ({ profiles, rows, spec, onChange, onReset, next }) => {
  const data: ChartData = useMemo(() => buildChart(spec, profiles, rows), [spec, profiles, rows]);
  const types = useMemo(
    () =>
      (Object.keys(TYPE_LABEL) as Exclude<ChartType, 'stat'>[])
        .map(t => [t, specForType(t, spec, profiles, rows)] as const)
        .filter(([, s]) => s !== null),
    [spec, profiles, rows]
  );

  const set = (patch: Partial<ChartSpec>) => onChange({ ...spec, ...patch });
  const isCartesian = spec.type === 'bar' || spec.type === 'line' || spec.type === 'stacked';
  const xs = xOptions(profiles, spec.type).filter(p => spec.type !== 'scatter' || p.index !== spec.y[0]);
  const ys = yOptions(profiles).filter(p => p.index !== spec.x);
  const splits = profiles.filter(p => p.kind === 'category' && p.index !== spec.x);
  const xIsTime = spec.x !== null && profiles[spec.x].kind === 'time';
  const names = (list: ColumnProfile[]) => list.map(p => [String(p.index), p.name] as [string, string]);
  const cartesian = data.type === 'cartesian' ? data : null;

  const setSeries = (value: string) => {
    const series = value === NONE ? null : Number(value);
    const type = spec.type === 'stacked' && series === null && spec.y.length < 2 ? 'bar' : spec.type;
    set({ series, type });
  };
  const toggleMeasure = (index: number, on: boolean) => {
    const y = on ? [...spec.y, index].sort((a, b) => a - b) : spec.y.filter(i => i !== index);
    set({ y, type: spec.type === 'stacked' && y.length < 2 && spec.series === null ? 'bar' : spec.type });
  };

  // Plots grow into the pane instead of leaving the space under them blank.
  const paneRef = useRef<HTMLDivElement>(null);
  const [paneHeight, setPaneHeight] = useState(0);
  useLayoutEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const measure = () => setPaneHeight(el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {spec.type !== 'stat' && (
        <div className="flex items-center gap-x-4 gap-y-2 flex-wrap px-6 py-2 border-y border-border shrink-0">
          <Select
            label="Chart"
            value={spec.type}
            options={types.map(([t]) => [t, TYPE_LABEL[t]])}
            onChange={t => {
              const next = types.find(([type]) => type === t)?.[1];
              if (next) onChange(next);
            }}
          />
          {spec.type !== 'histogram' && (
            <Select label="Across" value={String(spec.x)} options={names(xs)} onChange={v => onChange(specForX(Number(v), spec, profiles))} />
          )}
          {isCartesian ? (
            <Field label="Measure">
              <DropdownMenu>
                <DropdownMenuTrigger className={`${CONTROL} inline-flex items-center gap-1`} aria-label="Measure">
                  <span className="truncate">
                    {spec.y.length === 0 ? 'Number of rows' : spec.y.map(i => profiles[i].name).join(', ')}
                  </span>
                  <ChevronDown className="w-3 h-3 shrink-0" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
                  <DropdownMenuCheckboxItem checked={spec.y.length === 0} onCheckedChange={() => set({ y: [] })}>
                    Number of rows
                  </DropdownMenuCheckboxItem>
                  {ys.map(p => (
                    <DropdownMenuCheckboxItem
                      key={p.index}
                      checked={spec.y.includes(p.index)}
                      onCheckedChange={on => toggleMeasure(p.index, on)}
                      // Stays open so several can be ticked in one go.
                      onSelect={e => e.preventDefault()}
                    >
                      {p.name}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </Field>
          ) : (
            <Select
              label={spec.type === 'scatter' ? 'Up' : 'Measure'}
              value={String(spec.y[0])}
              options={names(ys)}
              onChange={v => set({ y: [Number(v)] })}
            />
          )}
          {isCartesian && splits.length > 0 && (
            <Select
              label="Split by"
              value={spec.series === null ? NONE : String(spec.series)}
              options={[[NONE, 'Nothing'], ...names(splits)]}
              onChange={setSeries}
            />
          )}
          {isCartesian && xIsTime && (
            <Select
              label="Dates by"
              value={spec.bucket}
              options={[
                ['auto', 'Automatic'],
                ['none', 'Exact date'],
                ...TIME_UNITS.map(u => [u, u[0].toUpperCase() + u.slice(1)] as [ChartSpec['bucket'], string]),
              ]}
              onChange={bucket => set({ bucket })}
            />
          )}
          {isCartesian && spec.y.length > 0 && (cartesian?.combined || spec.agg !== 'auto') && (
            <Select
              label="Combine by"
              value={spec.agg}
              options={[
                ['auto', 'Automatic'],
                ['sum', 'Sum'],
                ['avg', 'Average'],
                ['min', 'Lowest'],
                ['max', 'Highest'],
                ['count', 'Count'],
              ]}
              onChange={agg => set({ agg })}
            />
          )}
          {cartesian?.x.kind === 'category' && !cartesian.x.ordinal && cartesian.xTotal > 10 && (
            <Select
              label="Show"
              value={String(spec.limit)}
              options={[10, 20, 50].map(n => [String(n), `Top ${n}`])}
              onChange={v => set({ limit: Number(v) })}
            />
          )}
          {onReset && (
            <button className="text-xs text-primary hover:underline ml-auto" onClick={onReset}>
              Back to suggested chart
            </button>
          )}
        </div>
      )}
      <div ref={paneRef} className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
        {/* 110: padding, legend and the notes under the plot. */}
        <ChartView data={data} height={Math.min(640, Math.max(260, paneHeight - 110))} />
        {data.type !== 'empty' && data.notes.length > 0 && (
          <p className="text-xs text-muted-foreground mt-3 mb-0">{data.notes.join(' ')}</p>
        )}
        {spec.type === 'stat' && <div className="-mx-6">{next}</div>}
      </div>
    </div>
  );
};

export default ResultsView;
