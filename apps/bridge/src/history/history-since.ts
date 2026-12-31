import { createHash } from 'node:crypto';
import type { HistoryMark, HistoryResult } from '@pirc/protocol';

/**
 * JSON with every object's keys sorted, so one message spells the same
 * whether pi built it in memory or read it back from the session file.
 * Messages come from pi's JSON output, so every value is JSON already.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value as Record<string, unknown>)
      .filter(([, field]) => field !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, field]) => `${JSON.stringify(key)}:${canonicalJson(field)}`);
    return `{${fields.join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * The `get_history` answer for `messages` (pi's `get_messages` list), as
 * the protocol's `HistoryResult` defines it, before images are shrunk.
 *
 * The fingerprint of the first k messages is a hash chain: the empty
 * history's is `''`, and each message's is the sha-256 (hex) of the
 * previous fingerprint, a newline, and the message's canonical JSON. So
 * one pass marks every prefix, and the phone's mark is checked without the
 * phone ever hashing anything.
 *
 * @param messages - pi's messages for the session, oldest first.
 * @param since - The phone's mark, from an earlier answer; `undefined` for none.
 */
export function historySince(
  messages: readonly unknown[],
  since: HistoryMark | undefined,
): Omit<HistoryResult, 'runningCommands'> {
  let fingerprint = '';
  let from = 0;
  messages.forEach((message, index) => {
    if (index === since?.count && fingerprint === since.fingerprint) {
      from = index;
    }
    fingerprint = createHash('sha256')
      .update(`${fingerprint}\n${canonicalJson(message)}`)
      .digest('hex');
  });
  if (since?.count === messages.length && fingerprint === since.fingerprint) {
    from = messages.length;
  }
  return { from, messages: messages.slice(from), count: messages.length, fingerprint };
}
