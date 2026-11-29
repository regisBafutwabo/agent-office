import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPages } from '../scripts/build-pages.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4',
};

// Serve the static GitHub Pages build under /agent-office/, the way GitHub serves it, so subpath links are tested.
export async function withStaticSite(fn) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-office-static-'));
  buildPages(out);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!url.pathname.startsWith('/agent-office/')) { res.writeHead(404); res.end(); return; }
    let rel = url.pathname.slice('/agent-office/'.length);
    if (!rel || rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(out, rel);
    if (!file.startsWith(out + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}/agent-office/`);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(out, { recursive: true, force: true });
  }
}
