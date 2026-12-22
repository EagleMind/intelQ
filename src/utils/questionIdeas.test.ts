import { describe, expect, it } from 'vitest';
import { suggestQuestions, tablesInSql } from './questionIdeas';

const table = (name: string, ...columns: string[]) =>
  [`Table: ${name}`, ...columns.map(c => `  - ${c} (nullable: true)`)].join('\n');

const schema = [
  table('SequelizeMeta', 'name varchar(255)'),
  table('courses', 'id int', 'title varchar(255)', "course_type enum('online','on site')", 'start_date datetime', 'created_at datetime'),
  table('course_photos', 'id int', 'course_id int', 'link text'),
  table('course_members', 'id int', 'course_id int', 'user_id int', 'status varchar(20)', 'created_at datetime'),
  table('reviews', 'id int', 'course_id int', 'author_user_id int', 'score int', 'created_at datetime'),
  table('refresh_tokens', 'id int', 'user_id int', 'created_at datetime'),
  table('users', 'id int', 'full_name varchar(255)', 'gender varchar(10)', 'createdAt datetime'),
].join('\n\n');

const texts = (groups: ReturnType<typeof suggestQuestions>) => groups.flatMap(g => g.ideas.map(i => i.text));

describe('suggestQuestions', () => {
  it('leads with the tables others point at and leaves plumbing out', () => {
    const groups = suggestQuestions(schema, 10);
    expect(groups.slice(0, 2).map(g => g.table)).toEqual(['courses', 'users']);
    expect(groups.map(g => g.table)).not.toContain('refresh_tokens');
    expect(groups.map(g => g.table)).not.toContain('SequelizeMeta');
  });

  it('asks about dates, related tables and categories', () => {
    expect(texts(suggestQuestions(schema, 1))).toEqual([
      '@courses per month by start date',
      '@courses with the most @course_members',
      '@courses by course type',
    ]);
    expect(texts(suggestQuestions(schema, 1, ['users']))).toEqual([
      'New @users per month',
      '@users in the most @courses (see @course_members)',
      '@users by gender',
    ]);
  });

  it('shows plain words and keeps the tags for the AI', () => {
    const [, idea] = suggestQuestions(schema, 1)[0].ideas;
    expect(idea.label).toBe('Courses with the most course members');
    expect(suggestQuestions(schema, 1, ['users'])[0].ideas[1].label).toBe('Users in the most courses');
  });

  it('covers different subjects before details of one', () => {
    expect(suggestQuestions(schema, 3).map(g => g.table)).toEqual(['courses', 'users', 'reviews']);
  });

  it('never counts a table that holds one row per parent', () => {
    const profiles = [table('users', 'id int'), table('user_profiles', 'user_id int', 'bio text')].join('\n\n');
    expect(texts(suggestQuestions(profiles, 1))).toEqual(['How many @users are there?']);
  });

  it('has something to ask about a bare table, and nothing for an empty database', () => {
    expect(texts(suggestQuestions(table('notes', 'id int'), 3))).toEqual(['How many @notes are there?']);
    expect(suggestQuestions('', 3)).toEqual([]);
  });
});

describe('tablesInSql', () => {
  it('reads quoted and qualified names once each', () => {
    expect(tablesInSql('SELECT 1 FROM `users` u JOIN public.courses e ON 1=1 left join "users" x')).toEqual(['users', 'courses']);
  });
});
