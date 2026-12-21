import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatStore, MemoryStore, type StoredChat } from '../../src/index.js';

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
    assert.deepEqual(await store.chat('a'), chat('a'));
    assert.equal(await store.chat('never-saved'), null);
  });

  it('when the app starts again on the same storage, then the chats are still there', async () => {
    const storage = new MemoryStore();
    await new ChatStore(storage).saveChat(chat('a'));
    assert.deepEqual(await new ChatStore(storage).chat('a'), chat('a'));
  });

  it('when more chats are saved than the store keeps, then the least recently saved ones are forgotten', async () => {
    let now = 0;
    const store = new ChatStore(new MemoryStore(), { chatLimit: 2, now: () => (now += 1) });
    await store.saveChat(chat('a'));
    await store.saveChat(chat('b'));
    await store.saveChat(chat('a'));
    await store.saveChat(chat('c'));
    assert.equal(await store.chat('b'), null);
    assert.notEqual(await store.chat('a'), null);
    assert.notEqual(await store.chat('c'), null);
    assert.deepEqual(await store.search('hello from b'), []);
  });

  it('when storage holds a chat written in another format, then it reads as not saved', async () => {
    const storage = new MemoryStore();
    await storage.put('chat:a', { version: 99, chat: { id: 'a' } });
    await storage.put('chat:b', 'garbage');
    const store = new ChatStore(storage);
    assert.equal(await store.chat('a'), null);
    assert.equal(await store.chat('b'), null);
  });
});

describe('Given text inside saved chats', () => {
  it('when searched, then chats whose messages contain the query match with a snippet around it, case ignored', async () => {
    const store = new ChatStore(new MemoryStore());
    await store.saveChat(chat('a', 'The build is red because a test times out on CI.'));
    await store.saveChat(chat('b', 'Nothing to see here.'));
    assert.deepEqual(await store.search('TIMES OUT'), [
      { id: 'a', snippet: 'The build is red because a test times out on CI.' },
    ]);
    assert.deepEqual(await store.search('   '), []);
  });

  it('when the match sits deep in a long reply, then the snippet is cut around it', async () => {
    const store = new ChatStore(new MemoryStore());
    const long = `${'word '.repeat(60)}the needle is here${' more'.repeat(60)}`;
    await store.saveChat(chat('a', long));
    const [hit] = await store.search('needle');
    assert.ok(hit !== undefined);
    assert.ok(hit.snippet.startsWith('…'));
    assert.ok(hit.snippet.endsWith('…'));
    assert.ok(hit.snippet.includes('the needle is here'));
    assert.ok(hit.snippet.length < 140);
  });

  it('when a saved chat is saved again with new text, then search finds the new text', async () => {
    const storage = new MemoryStore();
    const store = new ChatStore(storage);
    await store.saveChat(chat('a', 'old words'));
    assert.equal((await store.search('old words')).length, 1);
    await store.saveChat(chat('a', 'new words'));
    assert.deepEqual(await store.search('old words'), []);
    assert.equal((await new ChatStore(storage).search('new words')).length, 1);
  });
});

describe('Given the lists the app shows', () => {
  it('when the recents and workspaces are saved, then they read back as saved, and as null before', async () => {
    const store = new ChatStore(new MemoryStore());
    assert.equal(await store.recents(), null);
    assert.equal(await store.workspaces(), null);
    const recents = [{ id: 'a', title: 'Chat a', modified: 5, cwd: '/w' }];
    const workspaces = { home: null, defaultPath: '/w', workspaces: ['/w'] };
    await store.saveRecents(recents);
    await store.saveWorkspaces(workspaces);
    assert.deepEqual(await store.recents(), recents);
    assert.deepEqual(await store.workspaces(), workspaces);
  });
});
