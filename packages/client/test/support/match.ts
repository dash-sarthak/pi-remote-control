import assert from 'node:assert/strict';

/**
 * Whether `actual` matches `expected` the way a subset match does: every
 * property of an object in `expected` must be found in `actual` and match in
 * turn, an array must be as long as `expected` and match element by element,
 * and anything else must be strictly equal.
 */
export function matches(actual: unknown, expected: unknown): boolean {
  if (typeof expected === 'object' && expected !== null && !Array.isArray(expected)) {
    if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) return false;
    const record = actual as Record<string, unknown>;
    return Object.entries(expected).every(
      ([key, value]) => key in record && matches(record[key], value),
    );
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((value, index) => matches(actual[index], value))
    );
  }
  return actual === expected;
}

/** Asserts that `actual` carries every property of `expected`, recursively, elsewhere in whatever else it holds. */
export function assertMatches(actual: unknown, expected: unknown, message?: string): void {
  assert.ok(
    matches(actual, expected),
    message ?? `expected ${JSON.stringify(actual)} to match ${JSON.stringify(expected)}`,
  );
}
