import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkCheck,
  BookmarkPlus,
  Copy,
  Eraser,
  Lock,
  PencilLine,
  Play,
  Plus,
  Settings,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { api } from '../services/api';
import { generateSql, parseTableTags, NotSqlRequestError } from '../services/llm';
import { useDb } from '../store/DbContext';
import { useAiSettings } from '../store/AiSettingsContext';
import { useSavedQuestions } from '../store/SavedQuestionsContext';
import AiProviderForm from './AiProviderForm';
import SavedMatchCard from './saved/SavedMatchCard';
import SavedQuestionsPanel from './saved/SavedQuestionsPanel';
import SavedShortcuts from './saved/SavedShortcuts';
import QuestionIdeas from './QuestionIdeas';
import { suggestQuestions, tablesInSql } from '../utils/questionIdeas';
import HelpCard, { type HelpKind } from './HelpCard';
import ResultsView, { formatMs, type ResultData } from './results/ResultsView';
import { SQLSafetyAnalyzer } from '../utils/sqlSafetyAnalyzer';
import { NEAR_MATCH, type QuestionMatch } from '../utils/questionMatch';
import type { SavedQuestion, SavedQuestionSource } from '../types/api';
import '../index.css';

/**
 * Rows read before stopping, so `SELECT *` on a huge table can't exhaust memory.
 * The result says it was cut short and offers to load the rest.
 */
const MAX_ROWS = 100_000;

/** How the current AI draft was made. */
interface DraftInfo {
  /** Tables whose columns the AI was given; empty means all of them. */
  tables: string[];
  ms: number;
  provider: string;
}

/**
 * Where the SQL in the editor came from. An AI answer is a *draft*: it is
 * always editable, and Save turns it into a saved question that re-runs
 * without AI.
 */
type DraftOrigin = 'ai' | 'edited' | 'manual' | 'saved';

/** The main input: a question in plain English, or SQL typed by hand. */
type InputMode = 'ask' | 'sql';

/** Context carried through a guarded run so a saved question's usage is recorded. */
interface RunOpts {
  savedId?: string;
  /** The phrasing that led to this saved question, if it differs. */
  alias?: string;
  /** The question being answered, shown above the result. */
  title?: string;
}

const csvEscape = (v: string) =>
  /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

const cellText = (v: string | null) => (v === null ? 'NULL' : v);

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const isSubmitKey = (e: React.KeyboardEvent) => e.key === 'Enter' && (e.ctrlKey || e.metaKey);

interface Props {
  onOpenConnections: () => void;
}

const NLQInterface: React.FC<Props> = ({ onOpenConnections }) => {
  const {
    status,
    tables: availableTables,
    schema,
    readOnlyLock,
    setReadOnlyLock,
    setStatusMessage,
    setLoading,
  } = useDb();
  const dbConnected = status.connected;

  const saved = useSavedQuestions();

  const [inputMode, setInputMode] = useState<InputMode>('ask');
  const [naturalQuery, setNaturalQuery] = useState('');
  const [sqlDraft, setSqlDraft] = useState('');
  const [draftOrigin, setDraftOrigin] = useState<DraftOrigin | null>(null);
  /** The saved question being worked on (kept while its SQL is edited or drafted). */
  const [loadedSavedId, setLoadedSavedId] = useState<string | null>(null);
  const [saveName, setSaveName] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [matchOffer, setMatchOffer] = useState<{ text: string; matches: QuestionMatch[] } | null>(null);
  const [help, setHelp] = useState<{ kind: HelpKind; text: string; near: QuestionMatch[] } | null>(null);
  const [showSaved, setShowSaved] = useState(false);

  /** `sql` is what produced it, which may differ from the editor by now. */
  const [result, setResult] = useState<(ResultData & { sql: string }) | null>(null);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const answerRef = useRef<HTMLElement>(null);
  /** After a run the SQL folds to one line; this opens it again. */
  const [sqlOpen, setSqlOpen] = useState(false);

  const [showSuggestions, setShowSuggestions] = useState(false);
  const [filteredSuggestions, setFilteredSuggestions] = useState<string[]>([]);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [draftInfo, setDraftInfo] = useState<DraftInfo | null>(null);
  /** The question the SQL in the editor was drafted for. */
  const [draftQuestion, setDraftQuestion] = useState('');
  const [showSettings, setShowSettings] = useState(false);

  const { config, aiReady } = useAiSettings();

  const [isGenerating, setIsGenerating] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [pendingDestructive, setPendingDestructive] = useState<{
    warnings: string[];
    sql: string;
    opts?: RunOpts;
  } | null>(null);

  const loadedSaved = loadedSavedId ? saved.getById(loadedSavedId) : undefined;

  // The saved question being worked on was deleted (or the connection
  // changed): keep the text and SQL, but treat them as unsaved again.
  useEffect(() => {
    if (loadedSavedId && !loadedSaved) {
      setLoadedSavedId(null);
      setDraftOrigin(o => (o === 'saved' ? 'edited' : o));
    }
  }, [loadedSavedId, loadedSaved]);

  const toggleLock = () => {
    const next = !readOnlyLock;
    setReadOnlyLock(next);
    setStatusMessage(
      next
        ? 'Read-only mode enabled — write queries will be blocked'
        : 'Read-only mode disabled — full access'
    );
  };

  const clearCards = () => {
    setMatchOffer(null);
    setHelp(null);
  };

  /** Put SQL in the editor. */
  const loadDraft = (sql: string, origin: DraftOrigin, savedId: string | null = null) => {
    setSqlDraft(sql);
    setDraftOrigin(origin);
    setLoadedSavedId(savedId);
    setSaveName(null);
    if (origin !== 'ai') setDraftInfo(null);
    if (!sql.trim()) setDraftQuestion('');
  };

  const clearDraft = () => {
    setSqlDraft('');
    setDraftOrigin(inputMode === 'sql' ? 'manual' : null);
    setLoadedSavedId(null);
    setSaveName(null);
    setDraftInfo(null);
    setDraftQuestion('');
  };

  /** Flip the main input between "ask in English" and "write SQL". Both keep their text. */
  const switchMode = (mode: InputMode) => {
    clearCards();
    setSaveName(null);
    setShowSuggestions(false);
    if (mode === 'sql' && draftOrigin === null) setDraftOrigin('manual');
    if (mode === 'ask' && draftOrigin === 'manual' && !sqlDraft.trim()) setDraftOrigin(null);
    setInputMode(mode);
  };

  // ---------------------------------------------------------------------------
  // Ask: saved questions first, the AI only when nothing matches.
  // ---------------------------------------------------------------------------

  const generateWithAi = async (text: string, keepSavedId: string | null = null) => {
    const taggedTables = parseTableTags(text);

    setIsGenerating(true);
    setLoading(true);
    const t0 = performance.now();
    try {
      // Server-side schema filtering: when @tags are present, only the relevant
      // tables are rendered into the prompt. Cuts token usage on large DBs.
      const promptSchema = taggedTables.length > 0
        ? await api.getFilteredSchema(taggedTables)
        : schema;

      const sql = await generateSql({
        naturalQuery: text,
        schema: promptSchema,
        taggedTables,
        config,
      });
      const generationMs = performance.now() - t0;
      loadDraft(sql, 'ai', keepSavedId);
      saved.logAiDraft();

      setDraftQuestion(text);
      setDraftInfo({
        tables: taggedTables,
        ms: generationMs,
        provider:
          config.provider === 'lmstudio' ? 'LM Studio'
          : config.provider === 'claude' ? 'Claude Code'
          : 'OpenRouter',
      });
      setStatusMessage(`SQL draft ready in ${formatMs(generationMs)} — edit it, run it, or save it`);
    } catch (e) {
      if (e instanceof NotSqlRequestError) {
        setHelp({ kind: e.reason, text, near: saved.findMatches(text, NEAR_MATCH).slice(0, 3) });
        setStatusMessage(`Not a SQL request (${e.reason})`);
      } else {
        setStatusMessage(`Error: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      setIsGenerating(false);
      setLoading(false);
    }
  };

  const handleAsk = async (opts: { skipSaved?: boolean; text?: string } = {}) => {
    const text = (opts.text ?? naturalQuery).trim();
    if (!text) {
      setStatusMessage('Enter a question first');
      return;
    }
    clearCards();

    if (!opts.skipSaved) {
      const matches = saved.findMatches(text);
      if (matches.length > 0) {
        setMatchOffer({ text, matches: matches.slice(0, 3) });
        setStatusMessage('Found a saved question that answers this');
        return;
      }
    }

    if (!aiReady) {
      setHelp({ kind: 'no_ai', text, near: saved.findMatches(text, NEAR_MATCH).slice(0, 3) });
      setStatusMessage('No saved question matches and no AI provider is set up');
      return;
    }

    await generateWithAi(text);
  };

  const askIdea = (text: string) => {
    setInputMode('ask');
    setNaturalQuery(text);
    void handleAsk({ text });
  };

  /** Back to an empty question, with nothing left over from the last one. */
  const newQuestion = () => {
    clearCards();
    setResult(null);
    setNaturalQuery('');
    loadDraft('', 'manual');
    setDraftOrigin(null);
    setInputMode('ask');
    // The input may only exist after this render.
    requestAnimationFrame(() => questionRef.current?.focus());
  };

  // ---------------------------------------------------------------------------
  // Run: every path (AI draft, edited draft, your SQL, saved question) goes
  // through executeGuarded so the safety analyzer + read-only lock always run.
  // ---------------------------------------------------------------------------

  const runQuery = async (sql: string, title: string, loadAll = false): Promise<boolean> => {
    setIsExecuting(true);
    setLoading(true);
    // Only reads are capped: a write's RETURNING rows can't be fetched again.
    const maxRows = loadAll || !SQLSafetyAnalyzer.isReadOnly(sql) ? undefined : MAX_ROWS;
    const t0 = performance.now();
    try {
      const raw = await api.execute(sql.trim(), maxRows);
      const executionMs = performance.now() - t0;
      const rows = raw.rows ?? [];
      const rowCount = raw.row_count ?? rows.length;
      setResult({
        sql,
        title,
        success: raw.success,
        message: raw.message,
        rowCount,
        executionMs,
        truncated: raw.truncated ?? false,
        columns: raw.columns ?? [],
        rows,
      });
      setSqlOpen(false);
      setStatusMessage(
        raw.success
          ? `Query executed in ${formatMs(executionMs)} (${raw.truncated ? 'first ' : ''}${rowCount.toLocaleString('en-US')} ${rowCount === 1 ? 'row' : 'rows'})`
          : raw.message ?? 'Query failed'
      );
      return raw.success;
    } catch (e) {
      setResult({
        sql,
        title,
        success: false,
        message: String(e),
        rowCount: 0,
        executionMs: performance.now() - t0,
        truncated: false,
        columns: [],
        rows: [],
      });
      setStatusMessage(`Error: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      setIsExecuting(false);
      setLoading(false);
    }
  };

  const runAndRecord = async (sql: string, opts?: RunOpts) => {
    const ok = await runQuery(sql, opts?.title?.trim() ?? '');
    if (ok && opts?.savedId) await saved.recordRun(opts.savedId, opts.alias);
  };

  const executeGuarded = (sql: string, opts?: RunOpts) => {
    if (!dbConnected || !sql.trim()) {
      setStatusMessage('Connect to a database and write or generate SQL first');
      return;
    }
    const analysis = SQLSafetyAnalyzer.analyzeQuery(sql);
    if (readOnlyLock && !analysis.isReadOnly) {
      setPendingDestructive({ warnings: analysis.warnings, sql, opts });
      return;
    }
    void runAndRecord(sql, opts);
  };

  const handleExecute = () => {
    executeGuarded(sqlDraft, {
      savedId: draftOrigin === 'saved' && loadedSavedId ? loadedSavedId : undefined,
      // SQL changed by hand in the SQL tab no longer answers the question it came from.
      title: inputMode === 'sql' && draftOrigin !== 'saved' ? '' : loadedSaved?.question ?? draftQuestion,
    });
  };

  /** Run a saved question. One saved without SQL yet goes to the AI with its question. */
  const runSaved = (q: SavedQuestion, phrasing?: string) => {
    clearCards();
    setShowSaved(false);
    if (!phrasing) setNaturalQuery(q.question);

    if (!q.sql.trim()) {
      setNaturalQuery(q.question);
      setInputMode('ask');
      setLoadedSavedId(q.id);
      if (!aiReady) {
        setHelp({ kind: 'no_ai', text: q.question, near: [] });
        return;
      }
      void generateWithAi(q.question, q.id);
      return;
    }

    loadDraft(q.sql, 'saved', q.id);
    const alias = phrasing && !sameText(phrasing, q.question) ? phrasing : undefined;
    executeGuarded(q.sql, { savedId: q.id, alias, title: q.question });
  };

  /** Open a saved question (its question and its SQL) without running it. */
  const openSaved = (q: SavedQuestion) => {
    setShowSaved(false);
    clearCards();
    setNaturalQuery(q.question);
    if (q.sql.trim()) {
      loadDraft(q.sql, 'saved', q.id);
    } else {
      loadDraft('', inputMode === 'sql' ? 'manual' : 'saved', q.id);
      if (inputMode === 'ask') setDraftOrigin(null);
    }
    setStatusMessage(`Opened saved question “${q.question}”`);
  };

  const handleSqlChange = (value: string) => {
    setSqlDraft(value);
    if (draftOrigin === 'ai' || draftOrigin === 'saved') setDraftOrigin('edited');
    else if (draftOrigin === null) setDraftOrigin('manual');
  };

  // ---------------------------------------------------------------------------
  // Save: the question, plus its SQL when there is any.
  // ---------------------------------------------------------------------------

  const hasSql = sqlDraft.trim().length > 0;
  const hasQuestion = naturalQuery.trim().length > 0;
  /** Something to save that differs from what is already saved. */
  const isDirty = loadedSaved
    ? sqlDraft.trim() !== loadedSaved.sql.trim()
    : hasSql || hasQuestion;
  const canSave = saved.available && isDirty && (hasSql || hasQuestion);

  const sourceFor = (target?: SavedQuestion): SavedQuestionSource => {
    switch (draftOrigin) {
      case 'ai':
        return 'ai';
      case 'edited':
        return 'edited';
      case 'manual':
        return 'manual';
      default:
        return target?.source ?? 'ai';
    }
  };

  const startSave = () => {
    setSaveName(loadedSaved?.question ?? naturalQuery.trim());
  };

  const commitSave = async (mode: 'new' | 'update') => {
    const name = (saveName ?? '').trim();
    if (!name) {
      setStatusMessage('Give the question a name first');
      return;
    }
    setIsSaving(true);
    try {
      const target = mode === 'update' ? loadedSaved : undefined;
      const result = await saved.save({
        id: target?.id,
        question: name,
        sql: sqlDraft.trim(),
        source: sourceFor(target),
      });
      setLoadedSavedId(result.id);
      if (result.sql) setDraftOrigin('saved');
      setSaveName(null);
      setStatusMessage(
        !result.sql
          ? `Saved “${result.question}” — it gets its SQL the first time it's answered`
          : target
            ? `Updated saved question “${result.question}”`
            : `Saved “${result.question}” — it now runs without AI`
      );
    } catch (e) {
      setStatusMessage(`Save failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setIsSaving(false);
    }
  };

  // Suggestions for @table tags
  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    const position = e.target.selectionStart;
    setNaturalQuery(value);

    const beforeCursor = value.substring(0, position);
    const atIndex = beforeCursor.lastIndexOf('@');
    if (atIndex === -1) {
      setShowSuggestions(false);
      return;
    }
    const afterAt = beforeCursor.substring(atIndex + 1);
    if (afterAt.includes(' ')) {
      setShowSuggestions(false);
      return;
    }
    const filter = afterAt.toLowerCase();
    // "@user" should offer users before adminUsers: names starting with it first, shortest first.
    const rank = (t: string) => (t.toLowerCase().startsWith(filter) ? 0 : 1000) + t.length;
    const matches = availableTables.filter(t => t.toLowerCase().includes(filter));
    if (filter) matches.sort((a, b) => rank(a) - rank(b));
    if (matches.length > 0) {
      setFilteredSuggestions(matches);
      setActiveSuggestion(0);
      setShowSuggestions(true);
    } else {
      setShowSuggestions(false);
    }
  };

  const handleSuggestionSelect = (table: string) => {
    const atIndex = naturalQuery.lastIndexOf('@');
    if (atIndex === -1) return;
    const beforeAt = naturalQuery.substring(0, atIndex);
    const afterAt = naturalQuery.substring(atIndex).split(' ').slice(1).join(' ');
    setNaturalQuery(`${beforeAt}@${table} ${afterAt}`);
    setShowSuggestions(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!showSuggestions) {
      if (isSubmitKey(e) && canAsk) {
        e.preventDefault();
        void handleAsk();
      }
      return;
    }
    if (e.key === 'Escape') {
      setShowSuggestions(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSuggestion(i => (i + 1) % filteredSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSuggestion(i => (i - 1 + filteredSuggestions.length) % filteredSuggestions.length);
    } else if (e.key === 'Enter' && !e.shiftKey && filteredSuggestions.length > 0) {
      e.preventDefault();
      handleSuggestionSelect(filteredSuggestions[activeSuggestion]);
    }
  };

  // In a short window the answer can start below the fold; bring it into view.
  useEffect(() => {
    if (result) answerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [result]);

  const copySQL = () => {
    if (!sqlDraft) return;
    navigator.clipboard.writeText(sqlDraft);
    setStatusMessage('SQL copied to clipboard');
  };

  const exportResults = () => {
    if (!result || result.rows.length === 0) return;
    const csv = [
      result.columns.map(c => csvEscape(c.name)).join(','),
      ...result.rows.map(row => row.map(c => csvEscape(cellText(c))).join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'query_results.csv';
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage(
      result.truncated
        ? `Exported the first ${result.rowCount.toLocaleString('en-US')} rows — load all rows to export everything`
        : 'Results exported'
    );
  };

  const canAsk = dbConnected && hasQuestion && !isGenerating;
  const canExecute = dbConnected && hasSql && !isExecuting;

  const draftLabel = (() => {
    switch (draftOrigin) {
      case 'ai':
        return 'Drafted by AI';
      case 'edited':
        return 'Edited SQL';
      case 'saved':
        return 'Saved SQL';
      default:
        return 'Your SQL';
    }
  })();

  const draftDetail = draftInfo && draftOrigin === 'ai'
    ? `${draftInfo.provider}, ${formatMs(draftInfo.ms)}, looked at ${
        draftInfo.tables.length > 0 ? draftInfo.tables.join(', ') : 'all tables'
      }`
    : loadedSaved?.question === naturalQuery.trim() ? undefined : loadedSaved?.question;

  // ---------------------------------------------------------------------------
  // Render pieces
  // ---------------------------------------------------------------------------

  const saveButton = canSave && saveName === null && (
    <button
      className="btn btn-ghost"
      onClick={startSave}
      title={hasSql ? 'Keep this question and its SQL — next time it runs without AI' : 'Keep this question for later'}
    >
      <BookmarkPlus className="w-4 h-4" />
      {loadedSaved ? 'Save changes' : 'Save'}
    </button>
  );

  const saveForm = saveName !== null && (
    <div className="p-3 border-t border-border">
      <label className="text-xs text-muted-foreground block mb-1" htmlFor="save-name">
        Name it the way you'd ask it
      </label>
      <input
        id="save-name"
        className="w-full bg-card border border-input rounded-md px-3 py-1.5 text-sm text-foreground focus:outline-none focus:border-primary"
        value={saveName}
        onChange={e => setSaveName(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') commitSave(loadedSaved ? 'update' : 'new');
          if (e.key === 'Escape') setSaveName(null);
        }}
        placeholder="e.g., Weekly German orders"
        autoFocus
      />
      <div className="flex gap-2 mt-2 flex-wrap">
        {loadedSaved ? (
          <>
            <button className="btn btn-primary btn-sm" onClick={() => commitSave('update')} disabled={isSaving}>
              Update saved
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => commitSave('new')} disabled={isSaving}>
              Save as new
            </button>
          </>
        ) : (
          <button className="btn btn-primary btn-sm" onClick={() => commitSave('new')} disabled={isSaving}>
            Save
          </button>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => setSaveName(null)}>
          Cancel
        </button>
      </div>
    </div>
  );

  const box = 'bg-card border border-input rounded-xl shadow-sm focus-within:border-primary transition-colors';
  /** Grows with its text instead of holding empty lines. */
  const textarea =
    'block w-full bg-transparent px-4 py-3 text-foreground placeholder:text-muted-foreground resize-none field-sizing-content focus:outline-none';

  const showDraftBelow = inputMode === 'ask' && draftOrigin !== null;
  const busy = isExecuting || isGenerating;

  const modeTab = (mode: InputMode, label: string) => (
    <button
      className={`px-3 py-1 text-sm rounded-md cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
        inputMode === mode ? 'bg-card text-foreground font-medium shadow-sm' : 'text-muted-foreground enabled:hover:text-foreground'
      }`}
      aria-pressed={inputMode === mode}
      onClick={() => inputMode !== mode && switchMode(mode)}
      disabled={!dbConnected}
    >
      {label}
    </button>
  );

  /** What applies to any question, along the bottom of whichever box is the main input. */
  const inputTools = (
    <>
      <div className="flex p-0.5 rounded-lg bg-secondary mr-1" role="group" aria-label="How to ask">
        {modeTab('ask', 'Ask')}
        {modeTab('sql', 'SQL')}
      </div>
      <button
        className={`btn btn-ghost ${readOnlyLock ? '' : 'text-destructive'}`}
        onClick={toggleLock}
        aria-pressed={readOnlyLock}
        title={
          readOnlyLock
            ? 'Nothing can change your data. Click to allow changes.'
            : 'Queries can change your data. Click to block changes.'
        }
      >
        {readOnlyLock ? <Lock className="w-4 h-4 text-success" /> : <PencilLine className="w-4 h-4" />}
        {readOnlyLock ? 'Read-only' : 'Changes allowed'}
      </button>
      <button className="btn btn-ghost" onClick={() => setShowSaved(true)} disabled={!dbConnected}>
        <BookmarkCheck className="w-4 h-4" />
        Saved
      </button>
      <button
        className="btn btn-ghost btn-icon"
        onClick={() => setShowSettings(true)}
        title="AI provider settings"
        aria-label="AI provider settings"
      >
        <Settings className="w-4 h-4" />
      </button>
    </>
  );

  const newQuestionButton = result && (
    <button className="btn btn-ghost" onClick={newQuestion} disabled={busy} title="New question" aria-label="New question">
      <Plus className="w-4 h-4" />
      <span className="max-lg:hidden">New question</span>
    </button>
  );

  const copyButton = (
    <button className="btn btn-ghost btn-icon" onClick={copySQL} disabled={!hasSql} title="Copy SQL" aria-label="Copy SQL">
      <Copy className="w-4 h-4" />
    </button>
  );

  const questionBox = (
    <div className={box}>
      <div className="relative">
        <textarea
          ref={questionRef}
          className={`${textarea} max-h-[30vh] ${result ? 'text-base' : 'text-lg min-h-24'}`}
          placeholder="Ask in your own words. Type @ to name a table."
          aria-label="Your question"
          value={naturalQuery}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          disabled={!dbConnected}
          rows={1}
          autoFocus
        />
        {showSuggestions && filteredSuggestions.length > 0 && (
          <div className="absolute top-full left-2 w-80 max-w-[calc(100%-1rem)] mt-1 bg-popover border border-border rounded-lg max-h-64 overflow-y-auto z-20 shadow-xl">
            {filteredSuggestions.map((table, idx) => (
              <div
                key={table}
                ref={idx === activeSuggestion ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                className={`px-3 py-1.5 cursor-pointer flex items-center gap-2 ${idx === activeSuggestion ? 'bg-accent' : ''}`}
                onMouseEnter={() => setActiveSuggestion(idx)}
                onClick={() => handleSuggestionSelect(table)}
              >
                <span className="text-sm text-foreground truncate">{table}</span>
                {idx === activeSuggestion && (
                  <span className="ml-auto text-xs text-muted-foreground shrink-0">Press Enter</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="flex items-center gap-1 px-2 pb-2 flex-wrap">
        {inputTools}
        <span className="flex-1" />
        {newQuestionButton}
        {/* Before any SQL exists, Save sits here; afterwards it moves next to Run. */}
        {!showDraftBelow && saveButton}
        <button
          className="btn btn-primary ml-1 px-5"
          onClick={() => void handleAsk()}
          disabled={!canAsk}
          title="Checks your saved questions first, then asks the AI (Ctrl+Enter)"
        >
          {isGenerating ? 'Drafting SQL...' : 'Ask'}
        </button>
      </div>
      {!showDraftBelow && saveForm}
    </div>
  );

  /** Always editable. The main input in SQL mode, the draft below the question in ask mode. */
  const sqlEditor = (
    <div className={box}>
      <textarea
        className={`${textarea} font-mono text-[13px] leading-relaxed ${inputMode === 'sql' ? 'min-h-24' : ''} ${result ? 'max-h-[26vh]' : 'max-h-[45vh]'}`}
        value={sqlDraft}
        onChange={e => handleSqlChange(e.target.value)}
        onKeyDown={e => {
          if (isSubmitKey(e) && canExecute) {
            e.preventDefault();
            handleExecute();
          }
        }}
        placeholder="SELECT ..."
        aria-label="SQL"
        rows={1}
        spellCheck={false}
        disabled={!dbConnected}
        autoFocus={inputMode === 'sql'}
      />
      <div className="flex items-center gap-1 px-2 pb-2 flex-wrap">
        {inputMode === 'sql' && inputTools}
        <span className="flex-1" />
        {inputMode === 'sql' && newQuestionButton}
        {copyButton}
        <button
          className="btn btn-ghost btn-icon"
          onClick={clearDraft}
          disabled={!hasSql && inputMode === 'sql'}
          title="Clear SQL"
          aria-label="Clear SQL"
        >
          <Eraser className="w-4 h-4" />
        </button>
        {saveButton}
        <button className="btn btn-success ml-1 px-5" onClick={handleExecute} disabled={!canExecute} title="Ctrl+Enter">
          <Play className="w-4 h-4" />
          {isExecuting ? 'Running...' : 'Run'}
        </button>
      </div>
      {saveForm}
      {!saved.available && dbConnected && (hasSql || hasQuestion) && (
        <div className="px-4 pb-3 text-xs text-muted-foreground">
          Connect through a saved connection to keep questions for later.
        </div>
      )}
    </div>
  );

  const draftTitle = (
    <>
      {draftOrigin === 'saved' ? (
        <BookmarkCheck className="w-4 h-4 text-primary shrink-0" />
      ) : draftOrigin === 'ai' ? (
        <Sparkles className="w-4 h-4 text-primary shrink-0" />
      ) : (
        <PencilLine className="w-4 h-4 text-muted-foreground shrink-0" />
      )}
      <span className="text-sm font-semibold text-foreground whitespace-nowrap">{draftLabel}</span>
    </>
  );

  /** The answer on screen came from exactly this SQL, so the answer gets the room. */
  const sqlFolded =
    inputMode === 'ask' && !sqlOpen && saveName === null && !!result?.success && result.sql.trim() === sqlDraft.trim();

  const sqlSection = sqlFolded ? (
    <section className="flex items-center gap-2 pl-4 min-w-0">
      {draftTitle}
      <button
        className="flex-1 min-w-0 truncate text-left font-mono text-xs text-muted-foreground hover:text-foreground cursor-pointer"
        onClick={() => setSqlOpen(true)}
        title="Show and edit the SQL"
      >
        {sqlDraft.replace(/\s+/g, ' ').trim()}
      </button>
      <button className="btn btn-ghost btn-sm" onClick={() => setSqlOpen(true)}>
        <PencilLine className="w-4 h-4" />
        Edit SQL
      </button>
      {saveButton}
      {copyButton}
    </section>
  ) : (
    <section>
      <div className="flex items-center gap-2 mb-2 pl-1 min-w-0">
        {draftTitle}
        {draftDetail && (
          <span className="text-xs text-muted-foreground truncate" title={draftDetail}>
            {draftDetail}
          </span>
        )}
      </div>
      {sqlEditor}
    </section>
  );

  const answeredTables = useMemo(() => (result ? tablesInSql(result.sql) : []), [result]);
  const ideas = useMemo(() => {
    const groups = suggestQuestions(schema, 6, answeredTables);
    // The one just answered is not a next question.
    return groups.map(g => ({ ...g, ideas: g.ideas.filter(i => i.text !== result?.title) }));
  }, [schema, answeredTables, result?.title]);
  const ideasSection = dbConnected && (
    <QuestionIdeas
      title={result ? 'Ask next' : 'Questions your data can answer'}
      groups={ideas}
      busy={busy}
      onAsk={askIdea}
    />
  );

  /** Width of everything before there is an answer: wide enough for three columns, short enough to read. */
  const column = 'w-full max-w-[1180px] mx-auto px-6 lg:px-10';

  return (
    <div className="h-full flex flex-col overflow-y-auto bg-card">
      <div className={result ? 'shrink-0 px-6 pt-4 pb-3 border-b border-border' : `shrink-0 pt-[10vh] pb-10 ${column}`}>
        {!result && (
          <h1 className="m-0 mb-5 text-3xl font-semibold tracking-tight text-foreground">
            {dbConnected ? 'What do you want to know?' : 'Connect a database to start'}
          </h1>
        )}
        {dbConnected ? (
          <div className="flex flex-col gap-3">
            {inputMode === 'ask' ? questionBox : sqlSection}

            {!aiReady && inputMode === 'ask' && (
              <div className="flex items-center gap-3 px-4 py-2.5 rounded-lg border border-warning/40 bg-warning/10 text-sm">
                <Sparkles className="w-4 h-4 shrink-0 text-warning" />
                <span className="flex-1 text-foreground">
                  New questions need an AI provider. Saved questions and your own SQL work without one.
                </span>
                <button className="btn btn-secondary btn-sm" onClick={() => setShowSettings(true)}>
                  Set up AI
                </button>
              </div>
            )}

            {inputMode === 'ask' && matchOffer && (
              <SavedMatchCard
                matches={matchOffer.matches}
                aiReady={aiReady}
                busy={busy}
                onRun={q => runSaved(q, matchOffer.text)}
                onAskAi={() => void handleAsk({ skipSaved: true })}
                onDismiss={() => setMatchOffer(null)}
              />
            )}

            {inputMode === 'ask' && help && (
              <HelpCard
                kind={help.kind}
                near={help.near}
                onRunSaved={q => runSaved(q, help.text)}
                onWriteSql={() => switchMode('sql')}
                onConfigureAi={() => setShowSettings(true)}
                onDismiss={() => setHelp(null)}
              />
            )}

            {showDraftBelow && sqlSection}
          </div>
        ) : (
          <>
            <p className="mt-0 mb-5 text-base text-muted-foreground max-w-[60ch]">
              IntelQuery reads its tables and columns, then answers questions about it in plain English. It works with
              PostgreSQL, MySQL and SQLite.
            </p>
            <button className="btn btn-primary" onClick={onOpenConnections}>
              Choose a connection
            </button>
          </>
        )}
      </div>

      {result ? (
        <section
          ref={answerRef}
          aria-label="Answer"
          aria-busy={isExecuting}
          // The floor keeps a chart usable in a short window; the page scrolls instead.
          className={`flex-1 min-h-[440px] transition-opacity ${isExecuting ? 'opacity-60' : ''}`}
        >
          <ResultsView
            result={result}
            busy={isExecuting}
            onLoadAll={() => void runQuery(result.sql, result.title, true)}
            onExport={exportResults}
            next={ideasSection}
          />
        </section>
      ) : (
        dbConnected && (
          <div className={`${column} pb-10 flex flex-col gap-9`}>
            <SavedShortcuts busy={busy} onRun={q => runSaved(q)} onViewAll={() => setShowSaved(true)} />
            {ideasSection}
          </div>
        )
      )}

      {showSaved && (
        <SavedQuestionsPanel
          onClose={() => setShowSaved(false)}
          onRun={q => runSaved(q)}
          onOpen={openSaved}
        />
      )}

      {/* Settings Modal */}
      {showSettings && (
        <div className="modal-overlay" onClick={() => setShowSettings(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>AI Provider Settings</h3>
              <button className="modal-close" onClick={() => setShowSettings(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <AiProviderForm
                saveLabel="Save"
                onSaved={() => setShowSettings(false)}
                onCancel={() => setShowSettings(false)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Destructive query confirmation */}
      {pendingDestructive && (
        <div className="modal-overlay" onClick={() => setPendingDestructive(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-destructive" />
                Read-only mode blocked this query
              </h3>
              <button className="modal-close" onClick={() => setPendingDestructive(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <p className="text-sm text-muted-foreground">
                This SQL appears to modify data or schema. You can disable
                read-only mode to run it.
              </p>
              <ul className="mt-3 text-sm text-muted-foreground list-disc pl-5 space-y-1">
                {pendingDestructive.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setPendingDestructive(null)}>
                Cancel
              </button>
              <button
                className="btn btn-danger"
                onClick={() => {
                  setReadOnlyLock(false);
                  const { sql, opts } = pendingDestructive;
                  setPendingDestructive(null);
                  void runAndRecord(sql, opts);
                }}
              >
                Disable lock & run
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default NLQInterface;
