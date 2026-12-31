import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLIENT_REQUEST_TYPES,
  ERROR_CODES,
  isServerMessage,
  parseClientRequest,
  PROTOCOL_VERSION,
} from '../src/index.js';

describe('Given a message the phone sent to the bridge', () => {
  for (const message of [
    { type: 'list_projects', id: 'r1' },
    { type: 'heartbeat', id: 'r1' },
    { type: 'list_sessions', id: 'r1', cwd: '/work/app' },
    { type: 'create_session', id: 'r1', cwd: '/work/app' },
    { type: 'resume_session', id: 'r1', sessionId: 's1' },
    { type: 'close_session', id: 'r1', sessionId: 's1' },
    { type: 'get_history', id: 'r1', sessionId: 's1' },
    { type: 'get_history', id: 'r1', sessionId: 's1', since: { count: 0, fingerprint: '' } },
    { type: 'get_history', id: 'r1', sessionId: 's1', since: { count: 12, fingerprint: 'ab' } },
    { type: 'run_command', id: 'r1', sessionId: 's1', command: 'ls -la' },
    { type: 'run_command', id: 'r1', sessionId: 's1', command: 'ls', excludeFromContext: true },
    { type: 'pi_command', id: 'r1', sessionId: 's1', command: { type: 'get_state' } },
  ]) {
    it(`when it is a well-formed ${JSON.stringify(message)}, then it parses to that request`, () => {
      assert.deepEqual(parseClientRequest(message), { ok: true, request: message });
    });
  }

  it('when every request type is listed, then each one has a parsing case above', () => {
    assert.deepEqual(
      [...CLIENT_REQUEST_TYPES].sort(),
      [
        'close_session',
        'create_session',
        'get_history',
        'heartbeat',
        'list_projects',
        'list_sessions',
        'pi_command',
        'resume_session',
        'run_command',
      ].sort(),
    );
  });

  it('when the run_command request was added, then the protocol version became 5', () => {
    assert.equal(PROTOCOL_VERSION, 5);
  });

  it('when a request carries unknown extra fields, then it still parses', () => {
    assert.equal(parseClientRequest({ type: 'list_projects', id: 'r1', future: true }).ok, true);
  });

  const rejected: [string, unknown, string | null][] = [
    ['an unknown type', { type: 'shutdown', id: 'r1' }, 'r1'],
    ['a missing id', { type: 'list_projects' }, null],
    ['an empty id', { type: 'list_projects', id: '' }, null],
    ['a numeric id', { type: 'list_projects', id: 7 }, null],
    ['list_sessions without cwd', { type: 'list_sessions', id: 'r2' }, 'r2'],
    ['create_session with an empty cwd', { type: 'create_session', id: 'r3', cwd: '' }, 'r3'],
    ['resume_session without sessionId', { type: 'resume_session', id: 'r4' }, 'r4'],
    [
      'close_session with a numeric sessionId',
      { type: 'close_session', id: 'r5', sessionId: 1 },
      'r5',
    ],
    ['get_history without sessionId', { type: 'get_history', id: 'r8' }, 'r8'],
    [
      'get_history whose since is not an object',
      { type: 'get_history', id: 'r9', sessionId: 's1', since: 3 },
      'r9',
    ],
    [
      'get_history whose since count is negative',
      { type: 'get_history', id: 'r10', sessionId: 's1', since: { count: -1, fingerprint: '' } },
      'r10',
    ],
    [
      'get_history whose since count is fractional',
      { type: 'get_history', id: 'r11', sessionId: 's1', since: { count: 1.5, fingerprint: 'a' } },
      'r11',
    ],
    [
      'get_history whose since has no fingerprint',
      { type: 'get_history', id: 'r12', sessionId: 's1', since: { count: 2 } },
      'r12',
    ],
    ['run_command without sessionId', { type: 'run_command', id: 'r13', command: 'ls' }, 'r13'],
    [
      'run_command with a blank command',
      { type: 'run_command', id: 'r14', sessionId: 's1', command: '  ' },
      'r14',
    ],
    [
      'run_command whose excludeFromContext is not a boolean',
      { type: 'run_command', id: 'r15', sessionId: 's1', command: 'ls', excludeFromContext: 1 },
      'r15',
    ],
    ['pi_command without command', { type: 'pi_command', id: 'r6', sessionId: 's1' }, 'r6'],
    [
      'pi_command whose command has no type',
      { type: 'pi_command', id: 'r7', sessionId: 's1', command: {} },
      'r7',
    ],
    [
      'pi_command whose command is an array',
      { type: 'pi_command', id: 'r8', sessionId: 's1', command: [] },
      'r8',
    ],
    ['an array', [], null],
    ['a string', 'nope', null],
    ['null', null, null],
  ];
  for (const [fault, message, id] of rejected) {
    it(`when it has ${fault}, then it is rejected and keeps any usable id`, () => {
      const result = parseClientRequest(message);
      assert.equal(result.ok, false);
      assert.equal(result.id, id);
      assert.ok(result.reason.length > 0);
    });
  }
});

describe('Given a message the bridge sent to the phone', () => {
  const session = { id: 's1', cwd: '/work/app', title: 'Fix login', modified: 1, live: true };

  for (const message of [
    { type: 'hello', protocolVersion: PROTOCOL_VERSION },
    { type: 'response', id: 'r1', ok: true, result: { session } },
    { type: 'response', id: null, ok: false, error: { code: 'invalid_request', message: 'x' } },
    { type: 'event', sessionId: 's1', event: { type: 'agent_settled' } },
    { type: 'session_closed', sessionId: 's1', reason: 'closed' },
    { type: 'session_closed', sessionId: 's1', reason: 'exited' },
  ]) {
    it(`when it is a well-formed ${JSON.stringify(message)}, then it is accepted`, () => {
      assert.equal(isServerMessage(message), true);
    });
  }

  for (const code of ERROR_CODES) {
    it(`when an error response has code "${code}", then it is accepted`, () => {
      assert.equal(
        isServerMessage({ type: 'response', id: 'r1', ok: false, error: { code, message: 'm' } }),
        true,
      );
    });
  }

  const refused: [string, unknown][] = [
    ['an unknown type', { type: 'welcome' }],
    ['a hello without a version', { type: 'hello' }],
    ['a success response without a result', { type: 'response', id: 'r1', ok: true }],
    [
      'an error response with an unknown code',
      { type: 'response', id: 'r1', ok: false, error: { code: 'oops', message: 'm' } },
    ],
    [
      'an error response without a message',
      { type: 'response', id: 'r1', ok: false, error: { code: 'invalid_request' } },
    ],
    ['an event without a sessionId', { type: 'event', event: { type: 'agent_settled' } }],
    ['an event whose event has no type', { type: 'event', sessionId: 's1', event: {} }],
    [
      'session_closed with an unknown reason',
      { type: 'session_closed', sessionId: 's1', reason: 'x' },
    ],
    ['null', null],
  ];
  for (const [fault, message] of refused) {
    it(`when it has ${fault}, then it is rejected`, () => {
      assert.equal(isServerMessage(message), false);
    });
  }
});
