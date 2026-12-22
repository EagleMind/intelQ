import { describe, expect, it } from 'vitest';
import type { Row, TableColumn } from '../../types/api';
import {
  buildChart,
  defaultAgg,
  floorTime,
  niceTicks,
  parseNumber,
  parseTime,
  profileColumns,
  recommend,
  specForType,
  specForX,
  timeTicks,
  type ChartData,
  type ChartSpec,
} from './chartData';

const cols = (...names: string[]): TableColumn[] =>
  names.map(n => {
    const [name, data_type = ''] = n.split(':');
    return { name, data_type, nullable: true };
  });

function chart(names: string[], rows: Row[], patch: Partial<ChartSpec> = {}) {
  const profiles = profileColumns(cols(...names), rows);
  const rec = recommend(profiles, rows);
  if (!rec) throw new Error('no recommendation');
  return { rec, profiles, data: buildChart({ ...rec.spec, ...patch }, profiles, rows) };
}

function cartesian(data: ChartData) {
  if (data.type !== 'cartesian') throw new Error(`expected cartesian, got ${data.type}`);
  return data;
}

const day = (i: number) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);

describe('parsing', () => {
  it('accepts plain numbers only', () => {
    expect(['12', '-3.5', '1e3', '.5'].map(parseNumber)).toEqual([12, -3.5, 1000, 0.5]);
    expect(['', ' ', '1,200', '12 kg', 'NaN', 'inf', '0x1f', '1e999', null].map(parseNumber)).toEqual(
      Array(9).fill(null)
    );
  });

  it('reads the date shapes the three databases return, without shifting them', () => {
    const noon = Date.UTC(2024, 2, 1, 12);
    expect(parseTime('2024-03-01 12:00:00')).toBe(noon);
    expect(parseTime('2024-03-01T12:00:00Z')).toBe(noon);
    expect(parseTime('2024-03-01 14:00:00+02:00')).toBe(noon);
    expect(parseTime('2024-03-01 12:00:00.250000')).toBe(noon + 250);
    expect(parseTime('2024-03')).toBe(Date.UTC(2024, 2, 1));
    expect(['2024', '2024-13-01', '2024-00', '12:30:00', '01/02/2024'].map(parseTime)).toEqual(
      Array(5).fill(null)
    );
  });
});

describe('profileColumns', () => {
  const kindOf = (name: string, values: (string | null)[]) => {
    const p = profileColumns(cols(name), values.map(v => [v]))[0];
    return p.kind;
  };

  it('does not treat IDs, codes, or years as amounts', () => {
    expect(kindOf('customer_id', ['1', '2'])).toBe('category');
    expect(kindOf('customerId', ['1', '2'])).toBe('category');
    expect(kindOf('dept', ['0042', '0043'])).toBe('category');
    expect(kindOf('year', ['2023', '2024'])).toBe('category');
    expect(kindOf('zip:TEXT', ['90210', '10001'])).toBe('category');
    expect(kindOf('count(id)', ['4', '9'])).toBe('number');
    expect(kindOf('orders_per_day', ['4', '9'])).toBe('number');
    expect(kindOf('month', ['40', '900'])).toBe('number');
  });

  it('tells repeated column names apart', () => {
    const p = profileColumns(cols('n', 'n'), [['1', '2'], ['3', '4']]);
    expect(p.map(c => c.name)).toEqual(['n', 'n (2)']);
  });

  it('tolerates NULLs and a few bad values', () => {
    expect(kindOf('amount', [...Array(50).fill('5'), 'n/a', null])).toBe('number');
    expect(kindOf('amount', [null, null])).toBe('none');
  });

  it('sets long text, JSON and blobs aside', () => {
    expect(kindOf('body', ['x'.repeat(200), 'y'.repeat(90)])).toBe('none');
    expect(kindOf('meta', ['{"a":1}', '{"a":2}'])).toBe('none');
    expect(kindOf('data', ['0xdeadbeef00', '0xdeadbeef01'])).toBe('none');
  });
});

describe('recommend', () => {
  it('picks a chart by the shape of the result', () => {
    const type = (names: string[], rows: Row[]) => {
      const { rec } = chart(names, rows);
      return [rec.spec.type, rec.auto];
    };
    expect(type(['COUNT(*)'], [['42']])).toEqual(['stat', true]);
    expect(type(['day', 'total'], [[day(0), '4'], [day(1), '6']])).toEqual(['line', true]);
    expect(type(['country', 'n'], [['ES', '4'], ['FR', '6']])).toEqual(['bar', true]);
    expect(type(['w', 'h'], Array.from({ length: 9 }, (_, i) => [`${i}.5`, `${i * 2}`]))).toEqual(['scatter', true]);
    expect(type(['w'], Array.from({ length: 12 }, (_, i) => [`${i}.5`]))).toEqual(['histogram', true]);
  });

  it('offers a chart for record listings but does not force it', () => {
    const rows: Row[] = [
      ['1', 'Ann', day(0), '10'],
      ['2', 'Bob', day(1), '20'],
    ];
    expect(chart(['id', 'name', 'created_at', 'total'], rows).rec.auto).toBe(false);
    expect(chart(['status'], [['paid'], ['open'], ['paid']]).rec.auto).toBe(false);
  });

  it('has nothing to offer for empty or text-only single-row results', () => {
    const rec = (names: string[], rows: Row[]) => recommend(profileColumns(cols(...names), rows), rows);
    expect(rec(['a'], [])).toBeNull();
    expect(rec(['name'], [['Ann']])).toBeNull();
    expect(rec(['a', 'b'], [[null, null], [null, null]])).toBeNull();
  });

  it('uses the name, not the ID, and splits by the smaller category', () => {
    const top = chart(['customer_id', 'name', 'total'], [['7', 'Ann', '5'], ['9', 'Bob', '3']]);
    expect(top.rec.spec).toMatchObject({ x: 1, y: [2], series: null });
    const rows: Row[] = ['a', 'b', 'c'].flatMap(p => ['EU', 'US'].map(r => [r, p, '1']));
    expect(chart(['region', 'product', 'n'], rows).rec.spec).toMatchObject({ x: 1, series: 0 });
  });

  it('switches type only when the data allows it', () => {
    const { rec, profiles } = chart(['country', 'n'], [['ES', '4'], ['FR', '6']]);
    const rows: Row[] = [['ES', '4'], ['FR', '6']];
    expect(specForType('line', rec.spec, profiles, rows)?.type).toBe('line');
    expect(specForType('stacked', rec.spec, profiles, rows)).toBeNull();
    expect(specForType('scatter', rec.spec, profiles, rows)).toBeNull();
    expect(specForType('histogram', rec.spec, profiles, rows)).toMatchObject({ x: null, y: [1] });
  });
});

describe('specForX', () => {
  it('draws names as bars and dates as a line', () => {
    const rows: Row[] = [[day(0), 'ES', '4'], [day(1), 'FR', '6']];
    const { rec, profiles } = chart(['day', 'country', 'n'], rows);
    const byCountry = specForX(1, rec.spec, profiles);
    expect(byCountry).toMatchObject({ type: 'bar', x: 1, series: null });
    expect(specForX(0, byCountry, profiles).type).toBe('line');
  });
});

describe('buildChart', () => {
  it('combines rows that share an x, summing amounts and averaging prices', () => {
    const rows: Row[] = [['ES', '10', '4'], ['ES', '30', '6'], ['FR', '5', '9']];
    const data = cartesian(chart(['country', 'amount', 'price'], rows).data);
    const value = (name: string) =>
      data.panels.flatMap(p => p.series).find(s => s.name === name)!.values;
    expect(value('amount')).toEqual([40, 5]);
    expect(value('price')).toEqual([5, 9]);
    expect(data.notes.join()).toContain('combined');
    expect([defaultAgg('avg_total'), defaultAgg('max(total)'), defaultAgg('revenue')]).toEqual(['avg', 'max', 'sum']);
  });

  it('keeps the query order when there is one, and ranks otherwise', () => {
    const labels = (rows: Row[]) => {
      const { x } = cartesian(chart(['name', 'n'], rows).data);
      return x.kind === 'category' ? x.labels : [];
    };
    expect(labels([['c', '1'], ['a', '2'], ['b', '3']])).toEqual(['c', 'a', 'b']);
    expect(labels([['a', '2'], ['b', '9'], ['c', '1']])).toEqual(['a', 'b', 'c']);
    expect(labels([['c', '2'], ['a', '9'], ['b', '1']])).toEqual(['a', 'c', 'b']);
    expect(labels([['c', '2'], ['a', '-9'], ['b', '1']])).toEqual(['c', 'b', 'a']);
  });

  it('draws the top categories and says what the rest hold', () => {
    const rows: Row[] = Array.from({ length: 1000 }, (_, i) => [`c${i}`, i < 20 ? '90' : '1']);
    const data = cartesian(chart(['customer', 'total'], rows).data);
    expect(data.x.kind === 'category' && data.x.labels.length).toBe(20);
    expect(data.notes.join()).toContain('20 largest of 1,000');
    expect(data.notes.join()).toContain('35%');
  });

  it('folds series past eight into Other without losing any of the total', () => {
    const rows: Row[] = Array.from({ length: 40 }, (_, i) => [day(i % 2), `s${i % 20}`, '1']);
    const data = cartesian(chart(['day', 'kind', 'n'], rows, { series: 1 }).data);
    const { series } = data.panels[0];
    expect(series).toHaveLength(8);
    expect(series[7]).toMatchObject({ name: 'Other', slot: -1 });
    const total = series.flatMap(s => s.values).reduce<number>((a, v) => a + (v ?? 0), 0);
    expect(total).toBe(40);
  });

  it('gives a series the same color whichever one is largest', () => {
    const slots = (a: string, b: string) =>
      cartesian(chart(['day', 'k', 'n'], [[day(0), 'x', a], [day(0), 'y', b], [day(1), 'x', a], [day(1), 'y', b]]).data)
        .panels[0].series.map(s => [s.name, s.slot]);
    expect(slots('1', '9')).toEqual(slots('9', '1'));
  });

  it('separates measures on different scales instead of using two axes', () => {
    const rows: Row[] = [[day(0), '100000', '3'], [day(1), '120000', '4']];
    expect(cartesian(chart(['day', 'revenue', 'orders'], rows).data).panels).toHaveLength(2);
    const close: Row[] = [[day(0), '10', '30'], [day(1), '12', '40']];
    expect(cartesian(chart(['day', 'a', 'b'], close).data).panels).toHaveLength(1);
  });

  it('tells a NULL value from a missing row', () => {
    const rows: Row[] = [[day(0), 'a', '1'], [day(1), 'a', null], [day(0), 'b', '2'], [day(2), 'b', '3']];
    const [a, b] = cartesian(chart(['day', 'k', 'n'], rows).data).panels[0].series;
    expect(a.values).toEqual([1, null, undefined]);
    expect(b.values).toEqual([2, undefined, 3]);
  });

  it('names NULL and blank categories, and reports rows without a date', () => {
    const data = cartesian(chart(['k', 'n'], [[null, '3'], ['', '2'], ['a', '1']]).data);
    expect(data.x).toMatchObject({ labels: ['(no value)', '(blank)', 'a'] });
    const dated = cartesian(chart(['day', 'n'], [[day(0), '3'], [null, '2'], [day(1), '1']]).data);
    expect(dated.notes.join()).toContain('1 row without a date');
  });

  it('refuses to stack negatives and averages', () => {
    const rows: Row[] = [['a', 'x', '1'], ['a', 'y', '-2'], ['b', 'x', '3'], ['b', 'y', '4']];
    expect(cartesian(chart(['k', 's', 'n'], rows, { type: 'stacked' }).data).form).toBe('bar');
    const ok: Row[] = rows.map(([k, s]) => [k, s, '1']);
    expect(cartesian(chart(['k', 's', 'n'], ok, { type: 'stacked' }).data).form).toBe('stacked');
    expect(cartesian(chart(['k', 's', 'n'], ok, { type: 'stacked', agg: 'avg' }).data).form).toBe('bar');
  });

  it('says so when there is nothing to plot', () => {
    const rows: Row[] = [['a', '1', null], ['b', '2', null]];
    const profiles = profileColumns(cols('k', 'n', 'z'), rows);
    const { spec } = recommend(profiles, rows)!;
    expect(buildChart({ ...spec, y: [2] }, profiles, rows).type).toBe('empty');
  });

  it('keeps every row in the histogram, outliers included', () => {
    const rows: Row[] = [...Array.from({ length: 500 }, (_, i) => [`${i % 50}`]), ['1000000']];
    const { data } = chart(['ms'], rows);
    if (data.type !== 'histogram') throw new Error(data.type);
    expect(data.bins.length).toBeLessThanOrEqual(42);
    expect(data.bins.reduce((s, b) => s + b.count, 0)).toBe(501);
  });
});

describe('scale', () => {
  const N = 300_000;

  it('groups a long time series by a date unit that keeps it readable', () => {
    const rows: Row[] = Array.from({ length: N }, (_, i) => [
      new Date(Date.UTC(2020, 0, 1) + i * 300_000).toISOString(),
      `r${i % 3}`,
      '2',
    ]);
    const t0 = performance.now();
    const data = cartesian(chart(['at', 'region', 'amount'], rows).data);
    const ms = performance.now() - t0;
    expect(data.x.kind === 'time' && data.x.values.length).toBeLessThanOrEqual(401);
    const total = data.panels[0].series.flatMap(s => s.values).reduce<number>((a, v) => a + (v ?? 0), 0);
    expect(total).toBe(N * 2);
    console.log(`time series, ${N} rows: ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(5000);
  });

  it('handles hundreds of thousands of distinct categories and points', () => {
    const rows: Row[] = Array.from({ length: N }, (_, i) => [`user ${i}`, `${i % 977}`]);
    const t0 = performance.now();
    const bars = cartesian(chart(['name', 'total'], rows).data);
    const t1 = performance.now();
    expect(bars.x.kind === 'category' && bars.x.labels.length).toBe(20);
    const points: Row[] = rows.map((_, i) => [`${i}`, `${i * 2}`]);
    expect(chart(['a', 'b'], points).data.type).toBe('scatter');
    console.log(`categories: ${Math.round(t1 - t0)} ms, scatter: ${Math.round(performance.now() - t1)} ms`);
  });
});

describe('axes', () => {
  it('covers the data with round ticks', () => {
    expect(niceTicks(0, 97)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(-3, 7)).toEqual([-4, -2, 0, 2, 4, 6, 8]);
    expect(niceTicks(0, 0)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(niceTicks(0.1, 0.3).every(t => String(t).length <= 5)).toBe(true);
  });

  it('starts weeks on Monday and puts ticks on real boundaries', () => {
    expect(new Date(floorTime(Date.UTC(2024, 4, 5), 'week')).getUTCDay()).toBe(1);
    expect(new Date(floorTime(Date.UTC(1960, 4, 5), 'week')).getUTCDay()).toBe(1);
    const { values, unit } = timeTicks(Date.UTC(2023, 0, 10), Date.UTC(2024, 11, 20), 8);
    expect(unit).toBe('month');
    expect(values.every(v => new Date(v).getUTCDate() === 1)).toBe(true);
  });
});
