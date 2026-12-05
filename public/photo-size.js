/**
 * The standard size photos are sent at, settled once by measurement
 * (2026-12-05, synthetic screenshot + document photo, GLM-5.3-Flash and
 * GLM-5.4): 1568 px on the longest edge was the smallest size at which
 * every planted code, amount and fine-print line was read exactly; 1280
 * started dropping rows. Tokens grow with pixels (~1 per 28×28 patch).
 * At quality 0.8 with cheap scaling GLM misread a 7 as a Z, so encoding
 * stays at 0.9 with high-quality smoothing.
 */
export const PHOTO_LONGEST_EDGE = 1568
export const PHOTO_JPEG_QUALITY = 0.9
export const MAX_PHOTOS = 10

/**
 * The size a photo is sent at: scaled down so its longest edge is at most
 * PHOTO_LONGEST_EDGE, aspect kept, never enlarged, never below 1 px.
 *
 * @param {number} width original width in px
 * @param {number} height original height in px
 * @returns {{ width: number, height: number }}
 */
export const fitPhoto = (width, height) => {
  const scale = Math.min(1, PHOTO_LONGEST_EDGE / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}
