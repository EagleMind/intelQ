import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateSql, type LlmConfig } from './llm';

const config: LlmConfig = {
  provider: 'openrouter',
  lmStudioEndpoint: '',
  openRouterEndpoint: 'http://test.invalid',
  openRouterApiKey: 'test',
  openRouterModel: 'test',
  claudeCliPath: '',
  claudeModel: '',
};

/** Answers each request with the next reply and records what was sent. */
function replies(...answers: string[]) {
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    sent.push(init.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: answers[sent.length - 1] } }] }));
  });
  return sent;
}

const ask = (taggedTables: string[]) =>
  generateSql({ naturalQuery: 'how many @users are active?', schema: 'Table: users', taggedTables, config });

afterEach(() => vi.unstubAllGlobals());

describe('generateSql', () => {
  it('asks once more when a tagged question is called ambiguous', async () => {
    const sent = replies('REFUSE: ambiguous', 'SELECT COUNT(*) FROM users');
    await expect(ask(['users'])).resolves.toBe('SELECT COUNT(*) FROM users');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('Choose the most likely meaning');
  });

  it('gives up after the second refusal', async () => {
    const sent = replies('REFUSE: ambiguous', 'REFUSE: ambiguous');
    await expect(ask(['users'])).rejects.toMatchObject({ reason: 'ambiguous' });
    expect(sent).toHaveLength(2);
  });

  it('does not retry other refusals, or questions without a table', async () => {
    const other = replies('REFUSE: off_topic');
    await expect(ask(['users'])).rejects.toMatchObject({ reason: 'off_topic' });
    expect(other).toHaveLength(1);
    const untagged = replies('REFUSE: ambiguous');
    await expect(ask([])).rejects.toMatchObject({ reason: 'ambiguous' });
    expect(untagged).toHaveLength(1);
  });
});
