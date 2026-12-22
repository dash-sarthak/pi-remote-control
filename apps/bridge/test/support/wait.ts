/**
 * Resolves with `read()`'s value once `holds` accepts it, asking every 20 ms;
 * rejects after `timeoutMs`, naming `what` and the last value seen, so a
 * failure says what the spec waited for and what was there instead.
 */
export async function until<T>(
  read: () => T | Promise<T>,
  holds: (value: T) => boolean,
  what: string,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (holds(value)) return value;
    if (Date.now() > deadline) {
      throw new Error(
        `${what}: not within ${String(timeoutMs)} ms; last saw ${JSON.stringify(value)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Resolves once `read()` equals `expected`; a failure names the expected value and the last one seen. */
export async function untilEqual<T>(
  read: () => T | Promise<T>,
  expected: T,
  timeoutMs = 10_000,
): Promise<void> {
  await until(
    read,
    (value) => value === expected,
    `waiting for ${JSON.stringify(expected)}`,
    timeoutMs,
  );
}

/** Resolves once `check()` holds; `what` names the condition for the failure message. */
export async function untilTrue(
  check: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  await until(check, Boolean, what, timeoutMs);
}
