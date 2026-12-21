import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local stand-in for an OpenAI-compatible chat-completions endpoint.
 *
 * Every request receives the same scripted streaming reply, so a real `pi`
 * process pointed at this server produces byte-for-byte reproducible output
 * without network access, credentials, or model cost.
 */
export interface ScriptedModelServer {
  /** Base URL to put in pi's `models.json` (ends in `/v1`). */
  readonly baseUrl: string;
  /** Number of chat-completion requests received so far. */
  readonly requestCount: () => number;
  /** Parsed JSON body of every chat-completion request so far, in arrival order. */
  readonly requestBodies: () => readonly unknown[];
  /** Number of replies currently paused at their turn's `holdAfter`. */
  readonly holding: () => number;
  /** Lets every paused reply stream the rest of its fragments. */
  readonly release: () => void;
  /**
   * Arms `script` as if the server had just started: the next request gets
   * its first turn, the counters and recorded bodies start over, and any
   * held reply is dropped (its socket is the caller's to close). This lets
   * one server serve a whole spec file, one script per case.
   */
  readonly reset: (script: readonly string[] | { readonly turns: readonly ScriptedTurn[] }) => void;
  /** Stops listening and waits for open connections to close. */
  readonly close: () => Promise<void>;
}

/**
 * One scripted model turn: streamed text, or a single tool call pi will execute.
 * A text turn with `holdAfter: n` streams its first `n` fragments, then pauses
 * until {@link ScriptedModelServer.release}, so a test can act while pi is
 * mid-reply without racing a clock.
 */
export type ScriptedTurn =
  | { readonly text: readonly string[]; readonly holdAfter?: number }
  | { readonly toolCall: { readonly name: string; readonly arguments: Record<string, unknown> } };

/** The turns of `script`, in request order (see {@link startScriptedModelServer}). */
function turnsOf(
  script: readonly string[] | { readonly turns: readonly ScriptedTurn[] },
): readonly ScriptedTurn[] {
  return 'turns' in script ? script.turns : [{ text: script }];
}

/**
 * Starts a scripted model server on an ephemeral localhost port.
 *
 * @param script - Text fragments streamed as `delta.content` on every
 *   request, or `{ turns }`: request N gets turn N (the last turn repeats).
 */
export async function startScriptedModelServer(
  script: readonly string[] | { readonly turns: readonly ScriptedTurn[] },
): Promise<ScriptedModelServer> {
  let turns = turnsOf(script);
  let requests = 0;
  const bodies: unknown[] = [];
  let held: (() => void)[] = [];
  const server: Server = createServer((request, response) => {
    if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
      response.writeHead(404).end();
      return;
    }
    requests += 1;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta: Record<string, unknown>, finishReason: string | null): string =>
        `data: ${JSON.stringify({
          id: 'scripted',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'scripted',
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })}\n\n`;
      const turn = turns[Math.min(requests - 1, turns.length - 1)] ?? { text: [] };
      response.write(chunk({ role: 'assistant', content: '' }, null));
      if ('toolCall' in turn) {
        const call = {
          index: 0,
          id: `call_${requests}`,
          type: 'function',
          function: {
            name: turn.toolCall.name,
            arguments: JSON.stringify(turn.toolCall.arguments),
          },
        };
        response.write(chunk({ tool_calls: [call] }, null));
        response.write(chunk({}, 'tool_calls'));
        response.end('data: [DONE]\n\n');
        return;
      }
      const holdAfter = turn.holdAfter ?? turn.text.length;
      for (const text of turn.text.slice(0, holdAfter)) {
        response.write(chunk({ content: text }, null));
      }
      const finish = (): void => {
        for (const text of turn.text.slice(holdAfter)) {
          response.write(chunk({ content: text }, null));
        }
        response.write(chunk({}, 'stop'));
        response.end('data: [DONE]\n\n');
      };
      if (holdAfter < turn.text.length) held.push(finish);
      else finish();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requestCount: () => requests,
    requestBodies: () => bodies,
    holding: () => held.length,
    release: () => {
      const waiting = held;
      held = [];
      for (const finish of waiting) finish();
    },
    reset: (next) => {
      turns = turnsOf(next);
      requests = 0;
      bodies.length = 0;
      held = [];
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
