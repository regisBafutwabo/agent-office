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
    assert.ok(existsSync(join(out, 'office.css')));
    assert.ok(existsSync(join(out, 'cities', 'sf.json')));
    assert.ok(existsSync(join(out, 'vendor', 'three.min.js')));
    assert.ok(existsSync(join(out, 'vendor', 'GLTFLoader.js')));
    assert.ok(existsSync(join(out, 'vendor', 'SkeletonUtils.js')));

    const html = readFileSync(join(out, 'index.html'), 'utf8');
    assert.match(html, /<meta name="agent-office-static" content="demo">/);
    assert.match(html, /href="office\.css"/);
    assert.match(html, /src="vendor\/three\.min\.js"/);
    assert.match(html, /src="js\/boot\.js"/);
    assert.doesNotMatch(html, /<(?:script|link)[^>]+(?:src|href)="\/(?:js|vendor|office\.css)/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
