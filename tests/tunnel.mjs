// A stand-in for a Cloudflare Tunnel on this computer: HTTPS with a throwaway self-signed certificate, forwarded to
// the office over plain HTTP with Host and Origin as the browser sent them, WebSocket upgrades included. Like
// Cloudflare's edge, it says the visitor came over https (X-Forwarded-Proto, Cf-Visitor) and names the visitor's
// address (Cf-Connecting-IP; every device here has the same one), replacing what the browser sent. cloudflared does the same (docs/remote-access.md), so the office sees what it would see from a phone on the internet.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';

const CLOUDFLARE = { 'x-forwarded-proto': 'https', 'cf-visitor': '{"scheme":"https"}', 'cf-connecting-ip': '203.0.113.7' };

export async function tunnel(officePort, dir) {
  const key = path.join(dir, 'tunnel-key.pem'), cert = path.join(dir, 'tunnel-cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    const up = http.request({ host: '127.0.0.1', port: officePort, method: req.method, path: req.url, headers: { ...req.headers, ...CLOUDFLARE } }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  server.on('upgrade', (req, socket, head) => {
    const up = net.connect(officePort, '127.0.0.1', () => {
      let lines = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) if (!(req.rawHeaders[i].toLowerCase() in CLOUDFLARE)) lines += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      for (const [k, v] of Object.entries(CLOUDFLARE)) lines += `${k}: ${v}\r\n`;
      up.write(lines + '\r\n'); up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `https://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close(); } };
}
