// The QR scanner: the phone's camera in a full-screen video, jsQR reading every
// frame, resolving with the first pairing link it sees. Cancel returns to the
// pairing screen.
import { el } from './render.js';

/** The vendored scanner (jsQR 1.4.0, UMD), loaded as a classic script before the app module. */
const jsQR =
  /** @type {(data: Uint8ClampedArray, w: number, h: number, opts?: object) => { data: string } | null} */ (
    window.jsQR
  );

/**
 * @param {HTMLElement} root the app's mount point
 * @param {(link: string) => void} onLink called once with the scanned text
 * @param {() => void} onCancel returns to the previous screen
 */
export const scanView = (root, onLink, onCancel) => {
  const video = /** @type {HTMLVideoElement} */ (document.createElement('video'));
  video.setAttribute('playsinline', 'true');
  const canvas = /** @type {HTMLCanvasElement} */ (document.createElement('canvas'));
  const cancel = el('button', 'scan-cancel surface', 'Cancel');
  cancel.type = 'button';
  const note = el('p', 'pair-note', 'Point the camera at the QR code the laptop prints.');
  root.replaceChildren(
    el('header', 'app-header', el('div', 'heading', el('h1', 'title', 'Scan'))),
    el('main', 'scan', video, note, cancel),
  );

  const stream = navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment' },
    audio: false,
  });
  let stop = false;

  cancel.addEventListener('click', () => {
    stop = true;
    onCancel();
  });

  void stream.then(
    (camera) => {
      video.srcObject = camera;
      void video.play();
      const tick = () => {
        if (stop || !video.videoWidth) {
          if (!stop) requestAnimationFrame(tick);
          return;
        }
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (context) {
          context.drawImage(video, 0, 0);
          const found = jsQR(
            context.getImageData(0, 0, canvas.width, canvas.height).data,
            canvas.width,
            canvas.height,
            {
              inversionAttempts: 'dontInvert',
            },
          );
          if (found?.data) {
            stop = true;
            camera.getTracks().forEach((track) => track.stop());
            onLink(found.data);
            return;
          }
        }
        if (!stop) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    () => {
      note.textContent =
        'The camera did not open. Allow the camera for Pi RC, or paste the link instead.';
    },
  );
};
