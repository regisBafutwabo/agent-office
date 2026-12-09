import assert from 'node:assert/strict';
import test from 'node:test';
import { appIcon } from './focus.js';

test('app icons found are kept, and only the last 64 apps that are not installed are remembered', async () => {
  let calls = 0;
  const look = async bundle => { calls++; return bundle === 'test.found.app' ? Buffer.from('png') : null; };
  assert.deepEqual(await appIcon('test.found.app', look), Buffer.from('png'));
  for (let i = 0; i < 100; i++) assert.equal(await appIcon(`test.missing.app${i}`, look), null);
  calls = 0;
  assert.deepEqual(await appIcon('test.found.app', look), Buffer.from('png'));
  assert.equal(calls, 0, 'an icon found is kept');
  assert.equal(await appIcon('test.missing.app99', look), null);
  assert.equal(calls, 0, 'a recent miss is remembered');
  assert.equal(await appIcon('test.missing.app0', look), null);
  assert.equal(calls, 1, 'an old miss was forgotten, so the cache stays small');
  assert.equal(await appIcon('../../etc/passwd', look), null);
  assert.equal(calls, 1, 'only app ids reach the lookup');
});

test('an icon lookup that fails is a miss, and does not stop the office', async () => {
  const failed = appIcon('test.broken.app', () => Promise.reject(new Error('no temp folder')));
  await assert.rejects(failed);
  await new Promise(r => setImmediate(r));                              // an unhandled rejection would fail this test file
});

