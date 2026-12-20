import { describe, expect, it } from 'vitest';
import {
  CLIENT_REQUEST_TYPES,
  ERROR_CODES,
  isServerMessage,
  parseClientRequest,
  PROTOCOL_VERSION,
} from '../src/index.js';

describe('Given a message the phone sent to the bridge', () => {
  it.each([
    [{ type: 'list_projects', id: 'r1' }],
    [{ type: 'list_sessions', id: 'r1', cwd: '/work/app' }],
    [{ type: 'create_session', id: 'r1', cwd: '/work/app' }],
    [{ type: 'resume_session', id: 'r1', sessionId: 's1' }],
    [{ type: 'close_session', id: 'r1', sessionId: 's1' }],
    [{ type: 'get_history', id: 'r1', sessionId: 's1' }],
    [{ type: 'get_history', id: 'r1', sessionId: 's1', since: { count: 0, fingerprint: '' } }],
    [{ type: 'get_history', id: 'r1', sessionId: 's1', since: { count: 12, fingerprint: 'ab' } }],
    [{ type: 'pi_command', id: 'r1', sessionId: 's1', command: { type: 'get_state' } }],
  ])('when it is a well-formed %j, then it parses to that request', (message) => {
    expect(parseClientRequest(message)).toEqual({ ok: true, request: message });
  });

  it('when every request type is listed, then each one has a parsing case above', () => {
    expect([...CLIENT_REQUEST_TYPES].sort()).toEqual(
      [
        'close_session',
        'create_session',
        'get_history',
        'list_projects',
        'list_sessions',
        'pi_command',
        'resume_session',
      ].sort(),
    );
  });

  it('when get_history was added, then the protocol version became 3', () => {
    expect(PROTOCOL_VERSION).toBe(3);
  });

  it('when a request carries unknown extra fields, then it still parses', () => {
    const result = parseClientRequest({ type: 'list_projects', id: 'r1', future: true });
    expect(result.ok).toBe(true);
  });

  it.each([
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
  ])('when it has %s, then it is rejected and keeps any usable id', (_case, message, id) => {
    const result = parseClientRequest(message);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.id).toBe(id);
    expect(result.reason.length).toBeGreaterThan(0);
  });
});

describe('Given a message the bridge sent to the phone', () => {
  const session = { id: 's1', cwd: '/work/app', title: 'Fix login', modified: 1, live: true };

  it.each([
    [{ type: 'hello', protocolVersion: PROTOCOL_VERSION }],
    [{ type: 'response', id: 'r1', ok: true, result: { session } }],
    [{ type: 'response', id: null, ok: false, error: { code: 'invalid_request', message: 'x' } }],
    [{ type: 'event', sessionId: 's1', event: { type: 'agent_settled' } }],
    [{ type: 'session_closed', sessionId: 's1', reason: 'closed' }],
    [{ type: 'session_closed', sessionId: 's1', reason: 'exited' }],
  ])('when it is a well-formed %j, then it is accepted', (message) => {
    expect(isServerMessage(message)).toBe(true);
  });

  it.each(ERROR_CODES)('when an error response has code "%s", then it is accepted', (code) => {
    expect(
      isServerMessage({ type: 'response', id: 'r1', ok: false, error: { code, message: 'm' } }),
    ).toBe(true);
  });

  it.each([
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
  ])('when it has %s, then it is rejected', (_case, message) => {
    expect(isServerMessage(message)).toBe(false);
  });
});
