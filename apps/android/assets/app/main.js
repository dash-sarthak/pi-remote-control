// The shell's smoke page: proves the ported client stack runs in this WebView.
// Pairing and the real UI arrive in their slices; every check here logs a marker
// that scripts/verify-on-device.sh asserts on the phone.
import { webSocketUrlWithSecret } from '@pirc/protocol';

const log = (line) => shellBridge.log(line);

document.getElementById('state').textContent = 'online';
shellBridge.ready('client-1');
log('modules ok');

// The pairing secret the page will hold: 32 random bytes, stored through the shell.
const hex = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
  byte.toString(16).padStart(2, '0'),
).join('');
shellBridge.putSecret(hex);
log(hex === shellBridge.getSecret() ? 'secret roundtrip ok' : 'secret MISMATCH');

// The browser WebSocket cannot send upgrade headers, so the client's OpenSocket
// adapter moves the bearer secret into the URL (protocol: WS_SECRET_PARAM).
const openSocket = (url, headers) => {
  const bearer = headers?.authorization ?? '';
  const withSecret = webSocketUrlWithSecret(url, bearer.replace(/^Bearer /, ''));
  log(withSecret.includes('secret=') ? 'ws url ok' : 'ws url WRONG');
  return new WebSocket(withSecret);
};

// No bridge address exists before pairing (the pairing slice brings it); until
// then the adapter is pointed at this server, which is plain HTTP and must refuse
// the upgrade. Refusal is the expected, asserted outcome.
const probe = openSocket(`ws://127.0.0.1:${location.port}/`, {
  authorization: `Bearer ${hex}`,
});
probe.onerror = () => log('socket refused as expected');

shellBridge.haptic('press');
log('haptic ok');
setTimeout(() => {
  const style = getComputedStyle(document.documentElement);
  log(
    'insets top=' +
      style.getPropertyValue('--shell-inset-top').trim() +
      ' bottom=' +
      style.getPropertyValue('--shell-inset-bottom').trim(),
  );
}, 400);
