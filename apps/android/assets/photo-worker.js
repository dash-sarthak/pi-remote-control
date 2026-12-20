import { shrinkPhoto } from './photo-shrink.js'

/**
 * Shrinks picked photos off the page's main thread, so the composer stays
 * responsive. Takes `{ key, file }`, answers `{ key, image }` with image
 * null when the file does not decode. Photos are processed one at a time,
 * in the order sent, so only one full-size decode is held in memory.
 */
let queue = Promise.resolve()

self.addEventListener('message', (event) => {
  const { key, file } = /** @type {{ key: string, file: Blob }} */ (event.data)
  queue = queue.then(async () => {
    const image = await shrinkPhoto(file).catch(() => null)
    self.postMessage({ key, image })
  })
})
