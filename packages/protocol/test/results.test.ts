import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isResultFor } from '../src/index.js';

const session = { id: 's1', cwd: '/w/app', title: 'Fix login', modified: 1, live: true };

describe('Given the result of a successful response', () => {
  const documented = [
    ['list_projects', { projects: [{ cwd: '/w/app', name: 'app' }] }],
    ['list_projects', { projects: [] }],
    ['list_sessions', { sessions: [session] }],
    ['create_session', { session }],
    ['resume_session', { session }],
    ['close_session', {}],
    ['heartbeat', {}],
    ['get_history', { messages: [], from: 0, count: 0, fingerprint: '', runningCommands: [] }],
    [
      'get_history',
      {
        messages: [{ role: 'user', content: 'hi' }],
        from: 3,
        count: 4,
        fingerprint: 'ab',
        runningCommands: [{ id: 'b1', command: 'ls', excludeFromContext: false, output: 'a' }],
      },
    ],
    ['run_command', {}],
    ['pi_command', { data: null }],
    ['pi_command', { data: { messages: [] } }],
  ] as const;
  for (const [type, result] of documented) {
    it(`when a ${type} result has the documented shape, then it is accepted`, () => {
      assert.equal(isResultFor(type, result), true);
    });
  }

  const malformed = [
    ['list_projects', { projects: [{ cwd: '/w/app' }] }],
    ['list_projects', {}],
    ['list_sessions', { sessions: [{ ...session, live: 'yes' }] }],
    ['list_sessions', { sessions: [{ ...session, modified: '1' }] }],
    ['create_session', { session: { id: 's1' } }],
    ['resume_session', null],
    ['close_session', null],
    ['heartbeat', null],
    ['get_history', {}],
    ['get_history', { messages: 'none', from: 0, count: 0, fingerprint: '', runningCommands: [] }],
    ['get_history', { messages: [] }],
    ['get_history', { messages: [], from: '0', count: 0, fingerprint: '', runningCommands: [] }],
    ['get_history', { messages: [], from: 0, count: 0, fingerprint: null, runningCommands: [] }],
    [
      'get_history',
      { messages: [{ role: 'user' }], from: 0, count: 0, fingerprint: '', runningCommands: [] },
    ],
    ['get_history', { messages: [], from: 0, count: 0, fingerprint: '' }],
    [
      'get_history',
      { messages: [], from: 0, count: 0, fingerprint: '', runningCommands: [{ id: 'b1' }] },
    ],
    ['run_command', null],
    ['pi_command', {}],
  ] as const;
  for (const [type, result] of malformed) {
    it(`when a ${type} result is ${JSON.stringify(result)}, then it is refused`, () => {
      assert.equal(isResultFor(type, result), false);
    });
  }
});
