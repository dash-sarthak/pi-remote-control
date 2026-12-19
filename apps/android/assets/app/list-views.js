// The projects screen and one project's sessions, in PiChat's list language:
// rows grouped by the local day a session was last used (its sessions.js).
import { el, dots } from './render.js';
import { sessionGroups } from './sessions.js';
import { relativeTime } from './format.js';

/**
 * Shows the bridge's allowlisted projects; picking one lists its sessions and
 * calls `onOpen` with the session to open.
 *
 * @param {HTMLElement} root the app's mount point
 * @param {import('@pirc/client').BridgeClient} client the open connection
 * @param {(session: { id: string, cwd: string, title: string }) => void} onOpen
 */
export const projectsView = async (root, client, onOpen) => {
  root.replaceChildren(
    el('header', 'app-header', el('div', 'heading', el('h1', 'title', 'Projects'))),
    el('main', 'home', el('div', 'home-center', dots())),
  );
  const { projects } = await client.request({ type: 'list_projects' });
  root.querySelector('main')?.replaceChildren(
    el(
      'div',
      'list',
      ...projects.map((project) => {
        const row = el(
          'button',
          'row surface',
          el('span', 'row-title', project.name),
          el('span', 'row-sub', project.cwd),
        );
        row.type = 'button';
        row.addEventListener('click', () => {
          void sessionsView(root, client, project, onOpen);
        });
        return row;
      }),
    ),
  );
  shellBridge.log(`projects ${projects.length}`);
};

/**
 * Shows one project's stored and live sessions, grouped by day, newest first.
 *
 * @param {HTMLElement} root the app's mount point
 * @param {import('@pirc/client').BridgeClient} client the open connection
 * @param {{ cwd: string, name: string }} project the project whose sessions to list
 * @param {(session: { id: string, cwd: string, title: string }) => void} onOpen
 */
export const sessionsView = async (root, client, project, onOpen) => {
  root.replaceChildren(
    el(
      'header',
      'app-header',
      el('div', 'heading', el('h1', 'title', project.name)),
      el('button', 'header-button surface', 'Projects'),
    ),
    el('main', 'home', el('div', 'home-center', dots())),
  );
  root.querySelector('.header-button')?.addEventListener('click', () => {
    void projectsView(root, client, onOpen);
  });
  const { sessions } = await client.request({ type: 'list_sessions', cwd: project.cwd });
  const groups = sessionGroups([...sessions], Date.now());
  root.querySelector('main')?.replaceChildren(
    el(
      'div',
      'list',
      ...groups.flatMap((group) => [
        el('div', 'group-label', group.label),
        ...group.sessions.map((session) => {
          const row = el(
            'button',
            'row surface',
            el('span', 'row-title', session.title),
            el(
              'span',
              'row-sub',
              `${relativeTime(session.modified, Date.now())}${session.live ? ' · running' : ''}`,
            ),
          );
          row.type = 'button';
          row.addEventListener('click', () => {
            onOpen(session);
          });
          return row;
        }),
      ]),
      groups.length === 0 ? el('div', 'list-empty', 'No sessions yet.') : '',
    ),
  );
  shellBridge.log(`sessions ${sessions.length}`);
};
