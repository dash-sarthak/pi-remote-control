import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HISTORY_IMAGE_MAX_EDGE } from '@pirc/protocol';
import photon from '@silvia-odwyer/photon-node';
import { createHistoryImageShrinker } from '../../src/history/history-images.js';
import { pngOf } from '../support/images.js';

/** The width, height and type of a base64 image, decoded. */
function sizeOf(image: { data: string; mimeType: string }): {
  width: number;
  height: number;
  mimeType: string;
} {
  const decoded = photon.PhotonImage.new_from_byteslice(Buffer.from(image.data, 'base64'));
  try {
    return { width: decoded.get_width(), height: decoded.get_height(), mimeType: image.mimeType };
  } finally {
    decoded.free();
  }
}

function toolResult(content: unknown[]): Record<string, unknown> {
  return { role: 'toolResult', toolCallId: 'call_1', toolName: 'read', content, isError: false };
}

function userMessage(content: unknown): Record<string, unknown> {
  return { role: 'user', content, timestamp: 1_700_000_000_000 };
}

/** The image blocks of a shrunk message. */
function imagesOf(message: unknown): { data: string; mimeType: string }[] {
  const content = (message as { content: unknown[] }).content;
  return content.filter((block): block is { data: string; mimeType: string } => {
    const type = (block as { type?: unknown }).type;
    return type === 'image';
  });
}

describe('Given a transcript whose tool handed back a screenshot larger than a phone needs', () => {
  const big = { type: 'image', data: pngOf(2000, 1000), mimeType: 'image/png' };

  it('when the history is shrunk, then the image fits the phone edge as JPEG, its shape kept', () => {
    const shrink = createHistoryImageShrinker();
    const [message] = shrink([toolResult([{ type: 'text', text: 'Read image' }, big])]);
    const [image] = imagesOf(message);

    assert.deepEqual(sizeOf(image ?? { data: '', mimeType: '' }), {
      width: HISTORY_IMAGE_MAX_EDGE,
      height: HISTORY_IMAGE_MAX_EDGE / 2,
      mimeType: 'image/jpeg',
    });
    assert.ok((image?.data.length ?? 0) < big.data.length);
    assert.deepEqual((message as { content: unknown[] }).content[0], {
      type: 'text',
      text: 'Read image',
    });
  });

  it('when the same screenshot is in two results, then both come back shrunk alike', () => {
    const shrink = createHistoryImageShrinker();
    const [first, second] = shrink([toolResult([big]), toolResult([big])]);
    const [firstImage] = imagesOf(first);
    const [secondImage] = imagesOf(second);
    assert.ok(firstImage !== undefined && secondImage !== undefined);
    assert.equal(firstImage.data, secondImage.data);
    assert.notEqual(firstImage.data, big.data);
  });

  it('when the history is shrunk, then the messages given are left untouched', () => {
    const messages = [toolResult([big])];
    const before = structuredClone(messages);
    createHistoryImageShrinker()(messages);
    assert.deepEqual(messages, before);
  });
});

describe('Given a transcript whose user attached a photo larger than a phone needs', () => {
  const photo = { type: 'image', data: pngOf(2000, 1000), mimeType: 'image/png' };

  it('when the history is shrunk, then the photo fits the phone edge as JPEG, its shape kept', () => {
    const shrink = createHistoryImageShrinker();
    const [message] = shrink([userMessage([{ type: 'text', text: 'look at this' }, photo])]);
    const [image] = imagesOf(message);

    assert.deepEqual(sizeOf(image ?? { data: '', mimeType: '' }), {
      width: HISTORY_IMAGE_MAX_EDGE,
      height: HISTORY_IMAGE_MAX_EDGE / 2,
      mimeType: 'image/jpeg',
    });
    assert.ok((image?.data.length ?? 0) < photo.data.length);
    assert.deepEqual((message as { content: unknown[] }).content[0], {
      type: 'text',
      text: 'look at this',
    });
    assert.equal((message as { timestamp: unknown }).timestamp, 1_700_000_000_000);
  });

  it('when the history is shrunk, then the messages given are left untouched', () => {
    const messages = [userMessage([photo])];
    const before = structuredClone(messages);
    createHistoryImageShrinker()(messages);
    assert.deepEqual(messages, before);
  });
});

describe('Given images the phone should get exactly as they are', () => {
  it('when a tool image already fits the phone edge, then it is passed through unchanged', () => {
    const small = { type: 'image', data: pngOf(300, 200), mimeType: 'image/png' };
    const messages = [toolResult([small])];
    assert.deepEqual(createHistoryImageShrinker()(messages), messages);
  });

  it('when a user photo already fits the phone edge, then it is passed through unchanged', () => {
    const small = { type: 'image', data: pngOf(300, 200), mimeType: 'image/png' };
    const messages = [userMessage([{ type: 'text', text: 'look' }, small])];
    assert.deepEqual(createHistoryImageShrinker()(messages), messages);
  });

  it('when a tool image cannot be decoded, then it is passed through unchanged', () => {
    const broken = {
      type: 'image',
      data: Buffer.from('not a png').toString('base64'),
      mimeType: 'image/png',
    };
    const messages = [toolResult([broken])];
    assert.deepEqual(createHistoryImageShrinker()(messages), messages);
  });

  it('when messages carry no image blocks, then they are passed through unchanged', () => {
    const messages = [
      userMessage('typed text, as pi stores it'),
      userMessage([{ type: 'text', text: 'look' }]),
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
      toolResult([{ type: 'text', text: 'ok' }]),
      { role: 'system', content: 'rules' },
      'not even an object',
    ];
    assert.deepEqual(createHistoryImageShrinker()(messages), messages);
  });
});
