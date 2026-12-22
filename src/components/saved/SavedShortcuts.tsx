import React from 'react';
import { useSavedQuestions } from '../../store/SavedQuestionsContext';
import type { SavedQuestion } from '../../types/api';
import { usageLine } from './format';

const SHOWN = 6;

interface Props {
  busy: boolean;
  onRun: (q: SavedQuestion) => void;
  onViewAll: () => void;
}

/** The first few saved questions, one click from their answer. Nothing when there are none. */
const SavedShortcuts: React.FC<Props> = ({ busy, onRun, onViewAll }) => {
  const { questions } = useSavedQuestions();
  if (questions.length === 0) return null;
  return (
    <section>
      <div className="flex items-baseline gap-3 mb-2">
        <h2 className="m-0 text-sm font-semibold text-muted-foreground">Saved questions</h2>
        <button className="text-xs text-primary hover:underline cursor-pointer" onClick={onViewAll}>
          View all {questions.length}
        </button>
      </div>
      <ul className="list-none m-0 p-0 grid gap-x-10 md:grid-cols-2 xl:grid-cols-3">
        {questions.slice(0, SHOWN).map(q => (
          <li key={q.id} className="min-w-0">
            <button
              className="w-[calc(100%+1.25rem)] -mx-2.5 px-2.5 py-2 rounded-md text-left cursor-pointer hover:bg-accent focus-visible:bg-accent disabled:opacity-50"
              onClick={() => onRun(q)}
              disabled={busy}
              title={q.sql.trim() ? 'Run it again, without AI' : 'Ask the AI to draft its SQL'}
            >
              <span className="block truncate text-sm text-foreground">{q.question}</span>
              <span className="block truncate text-xs text-muted-foreground">{usageLine(q)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default SavedShortcuts;
