import { crc32, deflateSync, inflateSync } from 'node:zlib'

/**
 * Just enough PNG for comparing screenshots, with no dependencies: decode
 * 8-bit RGB or RGBA, non-interlaced (what Firefox writes), encode RGBA,
 * and diff two images pixel by pixel.
 *
 * @typedef {{ width: number, height: number, rgba: Uint8Array }} Image
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * @param {number} a
 * @param {number} b
 * @param {number} c
 * @returns {number} the Paeth predictor of the three neighbours
 */
const paeth = (a, b, c) => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

/**
 * @param {Buffer} file a PNG file's bytes
 * @returns {Image}
 * @throws on anything but 8-bit RGB/RGBA non-interlaced PNG
 */
export const decodePng = (file) => {
  if (!file.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG')
  let offset = 8
  let width = 0
  let height = 0
  let channels = 0
  /** @type {Buffer[]} */
  const data = []
  while (offset < file.length) {
    const length = file.readUInt32BE(offset)
    const type = file.toString('ascii', offset + 4, offset + 8)
    const body = file.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      const [depth, color, , , interlace] = [body[8], body[9], body[10], body[11], body[12]]
      if (depth !== 8 || interlace !== 0 || (color !== 2 && color !== 6)) {
        throw new Error(`unsupported PNG: depth ${depth}, color ${color}, interlace ${interlace}`)
      }
      channels = color === 6 ? 4 : 3
    }
    if (type === 'IDAT') data.push(body)
    offset += 12 + length
  }
  const raw = inflateSync(Buffer.concat(data))
  const stride = width * channels
  const pixels = new Uint8Array(height * stride)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x += 1) {
      const value = raw[y * (stride + 1) + 1 + x] ?? 0
      const left = x >= channels ? (pixels[y * stride + x - channels] ?? 0) : 0
      const up = y > 0 ? (pixels[(y - 1) * stride + x] ?? 0) : 0
      const upLeft = y > 0 && x >= channels ? (pixels[(y - 1) * stride + x - channels] ?? 0) : 0
      const predicted =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? Math.floor((left + up) / 2)
              : filter === 4
                ? paeth(left, up, upLeft)
                : 0
      pixels[y * stride + x] = (value + predicted) & 0xff
    }
  }
  if (channels === 4) return { width, height, rgba: pixels }
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = pixels[i * 3] ?? 0
    rgba[i * 4 + 1] = pixels[i * 3 + 1] ?? 0
    rgba[i * 4 + 2] = pixels[i * 3 + 2] ?? 0
    rgba[i * 4 + 3] = 255
  }
  return { width, height, rgba }
}

/**
 * @param {string} type
 * @param {Buffer} body
 * @returns {Buffer}
 */
const chunk = (type, body) => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0)
  return Buffer.concat([head, body, crc])
}

/**
 * @param {Image} image
 * @returns {Buffer} an RGBA PNG file
 */
export const encodePng = ({ width, height, rgba }) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  const raw = Buffer.alloc(height * (width * 4 + 1))
  for (let y = 0; y < height; y += 1) {
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  }
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * Compares two images of one size. The diff image shows every differing
 * pixel in red over a faded copy of `expected`.
 *
 * @param {Image} expected
 * @param {Image} actual
 * @returns {{ differing: number, total: number, diff: Image }}
 * @throws when the sizes differ
 */
export const diffImages = (expected, actual) => {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    throw new Error(
      `sizes differ: ${expected.width}×${expected.height} and ${actual.width}×${actual.height}`,
    )
  }
  const total = expected.width * expected.height
  const rgba = new Uint8Array(total * 4)
  let differing = 0
  for (let i = 0; i < total; i += 1) {
    const at = i * 4
    const same =
      expected.rgba[at] === actual.rgba[at] &&
      expected.rgba[at + 1] === actual.rgba[at + 1] &&
      expected.rgba[at + 2] === actual.rgba[at + 2] &&
      expected.rgba[at + 3] === actual.rgba[at + 3]
    if (same) {
      const grey = Math.round(
        ((expected.rgba[at] ?? 0) + (expected.rgba[at + 1] ?? 0) + (expected.rgba[at + 2] ?? 0)) / 6,
      )
      rgba.set([grey, grey, grey, 255], at)
    } else {
      differing += 1
      rgba.set([255, 0, 64, 255], at)
    }
  }
  return { differing, total, diff: { width: expected.width, height: expected.height, rgba } }
}
