import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHOICES,
  PLAN,
  defaultChoice,
  sameChoice,
  choiceOf,
  quotaHit,
} from '../assets/app/model-plan.js';

const byLabel = (label) => CHOICES.project.find((choice) => choice.label === label);

test('a new session starts on GLM-5.3 Flash at Max (owner, 2026-12-19)', () => {
  const first = defaultChoice('project');
  assert.equal(first.label, 'GLM-5.3 Flash · Max');
  assert.equal(first.model, 'glm-5.3-flash');
  assert.equal(first.thinking, 'max');
  assert.equal(first.provider, 'zai-coding-cn');
});

test('PiChat own default, GLM-5.4 · High, is the second choice', () => {
  assert.equal(CHOICES.project[1].label, 'GLM-5.4 · High');
  assert.equal(CHOICES.project[1].model, 'glm-5.4');
});

test('both modes rank the same: Flash Max, then 5.4 High, 5.4 Medium, Flash High', () => {
  const expected = [
    'GLM-5.3 Flash · Max',
    'GLM-5.4 · High',
    'GLM-5.4 · Medium',
    'GLM-5.3 Flash · High',
  ];
  assert.deepEqual(
    CHOICES.project.map((choice) => choice.label),
    expected,
  );
  assert.deepEqual(
    CHOICES.conversation.map((choice) => choice.label),
    expected,
  );
});

test('the plan every choice draws on is the GLM coding plan', () => {
  assert.deepEqual(PLAN, { provider: 'zai-coding-cn', name: 'GLM' });
  for (const choice of CHOICES.project) assert.equal(choice.provider, PLAN.provider);
});

test('a session on a ranked choice resolves to it, and an unranked one to null', () => {
  const flashMax = byLabel('GLM-5.3 Flash · Max');
  assert.equal(
    choiceOf('project', { provider: flashMax.provider, id: flashMax.model }, flashMax.thinking),
    flashMax,
  );
  assert.equal(choiceOf('project', { provider: PLAN.provider, id: 'glm-5.5' }, 'high'), null);
});

test('sameChoice compares all three parts', () => {
  const a = { provider: 'p', model: 'm', thinking: 'high' };
  assert.equal(sameChoice(a, { ...a }), true);
  assert.equal(sameChoice(a, { ...a, thinking: 'max' }), false);
  assert.equal(sameChoice(a, { ...a, model: 'x' }), false);
});

test('a quota error reads the reset time, Beijing clock; other errors are not quota', () => {
  const error = 'request failed: {"code":1308} — the plan resets 2026-12-20 03:00:00';
  const hit = quotaHit('zai-coding-cn', error);
  assert.equal(hit.provider, 'zai-coding-cn');
  assert.equal(hit.until, Date.UTC(2026, 11, 19, 19, 0, 0));
  assert.equal(quotaHit('zai-coding-cn', 'rate limited, try later'), null);
});
