import photon from '@silvia-odwyer/photon-node';

/**
 * A base64 PNG of the given size, a gradient so it does not compress to
 * nothing, for tests that need a real image.
 *
 * @param width - Pixels across.
 * @param height - Pixels down.
 */
export function pngOf(width: number, height: number): string {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      pixels[at] = (x * 255) / width;
      pixels[at + 1] = (y * 255) / height;
      pixels[at + 2] = ((x + y) * 7) % 256;
      pixels[at + 3] = 255;
    }
  }
  const image = new photon.PhotonImage(pixels, width, height);
  try {
    return Buffer.from(image.get_bytes()).toString('base64');
  } finally {
    image.free();
  }
}
