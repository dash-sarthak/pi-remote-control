import { describe, expect, it } from 'vitest';
import { isResultFor } from '../src/index.js';

const session = { id: 's1', cwd: '/w/app', title: 'Fix login', modified: 1, live: true };

describe('Given the result of a successful response', () => {
  it.each([
    ['list_projects', { projects: [{ cwd: '/w/app', name: 'app' }] }],
    ['list_projects', { projects: [] }],
    ['list_sessions', { sessions: [session] }],
    ['create_session', { session }],
    ['resume_session', { session }],
    ['close_session', {}],
    ['get_history', { messages: [], from: 0, count: 0, fingerprint: '' }],
    [
      'get_history',
      { messages: [{ role: 'user', content: 'hi' }], from: 3, count: 4, fingerprint: 'ab' },
    ],
    ['pi_command', { data: null }],
    ['pi_command', { data: { messages: [] } }],
  ] as const)('when a %s result has the documented shape, then it is accepted', (type, result) => {
    expect(isResultFor(type, result)).toBe(true);
  });

  it.each([
    ['list_projects', { projects: [{ cwd: '/w/app' }] }],
    ['list_projects', {}],
    ['list_sessions', { sessions: [{ ...session, live: 'yes' }] }],
    ['list_sessions', { sessions: [{ ...session, modified: '1' }] }],
    ['create_session', { session: { id: 's1' } }],
    ['resume_session', null],
    ['close_session', null],
    ['get_history', {}],
    ['get_history', { messages: 'none', from: 0, count: 0, fingerprint: '' }],
    ['get_history', { messages: [] }],
    ['get_history', { messages: [], from: '0', count: 0, fingerprint: '' }],
    ['get_history', { messages: [], from: 0, count: 0, fingerprint: null }],
    ['get_history', { messages: [{ role: 'user' }], from: 0, count: 0, fingerprint: '' }],
    ['pi_command', {}],
  ] as const)('when a %s result is %j, then it is refused', (type, result) => {
    expect(isResultFor(type, result)).toBe(false);
  });
});
