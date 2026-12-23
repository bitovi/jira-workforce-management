import { exportJson, exportMarkdown } from './results';
import type { Result, Setup } from './types';

const MANAGER = '557058:11111111-2222-3333-4444-555555555555';
const CANDIDATE = '5b10ac8d82e05b22cc7d4ef5';
const STRANGER = '712020:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const APP = '630bd1c1e2b3a4f5d6c7b8a9';

const setup: Setup = { accounts: { Manager: MANAGER, Candidate: CANDIDATE } };

const result: Result = {
  testId: '8',
  part: 'outsider',
  runId: 'r1',
  ranBy: 'Outsider',
  calledAs: 'user',
  outcome: 'WORKS',
  passed: true,
  startedAt: '2026-12-22T00:00:00.000Z',
  durationMs: 1200,
  steps: [{ name: 'read', outcome: 'WORKS', detail: 'members: Manager, Candidate' }],
  notes: 'ok',
  calls: [
    {
      operation: 'atlassianTeamMembers',
      calledAs: 'user',
      httpStatus: 200,
      durationMs: 10,
      response: {
        data: {
          atlassianTeamMembers: {
            edges: [
              { node: { accountId: MANAGER, name: 'Real Person' } },
              { node: { accountId: `ari:cloud:identity::user/${CANDIDATE}`, name: 'Another Person', emailAddress: 'someone@example.com' } },
              { node: { accountId: STRANGER, name: 'Stranger' } },
            ],
          },
        },
        extra: `contact admin@company.test or ${APP}`,
      },
    },
  ],
};

describe('export', () => {
  for (const [format, run] of [
    ['JSON', () => exportJson([result], setup, APP)],
    ['Markdown', () => exportMarkdown([result], setup, APP)],
  ] as const) {
    it(`${format} contains no account IDs, emails or people's names`, () => {
      const text = run();
      for (const secret of [MANAGER, CANDIDATE, STRANGER, APP, 'someone@example.com', 'admin@company.test', 'Real Person', 'Another Person']) {
        expect(text).not.toContain(secret);
      }
      expect(text).toContain('Manager');
      expect(text).toContain('Candidate');
      expect(text).toContain('Unknown account 1');
      expect(text).toContain('App');
    });
  }

  it('Markdown has a summary row per result', () => {
    expect(exportMarkdown([result], setup)).toContain('| 8 | outsider | Outsider | user | WORKS | yes |');
  });
});
