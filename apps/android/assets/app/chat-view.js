// The chat: one session's transcript rendered in PiChat's message language —
// user bubbles, assistant replies as markdown, tool cards, queued prompts —
// over @pirc/client's SessionMirror, with PiChat's composer modes (send while
// idle; steer, queue or stop while pi runs) and its model sheet.
import { SessionMirror } from '@pirc/client';
import { el, dots } from './render.js';
import { markdownNodes, wireCopyButtons } from './markdown-dom.js';
import { CHOICES, sameChoice, defaultChoice } from './model-plan.js';
import { clearAutoOpen } from './platform.js';

/**
 * Shows one session's chat in `root`. Resumes the session (a stored one
 * becomes live), streams the transcript, and offers the composer's modes and
 * the model sheet. `isNew` applies the default choice (model-plan.js: a new
 * chat starts on the mode's first) to the fresh session.
 *
 * @param {HTMLElement} root the app's mount point
 * @param {import('@pirc/client').BridgeClient} client the open connection
 * @param {{ id: string, title: string, cwd: string, isNew?: boolean }} session
 * @param {() => void} onBack returns to the session list
 */
export const chatView = async (root, client, session, onBack) => {
  shellBridge.log(`chat view ${session.id}`);
  const mirror = new SessionMirror({ client, sessionId: session.id });
  clearAutoOpen(); // the navigation landed; back must not reopen it
  let choice = defaultChoice('project');
  const back = onBack;

  const chats = el('div', 'chats');
  const composerText = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'));
  composerText.className = 'composer-field';
  composerText.placeholder = 'Message pi…';
  composerText.rows = 1;
  const modelChip = el('button', 'model-chip surface', el('span', 'model-label', choice.label));
  modelChip.type = 'button';

  const bar = el('div', 'composer-bar');
  const composerShell = el('div', 'composer-shell surface', composerText, bar);
  const jump = el('button', 'jump-down surface', '↓');
  jump.type = 'button';
  jump.hidden = true;

  const modelRows = CHOICES.project.map((item) => {
    const row = el('li', 'model-row surface');
    row.append(
      el('span', 'model-choice-label', item.label),
      el('span', 'model-choice-note', item.note),
    );
    row.addEventListener('click', () => {
      void applyChoice(item);
      modelSheet.hidden = true;
    });
    return { item, row };
  });
  const modelSheet = el(
    'div',
    'sheet',
    el(
      'div',
      'sheet-panel flyout',
      el('div', 'sheet-head', el('span', 'sheet-title', 'Model')),
      el('ul', 'picker-list model-list', ...modelRows.map((entry) => entry.row)),
    ),
  );
  modelSheet.hidden = true;
  modelChip.addEventListener('click', () => {
    modelSheet.hidden = !modelSheet.hidden;
    paintRows(mirror.transcript);
  });

  root.replaceChildren(
    el(
      'header',
      'app-header',
      (() => {
        const back2 = el('button', 'header-button surface', '← Sessions');
        back2.type = 'button';
        back2.addEventListener('click', () => {
          mirror.dispose();
          back();
        });
        return back2;
      })(),
      el('div', 'heading', el('h1', 'title', session.title)),
      modelChip,
    ),
    el('main', 'chat', chats),
    modelSheet,
    composerShell,
  );
  root.querySelector('.chat')?.addEventListener('click', () => (modelSheet.hidden = true));

  // The composer's modes: send while idle; steer, queue or stop while pi runs.
  let running = false;
  const send = el('button', 'send-button surface', 'Send');
  send.type = 'button';
  const steer = el('button', 'send-button surface', 'Steer');
  steer.type = 'button';
  const queue = el('button', 'send-button surface', 'Queue');
  queue.type = 'button';
  const stop = el('button', 'stop-button surface', 'Stop');
  stop.type = 'button';
  const paintComposer = () => {
    bar.replaceChildren(el('span', 'spacer'), ...(running ? [steer, queue, stop] : [send]));
  };
  const submit = (mode) => {
    const text = composerText.value.trim();
    if (text === '') return;
    composerText.value = '';
    void mirror
      .prompt(text, running ? mode : (undefined ?? 'followUp'))
      .then(() => paintRows(mirror.transcript))
      .catch((error) => shellBridge.log(`send failed: ${error?.message ?? error}`));
  };
  send.addEventListener('click', () => submit('followUp'));
  steer.addEventListener('click', () => submit('steer'));
  queue.addEventListener('click', () => submit('followUp'));
  stop.addEventListener('click', () => {
    void mirror.abort();
  });

  /** One transcript row, in PiChat's message shapes. */
  const rowFor = (item) => {
    if (item.kind === 'user') {
      return el('div', 'message user', el('div', 'bubble', el('span', 'msg-text', item.text)));
    }
    if (item.kind === 'notice') {
      return el('div', 'message notice', item.text);
    }
    const nodes = [el('div', 'message assistant md')];
    const view = nodes[0];
    for (const block of item.blocks) {
      if (block.kind === 'text' && block.text !== '') {
        view.append(...markdownNodes(block.text));
      } else if (block.kind === 'thinking' && !block.redacted && block.text !== '') {
        view.append(
          el(
            'div',
            'step thinking',
            el('div', 'step-body thinking-text', ...markdownNodes(block.text, 'basic')),
          ),
        );
      } else if (block.kind === 'tool') {
        view.append(toolCard(block));
      }
    }
    if (item.streaming) view.append(dots());
    if (item.errorMessage !== undefined) {
      view.append(el('div', 'message error', item.errorMessage));
    }
    return view;
  };

  /** A tool call: its name and state, its arguments once complete, its output. */
  const toolCard = (block) => {
    const head = el('div', 'tool-meta', `${block.name} · ${block.status}`);
    const card = el('div', 'tool surface', head);
    if (block.argsText !== '') {
      card.append(el('pre', 'tool-args', block.argsText));
    }
    if (block.output !== '') {
      card.append(el('pre', 'tool-output', block.output));
    }
    return card;
  };

  const queuedRows = (transcript) => [
    ...transcript.queue.steering.map((text) =>
      el(
        'div',
        'message user queued',
        el('span', 'queued-label', 'Steered · delivered now'),
        el('div', 'bubble', el('span', 'msg-text', text)),
      ),
    ),
    ...transcript.queue.followUp.map((text) =>
      el(
        'div',
        'message user queued',
        el('span', 'queued-label', 'Queued · read at the next step'),
        el('div', 'bubble', el('span', 'msg-text', text)),
      ),
    ),
  ];

  /** Repaints the whole conversation (coalesced to one frame per burst). */
  let paintQueued = false;
  const paintRows = (transcript) => {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => {
      paintQueued = false;
      running = transcript.running;
      paintComposer();
      chats.replaceChildren(...transcript.items.map(rowFor), ...queuedRows(transcript));
      wireCopyButtons(chats);
      chats.scrollTop = chats.scrollHeight;
      const active = CHOICES.project.find((item) =>
        sameChoice(item, {
          provider: choice.provider,
          model: choice.model,
          thinking: choice.thinking,
        }),
      );
      modelChip.querySelector('.model-label')?.replaceChildren(active?.label ?? choice.label);
    });
  };

  /** Applies a picked choice to the live session: pi's set_model, then its thinking level. */
  const applyChoice = async (item) => {
    try {
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'set_model', provider: item.provider, modelId: item.model },
      });
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'set_thinking_level', level: item.thinking },
      });
      choice = item;
      paintRows(mirror.transcript);
      shellBridge.log(`model ${item.label}`);
    } catch (error) {
      shellBridge.log(`model failed: ${error?.message ?? error}`);
    }
  };

  mirror.onChange((transcript) => paintRows(transcript));
  paintComposer();
  try {
    await mirror.start();
    shellBridge.log(`transcript ${mirror.transcript.items.length}`);
    if (session.isNew) {
      const first = defaultChoice('project');
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'set_model', provider: first.provider, modelId: first.model },
      });
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'set_thinking_level', level: first.thinking },
      });
      shellBridge.log(`model ${first.label}`);
    }
  } catch (error) {
    shellBridge.log(`chat failed: ${error?.message ?? error}`);
    chats.replaceChildren(
      el('div', 'message error', `Could not open this session: ${error?.message ?? error}`),
    );
  }
};

/** The waiting mark the lists show while a request runs. */
export const waiting = () => dots();
