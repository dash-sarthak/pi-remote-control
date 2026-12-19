// The pairing screen, in PiChat's visual language (its pairing-view.js: centered
// logo, greeting, note line under it) with this project's pairing controls: the
// pasted pirc://pair link, the camera, and the shell's own secret.
import { pairWithBridge } from '@pirc/client';
import { el, logo } from './render.js';
import { pairNote } from './pairing.js';
import { onLink, takeLink } from './platform.js';
import { scanView } from './scan-view.js';

/**
 * Shows the pairing screen in `root` until a pairing succeeds, then calls
 * `onPaired` and empties `root`. A link pushed by the shell's deep link or
 * waiting from the scanner pairs by itself.
 *
 * @param {HTMLElement} root the app's mount point
 * @param {(paired: { bridgeUrl: string, secret: string, clientId: string }) => void} onPaired
 */
export const pairView = (root, onPaired) => {
  const note = el('p', 'pair-note', pairNote(null).text);
  const input = /** @type {HTMLInputElement} */ (document.createElement('input'));
  input.className = 'pair-link surface';
  input.type = 'text';
  input.placeholder = 'pirc://pair?bridge=…&code=…';
  input.autocomplete = 'off';
  input.spellcheck = false;
  const pairButton = el('button', 'pair-go surface', 'Pair');
  pairButton.type = 'button';
  const scanButton = el('button', 'pair-scan surface', 'Scan the QR code');
  scanButton.type = 'button';
  const busy = el('p', 'pair-note', '');
  busy.hidden = true;

  root.replaceChildren(
    el('header', 'app-header', el('div', 'heading', el('h1', 'title', 'Pi RC'))),
    el(
      'main',
      'home',
      el(
        'div',
        'home-center',
        logo(),
        el('div', 'greeting', 'Pair with your laptop'),
        note,
        input,
        el('div', 'pair-actions', pairButton, scanButton),
        busy,
      ),
    ),
  );
  input.focus();

  const setNote = (failure) => {
    const { text, error } = pairNote(failure);
    note.textContent = text;
    note.classList.toggle('error', error);
  };

  const pair = async (link) => {
    if (!link) {
      setNote('invalid_link');
      return;
    }
    busy.textContent = 'Pairing…';
    busy.hidden = false;
    try {
      const done = await pairWithBridge(link, {
        name: `shell ${shellBridge.deviceName()}`,
        fetch: platformFetch,
        getRandomValues: (bytes) => crypto.getRandomValues(bytes),
      });
      busy.hidden = true;
      shellBridge.log('pair redeemed');
      onPaired(done);
    } catch (error) {
      busy.hidden = true;
      const failure = /** @type {import('./pairing.js').PairFailure} */ (
        error?.code ?? 'unexpected_response'
      );
      shellBridge.log(`pair failed: ${failure}`);
      setNote(failure);
    }
  };

  pairButton.addEventListener('click', () => {
    void pair(input.value.trim());
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') pairButton.click();
  });
  scanButton.addEventListener('click', () => {
    void scanView(
      root,
      (link) => {
        input.value = link;
        void pair(link);
      },
      () => pairView(root, onPaired),
    );
  });

  // A link the shell pushed in (pirc:// deep link) pairs on its own, once — and
  // one offered later, while this screen is open, does too.
  onLink((link) => {
    input.value = link;
    void pair(link);
  });
  const offered = takeLink();
  if (offered) {
    input.value = offered;
    void pair(offered);
  }
};

/** The page's fetch, as @pirc/client's FetchLike. */
const platformFetch = (url, init) => fetch(url, init);
