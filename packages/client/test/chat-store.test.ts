import { describe, expect, it } from 'vitest';
import { ChatStore, MemoryStore, type StoredChat } from '../src/index.js';

function chat(id: string, text = `hello from ${id}`): StoredChat {
  return {
    id,
    messages: [
      { role: 'user', text: `question for ${id}` },
      { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' },
    ],
    mark: { count: 3, fingerprint: `fp-${id}`, wireCount: 2 },
    model: null,
    title: `Chat ${id}`,
    thinking: 'off',
  };
}

describe('Given chats saved on the phone', () => {
  it('when one is read back, then it is the chat as saved', async () => {
    const store = new ChatStore(new MemoryStore());
    await store.saveChat(chat('a'));
    expect(await store.chat('a')).toEqual(chat('a'));
    expect(await store.chat('never-saved')).toBeNull();
  });

  it('when the app starts again on the same storage, then the chats are still there', async () => {
    const storage = new MemoryStore();
    await new ChatStore(storage).saveChat(chat('a'));
    expect(await new ChatStore(storage).chat('a')).toEqual(chat('a'));
  });

  it('when more chats are saved than the store keeps, then the least recently saved ones are forgotten', async () => {
    let now = 0;
    const store = new ChatStore(new MemoryStore(), { chatLimit: 2, now: () => (now += 1) });
    await store.saveChat(chat('a'));
    await store.saveChat(chat('b'));
    await store.saveChat(chat('a'));
    await store.saveChat(chat('c'));
    expect(await store.chat('b')).toBeNull();
    expect(await store.chat('a')).not.toBeNull();
    expect(await store.chat('c')).not.toBeNull();
    expect(await store.search('hello from b')).toEqual([]);
  });

  it('when storage holds a chat written in another format, then it reads as not saved', async () => {
    const storage = new MemoryStore();
    await storage.put('chat:a', { version: 99, chat: { id: 'a' } });
    await storage.put('chat:b', 'garbage');
    const store = new ChatStore(storage);
    expect(await store.chat('a')).toBeNull();
    expect(await store.chat('b')).toBeNull();
  });
});

describe('Given text inside saved chats', () => {
  it('when searched, then chats whose messages contain the query match with a snippet around it, case ignored', async () => {
    const store = new ChatStore(new MemoryStore());
    await store.saveChat(chat('a', 'The build is red because a test times out on CI.'));
    await store.saveChat(chat('b', 'Nothing to see here.'));
    expect(await store.search('TIMES OUT')).toEqual([
      { id: 'a', snippet: 'The build is red because a test times out on CI.' },
    ]);
    expect(await store.search('   ')).toEqual([]);
  });

  it('when the match sits deep in a long reply, then the snippet is cut around it', async () => {
    const store = new ChatStore(new MemoryStore());
    const long = `${'word '.repeat(60)}the needle is here${' more'.repeat(60)}`;
    await store.saveChat(chat('a', long));
    const [hit] = await store.search('needle');
    expect(hit?.snippet.startsWith('…')).toBe(true);
    expect(hit?.snippet.endsWith('…')).toBe(true);
    expect(hit?.snippet).toContain('the needle is here');
    expect(hit?.snippet.length).toBeLessThan(140);
  });

  it('when a saved chat is saved again with new text, then search finds the new text', async () => {
    const storage = new MemoryStore();
    const store = new ChatStore(storage);
    await store.saveChat(chat('a', 'old words'));
    expect(await store.search('old words')).toHaveLength(1);
    await store.saveChat(chat('a', 'new words'));
    expect(await store.search('old words')).toEqual([]);
    expect(await new ChatStore(storage).search('new words')).toHaveLength(1);
  });
});

describe('Given the lists the app shows', () => {
  it('when the recents and workspaces are saved, then they read back as saved, and as null before', async () => {
    const store = new ChatStore(new MemoryStore());
    expect(await store.recents()).toBeNull();
    expect(await store.workspaces()).toBeNull();
    const recents = [{ id: 'a', title: 'Chat a', modified: 5, cwd: '/w' }];
    const workspaces = { home: null, defaultPath: '/w', workspaces: ['/w'] };
    await store.saveRecents(recents);
    await store.saveWorkspaces(workspaces);
    expect(await store.recents()).toEqual(recents);
    expect(await store.workspaces()).toEqual(workspaces);
  });
});
