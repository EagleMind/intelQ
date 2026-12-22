/**
 * Starter questions worked out from table and column names alone: no AI call and
 * no query. Each one is phrased so its answer is a chart or a short list.
 */

export interface QuestionIdea {
  /** What is asked, with `@table` tags so only those tables go to the AI. */
  text: string;
  /** The same in plain words, for display. */
  label: string;
}

export interface IdeaGroup {
  table: string;
  label: string;
  ideas: QuestionIdea[];
}

interface Column {
  name: string;
  type: string;
}

const PER_TABLE = 3;

/** Plumbing: real tables, but not what somebody opens this app to ask about. */
const TECHNICAL_RE =
  /token|session|password|secret|credential|webhook|oauth|migration|sequelizemeta|alembic|flyway|sqlite_|cache|queue|(^|_)jobs?$|logs?$|settings?$|templates?$|read_?status|audit/i;

const CREATED_RE = /^(created|registered|joined|ordered|signed_?up|sent|placed)_?(at|on|date|time)?$/i;
const EVENT_DATE_RE = /^(date|day|(start|begin|event|order|due|scheduled)s?_?(at|on|date|time))$/i;
const CATEGORY_RE =
  /(^|_)(status|type|kind|role|tier|gender|country|city|region|source|platform|provider|category|plan|membership|language|method|level|stage|channel|interest|department|currency)$/i;
const AVERAGE_RE = /(^|_)(score|rating|quality|age|duration)$/i;
const TOTAL_RE = /(^|_)(amount|total|revenue|cost|quantity)$/i;
const NUMBER_TYPE_RE = /int|dec|num|float|double|real|money/i;
const TIME_TYPE_RE = /date|time/i;
/** Tables that record who takes part in what, so both sides can be asked about. */
const MEMBERSHIP_RE = /(participant|attendee|member|guest|registration|enrollment|signup|booking)s?$/i;

/** "courseMembers" and "course_members" both become "course members". */
const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_+/g, ' ')
    .trim()
    .toLowerCase();

const snake = (name: string) => words(name).replace(/ /g, '_');

const singular = (name: string) =>
  name.replace(/ies$/, 'y').replace(/(ss|sh|ch|x)es$/, '$1').replace(/([^s])s$/, '$1');

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Reads DbContext's schema text: "Table: name", then "  - column type (nullable: …)". */
export function parseSchema(schema: string): Map<string, Column[]> {
  const tables = new Map<string, Column[]>();
  let current: Column[] | null = null;
  for (const line of schema.split('\n')) {
    if (line.startsWith('Table: ')) {
      current = [];
      tables.set(line.slice(7).trim(), current);
      continue;
    }
    const column = current && /^ {2}- (\S+) (.*?)(?: \(nullable: .*)?$/.exec(line);
    if (column) current!.push({ name: column[1], type: column[2] });
  }
  return tables;
}

/** Tables a query reads, by the names after FROM and JOIN. */
export function tablesInSql(sql: string): string[] {
  const found = [...sql.matchAll(/\b(?:from|join)\s+(?:[`"[]?\w+[`"\]]?\.)?[`"[]?(\w+)/gi)].map(m => m[1]);
  return [...new Set(found)];
}

const idea = (text: string): QuestionIdea => ({
  text,
  // What is in parentheses only helps the AI find the link.
  label: capitalize(text.replace(/ \(.*\)$/, '').replace(/@(\w+)/g, (_, table: string) => words(table))),
});

function ideasFor(table: string, columns: Column[], ranking: string | undefined): QuestionIdea[] {
  const tag = `@${table}`;
  const find = (re: RegExp, type?: RegExp) => columns.find(c => re.test(snake(c.name)) && (!type || type.test(c.type)));

  const out: string[] = [];
  const created = find(CREATED_RE, TIME_TYPE_RE);
  const dated = find(EVENT_DATE_RE, TIME_TYPE_RE);
  if (dated) out.push(`${tag} per month by ${words(dated.name)}`);
  else if (created) out.push(`New ${tag} per month`);
  if (ranking) out.push(`${tag} ${ranking}`);
  const category = columns.find(
    c => /^enum/i.test(c.type) || (CATEGORY_RE.test(snake(c.name)) && !/json|blob/i.test(c.type))
  );
  if (category) out.push(`${tag} by ${words(category.name)}`);
  const total = find(TOTAL_RE, NUMBER_TYPE_RE);
  const average = find(AVERAGE_RE, NUMBER_TYPE_RE);
  if (total && (created || dated)) out.push(`Total ${words(total.name)} of ${tag} per month`);
  else if (average) out.push(`Average ${words(average.name)} of ${tag}`);
  if (out.length < PER_TABLE) out.push(`How many ${tag} are there?`);
  return out.slice(0, PER_TABLE).map(idea);
}

/**
 * The tables most of the database points at come first: they are what it is
 * about. `focus` puts those tables ahead of the rest, for follow-up questions.
 */
export function suggestQuestions(schema: string, limit: number, focus: string[] = []): IdeaGroup[] {
  const tables = parseSchema(schema);
  const usable = [...tables.keys()].filter(t => !TECHNICAL_RE.test(t) && /^\w+$/.test(t));
  const bySingular = new Map(usable.map(t => [singular(snake(t)), t]));

  /** Table -> the tables holding a column that points at it. */
  const children = new Map<string, string[]>();
  for (const child of usable) {
    const parents = new Set<string>();
    for (const c of tables.get(child)!) {
      const base = /^(.+)_id$/.exec(snake(c.name))?.[1];
      if (!base) continue;
      // "owner_user_id" points at users as much as "user_id" does.
      const parent = bySingular.get(base) ?? bySingular.get(base.slice(base.lastIndexOf('_') + 1));
      if (parent && parent !== child) parents.add(parent);
    }
    for (const p of parents) children.set(p, [...(children.get(p) ?? []), child]);
  }

  const refs = (t: string) => children.get(t)?.length ?? 0;

  /** "with the most …": which rows of this table have most of something else. */
  const rankingFor = (table: string): string | undefined => {
    const prefix = `${singular(snake(table))}_`;
    const own = (children.get(table) ?? []).filter(t => {
      const names = tables.get(t)!.map(c => snake(c.name));
      // Without an id of its own it is one row per parent (a profile), so there is nothing to count.
      return names.includes(`${prefix}id`) && names.includes('id');
    });
    const named = own.filter(t => snake(t).startsWith(prefix));
    const richest = (list: string[]) =>
      [...list].sort((a, b) => tables.get(b)!.length - tables.get(a)!.length)[0] as string | undefined;

    const members = named.find(t => MEMBERSHIP_RE.test(t));
    if (members) return `with the most @${members}`;
    // Seen from the other side: users belong to courses through course_members.
    const joined = own
      .filter(t => MEMBERSHIP_RE.test(t))
      .flatMap(link => usable.filter(p => p !== table && children.get(p)?.includes(link)).map(p => ({ link, p })))
      .sort((a, b) => refs(b.p) - refs(a.p))[0];
    if (joined) return `in the most @${joined.p} (see @${joined.link})`;
    const child = richest(named) ?? richest(own);
    return child && `with the most @${child}`;
  };

  const groups = usable.map(table => {
    const ideas = ideasFor(table, tables.get(table)!, rankingFor(table));
    return { table, label: capitalize(words(table)), ideas, score: refs(table) * 2 + ideas.length };
  });
  groups.sort((a, b) => b.score - a.score);

  const focused = new Set(focus.map(t => t.toLowerCase()));
  const isFocus = (t: string) => focused.has(t.toLowerCase());
  const picked = groups.filter(g => isFocus(g.table)).slice(0, limit);
  // One group per subject first ("courses" before "course_photos"), then the rest.
  for (const allowDetails of [false, true]) {
    for (const g of groups) {
      if (picked.length >= limit) break;
      const isDetail = picked.some(p => snake(g.table).startsWith(`${singular(snake(p.table))}_`));
      if (!picked.includes(g) && (allowDetails || !isDetail)) picked.push(g);
    }
  }
  return picked.map(({ table, label, ideas }) => ({ table, label, ideas }));
}
