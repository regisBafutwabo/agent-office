import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildPages } from './build-pages.mjs';

test('buildPages creates a self-contained static demo bundle with relative paths', () => {
  const out = mkdtempSync(join(tmpdir(), 'agent-office-pages-'));
  try {
    buildPages(out);
    assert.ok(existsSync(join(out, '.nojekyll')));
    assert.ok(existsSync(join(out, 'demo', 'office.css')));
    assert.ok(existsSync(join(out, 'demo', 'cities', 'sf.json')));
    assert.ok(existsSync(join(out, 'demo', 'vendor', 'three.min.js')));
    assert.ok(existsSync(join(out, 'demo', 'vendor', 'GLTFLoader.js')));
    assert.ok(existsSync(join(out, 'demo', 'vendor', 'SkeletonUtils.js')));

    for (const f of ['index.html', 'site.css', 'site.js', 'media/icon.png', 'media/intern.mp4', 'media/intern.webm']) assert.ok(existsSync(join(out, f)), f);
    // Every local file the landing page names is in the bundle.
    const landing = readFileSync(join(out, 'index.html'), 'utf8');
    for (const [, ref] of landing.matchAll(/(?:src|href|poster|content)="((?:media\/|site\.)[^"]+)"/g)) assert.ok(existsSync(join(out, ref)), ref);
    assert.doesNotMatch(landing, /agent-office-static/);

    const html = readFileSync(join(out, 'demo', 'index.html'), 'utf8');
    assert.match(html, /<meta name="agent-office-static" content="demo">/);
    assert.match(html, /href="office\.css"/);
    assert.match(html, /src="vendor\/three\.min\.js"/);
    assert.match(html, /src="js\/boot\.js"/);
    assert.doesNotMatch(html, /<(?:script|link)[^>]+(?:src|href)="\/(?:js|vendor|office\.css)/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
