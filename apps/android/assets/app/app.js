// The shell's boot: a stored pairing opens the session lists; otherwise the
// pairing screen shows, and a pairing pushed from the shell (pirc:// deep link)
// or scanned from the QR pairs by itself.
import { BridgeClient } from '@pirc/client';
import { el, dots } from './render.js';
import { pairView } from './pair-view.js';
import { projectsView } from './list-views.js';
import { chatView } from './chat-view.js';
import { paired, platform, rememberBridge, offerLink, offerAutoOpen } from './platform.js';

const app = document.querySelector('#app');

/**
 * Connects with what is stored and shows the lists once the socket opens; a
 * refusal (revoked, incompatible bridge) returns to pairing.
 *
 * @param {{ secret: string, bridgeUrl: string }} pairing
 */
const openLists = (pairing) => {
  const client = new BridgeClient({
    url: pairing.bridgeUrl,
    secret: pairing.secret,
    openSocket: platform.openSocket,
    fetch: platform.fetch,
  });
  client.onStateChange((state) => {
    if (state.status === 'open') {
      shellBridge.log('paired ok');
      void projectsView(
        app,
        client,
        (session) => {
          void chatView(app, client, session, () => openLists(pairing));
        },
        (project) => {
          void client
            .request({ type: 'create_session', cwd: project.cwd })
            .then(({ session }) =>
              chatView(app, client, { ...session, isNew: true }, () => openLists(pairing)),
            )
            .catch((error) => shellBridge.log(`create failed: ${error?.message ?? error}`));
        },
      );
    } else if (state.status === 'unpaired' || state.status === 'incompatible') {
      client.close();
      pairScreen();
    } else if (state.status === 'waiting') {
      showWaiting(state.attempt);
    }
  });
  app.replaceChildren(
    el('header', 'app-header', el('div', 'heading', el('h1', 'title', 'Pi RC'))),
    el('main', 'home', el('div', 'home-center', dots())),
  );
};

/** The small line that says the connection is retrying. */
const showWaiting = (attempt) => {
  const main = app.querySelector('main');
  if (main && !main.querySelector('.waiting-note')) {
    main.append(el('p', 'pair-note waiting-note', 'Reaching the laptop…'));
  }
  shellBridge.log(`waiting ${attempt}`);
};

/** The pairing screen, with the shell's stored secret offered back if needed. */
const pairScreen = () => {
  pairView(app, (done) => {
    shellBridge.putSecret(done.secret);
    rememberBridge(done.bridgeUrl);
    openLists({ secret: done.secret, bridgeUrl: done.bridgeUrl });
  });
};

// A pirc://pair link the shell pushed in (the deep link from `am start`, or the
// QR path later) waits for the pairing screen to consume. The shell flushes a
// held link once the page reports its listener in place.
window.consumePairLink = (link) => offerLink(link);
// A navigation request (`am start --es open <value>`) routes the lists: a
// project's cwd on the projects screen, or `new` / a cwd on a sessions screen.
window.consumeNav = (value) => offerAutoOpen(value);
shellBridge.linkListenerReady();

const existing = paired();
if (existing) {
  openLists(existing);
} else {
  pairScreen();
  shellBridge.log('pair screen shown');
}
