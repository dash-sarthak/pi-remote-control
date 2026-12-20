import { HISTORY_IMAGE_MAX_EDGE } from '@pirc/protocol';
import photon from '@silvia-odwyer/photon-node';
import { describe, expect, it } from 'vitest';
import { createHistoryImageShrinker } from '../src/history/history-images.js';
import { pngOf } from './support/images.js';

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

describe('Given a transcript whose tool handed back a screenshot larger than a phone needs', () => {
  const big = { type: 'image', data: pngOf(2000, 1000), mimeType: 'image/png' };

  it('when the history is shrunk, then the image fits the phone edge as JPEG, its shape kept', () => {
    const shrink = createHistoryImageShrinker();
    const [message] = shrink([toolResult([{ type: 'text', text: 'Read image' }, big])]) as [
      { content: [unknown, { data: string; mimeType: string }] },
    ];

    expect(sizeOf(message.content[1])).toEqual({
      width: HISTORY_IMAGE_MAX_EDGE,
      height: HISTORY_IMAGE_MAX_EDGE / 2,
      mimeType: 'image/jpeg',
    });
    expect(message.content[1].data.length).toBeLessThan(big.data.length);
    expect(message.content[0]).toEqual({ type: 'text', text: 'Read image' });
  });

  it('when the same screenshot is in two results, then both come back shrunk alike', () => {
    const shrink = createHistoryImageShrinker();
    const [first, second] = shrink([toolResult([big]), toolResult([big])]) as {
      content: [{ data: string }];
    }[];
    expect(first?.content[0].data).toBe(second?.content[0].data);
    expect(first?.content[0].data).not.toBe(big.data);
  });

  it('when the history is shrunk, then the messages given are left untouched', () => {
    const messages = [toolResult([big])];
    const before = structuredClone(messages);
    createHistoryImageShrinker()(messages);
    expect(messages).toEqual(before);
  });
});

describe('Given images the phone should get exactly as they are', () => {
  it('when a tool image already fits the phone edge, then it is passed through unchanged', () => {
    const small = { type: 'image', data: pngOf(300, 200), mimeType: 'image/png' };
    const messages = [toolResult([small])];
    expect(createHistoryImageShrinker()(messages)).toEqual(messages);
  });

  it("when the user attached a large photo, then the user's photo is passed through unchanged", () => {
    const photo = { type: 'image', data: pngOf(2000, 1000), mimeType: 'image/png' };
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'look' }, photo] }];
    expect(createHistoryImageShrinker()(messages)).toEqual(messages);
  });

  it('when a tool image cannot be decoded, then it is passed through unchanged', () => {
    const broken = {
      type: 'image',
      data: Buffer.from('not a png').toString('base64'),
      mimeType: 'image/png',
    };
    const messages = [toolResult([broken])];
    expect(createHistoryImageShrinker()(messages)).toEqual(messages);
  });

  it('when messages are not tool results with images, then they are passed through unchanged', () => {
    const messages = [
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
      toolResult([{ type: 'text', text: 'ok' }]),
      { role: 'system', content: 'rules' },
      'not even an object',
    ];
    expect(createHistoryImageShrinker()(messages)).toEqual(messages);
  });
});
