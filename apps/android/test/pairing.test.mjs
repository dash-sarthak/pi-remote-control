import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairNote, INITIAL_NOTE } from '../assets/app/pairing.js';

test('the first note tells what to paste or scan', () => {
  const note = pairNote(null);
  assert.equal(note.error, false);
  assert.equal(note.text, INITIAL_NOTE);
  assert.match(note.text, /pirc:\/\/pair/);
});

test('every refusal explains itself', () => {
  for (const failure of [
    'invalid_link',
    'unreachable',
    'invalid_code',
    'pairing_locked',
    'invalid_request',
    'unexpected_response',
  ]) {
    const note = pairNote(failure);
    assert.equal(note.error, true, failure);
    assert.ok(note.text.length > 10, failure);
    assert.notEqual(note.text, INITIAL_NOTE, failure);
  }
});

test('an unknown failure still says something honest', () => {
  assert.equal(pairNote('mystery').error, true);
  assert.match(pairNote('mystery').text, /Try again/);
});
