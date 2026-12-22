import { createHash } from 'node:crypto';
import { HISTORY_IMAGE_MAX_EDGE } from '@pirc/protocol';
import photon from '@silvia-odwyer/photon-node';

/** JPEG quality of a shrunk image: screenshots stay legible at a fraction of their PNG size. */
const JPEG_QUALITY = 80;

/**
 * The roles whose image blocks are shrunk: the user's own photos and the
 * images a tool handed back. Every other role's content is left as it is.
 */
const IMAGE_ROLES: ReadonlySet<string> = new Set(['user', 'toolResult']);

/** How many shrunk images are remembered, so a reopened chat does not decode them again. */
const CACHE_LIMIT = 64;

/** An image block as pi stores it in a message's content. */
interface ImageBlock {
  readonly type: 'image';
  readonly data: string;
  readonly mimeType: string;
}

/**
 * Shrinks the images of a transcript for the phone: see
 * {@link createHistoryImageShrinker}.
 */
export type HistoryImageShrinker = (messages: readonly unknown[]) => unknown[];

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isImageBlock(value: unknown): value is ImageBlock {
  return (
    isRecord(value) &&
    value.type === 'image' &&
    typeof value.data === 'string' &&
    typeof value.mimeType === 'string'
  );
}

/**
 * The image scaled to fit {@link HISTORY_IMAGE_MAX_EDGE} as JPEG, or `null`
 * when it already fits, cannot be decoded, or would not get smaller.
 */
function shrunk(image: ImageBlock): { data: string; mimeType: string } | null {
  let decoded: photon.PhotonImage;
  try {
    decoded = photon.PhotonImage.new_from_byteslice(Buffer.from(image.data, 'base64'));
  } catch {
    return null;
  }
  try {
    const width = decoded.get_width();
    const height = decoded.get_height();
    const scale = HISTORY_IMAGE_MAX_EDGE / Math.max(width, height);
    if (scale >= 1) return null;
    const resized = photon.resize(
      decoded,
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
      photon.SamplingFilter.Lanczos3,
    );
    try {
      const data = Buffer.from(resized.get_bytes_jpeg(JPEG_QUALITY)).toString('base64');
      return data.length < image.data.length ? { data, mimeType: 'image/jpeg' } : null;
    } finally {
      resized.free();
    }
  } finally {
    decoded.free();
  }
}

/**
 * Makes the function `get_history` answers with: it copies a transcript
 * (pi's `get_messages` list) and replaces each image larger than
 * {@link HISTORY_IMAGE_MAX_EDGE} with a JPEG scaled to fit it, aspect kept,
 * wherever a message carries image blocks: the user's own photos and the
 * screenshots a tool handed back. Everything else passes through unchanged:
 * images that already fit or would not shrink, images that cannot be
 * decoded, a user message that is only text, and every other field and
 * message. The input is never modified.
 *
 * Shrinking an image takes a few hundred milliseconds on the bridge's thread,
 * so results are remembered by content (the last {@link CACHE_LIMIT}): a
 * chat's images are shrunk once, not on every open.
 */
export function createHistoryImageShrinker(): HistoryImageShrinker {
  const cache = new Map<string, { data: string; mimeType: string } | null>();

  const shrinkImage = (image: ImageBlock): ImageBlock => {
    const key = createHash('sha256').update(image.data).digest('base64');
    let result = cache.get(key);
    if (result === undefined) {
      result = shrunk(image);
      cache.set(key, result);
      if (cache.size > CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    }
    return result === null ? image : { ...image, ...result };
  };

  const shrinkMessage = (message: unknown): unknown => {
    if (
      !isRecord(message) ||
      typeof message.role !== 'string' ||
      !IMAGE_ROLES.has(message.role) ||
      !Array.isArray(message.content)
    ) {
      return message;
    }
    if (!message.content.some(isImageBlock)) return message;
    return {
      ...message,
      content: message.content.map((block: unknown) =>
        isImageBlock(block) ? shrinkImage(block) : block,
      ),
    };
  };

  return (messages) => messages.map(shrinkMessage);
}
