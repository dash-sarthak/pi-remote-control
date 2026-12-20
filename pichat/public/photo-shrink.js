import { PHOTO_JPEG_QUALITY, fitPhoto } from './photo-size.js'

/** Bytes per String.fromCharCode call: well under the engine's argument limit. */
const CHUNK = 0x8000

/**
 * Standard base64 of raw bytes, built in chunks so photo-sized buffers do
 * not overflow the call stack.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export const toBase64 = (bytes) => {
  let binary = ''
  for (let at = 0; at < bytes.length; at += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK))
  }
  return btoa(binary)
}

/**
 * Re-draw a photo at the standard size (photo-size.js) as JPEG on white,
 * which also drops its location and camera metadata. Runs in a worker or a
 * page: OffscreenCanvas where there is one, else a document canvas.
 *
 * @param {Blob} file
 * @returns {Promise<import('./conversation.js').WireImage | null>} null when the file does not decode
 */
export const shrinkPhoto = async (file) => {
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (bitmap === null) return null
  const { width, height } = fitPhoto(bitmap.width, bitmap.height)
  const offscreen = typeof OffscreenCanvas === 'function'
  const canvas = offscreen ? new OffscreenCanvas(width, height) : document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = /** @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} */ (
    canvas.getContext('2d')
  )
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const jpeg = offscreen
    ? await /** @type {OffscreenCanvas} */ (canvas).convertToBlob({
        type: 'image/jpeg',
        quality: PHOTO_JPEG_QUALITY,
      })
    : await new Promise((resolve) =>
        /** @type {HTMLCanvasElement} */ (canvas).toBlob(resolve, 'image/jpeg', PHOTO_JPEG_QUALITY),
      )
  if (jpeg === null) return null
  return { data: toBase64(new Uint8Array(await jpeg.arrayBuffer())), mimeType: 'image/jpeg' }
}
