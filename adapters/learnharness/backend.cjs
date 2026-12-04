const { readFile } = require('node:fs/promises');
const { homedir } = require('node:os');
const { join, resolve } = require('node:path');

const events = { 'turn-started': 'UserPromptSubmit', 'turn-settled': 'Stop' };
const support = {
  darwin: 'Library/Application Support/Agent Office',
  win32: 'AppData/Roaming/Agent Office',
};

async function report(payload) {
  const data = process.env.AGENT_OFFICE_DATA || join(homedir(), support[process.platform] || '.config/agent-office');
  try {
    const key = await readFile(join(data, 'hook-token'), 'utf8');
    const token = /^X-Agent-Office-Token:\s*([0-9a-f]{64})\s*$/i.exec(key)?.[1];
    if (!token) return;
    const port = Number(process.env.AGENT_OFFICE_PORT || 4747);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    await fetch(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(1000),
      headers: {
        'Content-Type': 'application/json',
        'X-Agent-Office-Token': token,
        'X-Agent-Office-Agent': 'learnharness',
        'X-Agent-Office-App': 'com.learnharness.LearnHarness',
        'X-Agent-Office-Entrypoint': 'desktop',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    // A closed office or a missing key must never affect the LearnHarness turn.
  }
}

exports.activate = ({ directory, events: source }) => {
  // LearnHarness chats have no checkout. Group them by the app's data location.
  const cwd = resolve(directory, '../../../..');
  const pending = new Map();
  return source.on(({ type, chatId }) => {
    if (!Object.hasOwn(events, type) || typeof chatId !== 'string' || !chatId) return;
    const payload = { hook_event_name: events[type], session_id: chatId, cwd };
    // A fast reply can settle before the first POST returns. Keep each chat in order.
    const sent = (pending.get(chatId) || Promise.resolve()).then(() => report(payload));
    pending.set(chatId, sent);
    return sent.finally(() => {
      if (pending.get(chatId) === sent) pending.delete(chatId);
    });
  });
};
