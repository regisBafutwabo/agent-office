import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import backend from '../adapters/learnharness/backend.cjs';

test('the LearnHarness plugin reports ordered turn events with only session metadata', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-learnharness-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = 'ab'.repeat(32);
  const tokenFile = path.join(dir, 'hook-token');
  writeFileSync(tokenFile, `X-Agent-Office-Token: ${key}\n`);
  const received = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
    res.writeHead(204).end();
  }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  process.env.AGENT_OFFICE_DATA = dir;
  process.env.AGENT_OFFICE_PORT = String(server.address().port);

  let onEvent;
  const directory = path.join(dir, 'LearnHarness/data/plugins/agent-office/dist');
  const unsubscribe = backend.activate({ directory, events: { on(listener) { onEvent = listener; return () => { onEvent = undefined; }; } } });
  await Promise.all([
    onEvent({ type: 'turn-started', chatId: 'chat_one', prompt: 'private' }),
    onEvent({ type: 'turn-settled', chatId: 'chat_one', response: 'private' }),
    onEvent({ type: 'chats-changed' }),
    onEvent({ type: 'turn-started' }),
  ]);
  rmSync(tokenFile);
  await onEvent({ type: 'turn-started', chatId: 'chat_two' });
  unsubscribe();
  assert.equal(onEvent, undefined);
  assert.deepEqual(received.map(({ url, headers, body }) => [url, headers['x-agent-office-token'], headers['x-agent-office-agent'], headers['x-agent-office-app'], body]), [
    ['/hook', key, 'learnharness', 'com.learnharness.LearnHarness', { hook_event_name: 'UserPromptSubmit', session_id: 'chat_one', cwd: path.join(dir, 'LearnHarness') }],
    ['/hook', key, 'learnharness', 'com.learnharness.LearnHarness', { hook_event_name: 'Stop', session_id: 'chat_one', cwd: path.join(dir, 'LearnHarness') }],
  ]);
});
