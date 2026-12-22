import assert from 'node:assert/strict';
import { Linter } from 'eslint';
import { describe, it } from 'node:test';
import plugin from '../../src/eslint-plugin.js';

/** Lints `source` with only the rule under test enabled and returns the reported messages. */
function lint(source: string): string[] {
  const linter = new Linter({ configType: 'flat' });
  return linter
    .verify(source, [{ plugins: { pirc: plugin }, rules: { 'pirc/no-banner-comments': 'error' } }])
    .map((message) => message.message);
}

const BANNER_MESSAGE =
  'Banner and divider comments are not allowed. Split the file or name the section with a function or module instead.';

describe('lint rule pirc/no-banner-comments', () => {
  const rejected: [string, string][] = [
    ['dash banner', '// --- setup ---\nconst a = 1;'],
    ['equals divider', '// ==========\nconst a = 1;'],
    ['hash banner', '// ### helpers ###\nconst a = 1;'],
    ['star banner block', '/* ***** config ***** */\nconst a = 1;'],
    ['trailing dashes', '// helpers -----\nconst a = 1;'],
    ['box-drawing divider', '// ──────── state ────────\nconst a = 1;'],
  ];
  for (const [kind, source] of rejected) {
    it(`rejects a ${kind}`, () => {
      assert.deepEqual(lint(source), [BANNER_MESSAGE]);
    });
  }

  const accepted: [string, string][] = [
    [
      'plain comment',
      '// Retry once because pi drops the first request after a restart.\nconst a = 1;',
    ],
    [
      'docstring',
      '/**\n * Adds one.\n * @param n - Input.\n */\nfunction inc(n) { return n + 1; }',
    ],
    ['arrow in prose', '// a --> b is the order pi emits them\nconst a = 1;'],
    ['markdown list in docstring', '/**\n * Steps:\n * - spawn\n * - read\n */\nconst a = 1;'],
  ];
  for (const [kind, source] of accepted) {
    it(`accepts a ${kind}`, () => {
      assert.deepEqual(lint(source), []);
    });
  }
});
