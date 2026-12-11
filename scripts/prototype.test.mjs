import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// The pages in prototype/ load three.js from a CDN. With an integrity hash the browser refuses a file that the CDN
// changed, so a script tag from another site without one is an error.
test('each script that a prototype page loads from another site names its hash', () => {
  const dir = new URL('../prototype/', import.meta.url);
  const pages = readdirSync(dir).filter(f => f.endsWith('.html'));
  assert.ok(pages.length >= 1);
  let remote = 0;
  for (const page of pages) {
    const tags = readFileSync(new URL(page, dir), 'utf8').split(/<script\b/i).slice(1).map(s => s.slice(0, s.indexOf('>')));
    for (const tag of tags.filter(t => /\bsrc=["']?(https?:)?\/\//i.test(t))) {
      remote++;
      assert.match(tag, /\bintegrity=["']sha(256|384|512)-[A-Za-z0-9+/=]+["']/, `${page}: <script${tag}> needs integrity="sha384-…"`);
      assert.match(tag, /\bcrossorigin=["']anonymous["']/, `${page}: <script${tag}> needs crossorigin="anonymous"`);
    }
  }
  assert.ok(remote >= 1, 'the check found the CDN script');
});
