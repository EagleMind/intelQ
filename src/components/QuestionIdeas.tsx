import React from 'react';
import type { IdeaGroup } from '../utils/questionIdeas';

interface Props {
  title: string;
  groups: IdeaGroup[];
  busy: boolean;
  onAsk: (question: string) => void;
}

/** Questions this database can answer, one click from being asked. */
const QuestionIdeas: React.FC<Props> = ({ title, groups, busy, onAsk }) => {
  if (groups.length === 0) return null;
  return (
    <section>
      <h2 className="m-0 mb-4 text-sm font-semibold text-muted-foreground">{title}</h2>
      <div className="grid gap-x-10 gap-y-7 md:grid-cols-2 xl:grid-cols-3">
        {groups.map(g => (
          <div key={g.table} className="min-w-0">
            <h3 className="m-0 mb-1 text-base font-semibold text-foreground">{g.label}</h3>
            <ul className="list-none m-0 p-0">
              {g.ideas.map(i => (
                <li key={i.text}>
                  <button
                    className="w-[calc(100%+1.25rem)] -mx-2.5 px-2.5 py-2 rounded-md text-left text-sm text-foreground cursor-pointer hover:bg-accent focus-visible:bg-accent disabled:opacity-50 disabled:cursor-default"
                    onClick={() => onAsk(i.text)}
                    disabled={busy}
                    title="Ask this: the AI drafts the SQL and you check it before it runs"
                  >
                    {i.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
};

export default React.memo(QuestionIdeas);
