#!/usr/bin/env node
// Build the static GitHub Pages bundle: the landing page at / and the office, in demo mode, at /demo/.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function buildPages(outDir = join(ROOT, 'dist', 'pages')) {
  const webDir = join(ROOT, 'web');
  const threeDir = join(ROOT, 'node_modules', 'three');

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(join(ROOT, 'site'), outDir, { recursive: true });
  cpSync(join(ROOT, 'desktop', 'src-tauri', 'icons', '128x128@2x.png'), join(outDir, 'media', 'icon.png'));

  const demoDir = join(outDir, 'demo');
  cpSync(webDir, demoDir, { recursive: true });
  const vendorDir = join(demoDir, 'vendor');
  mkdirSync(vendorDir, { recursive: true });
  cpSync(join(threeDir, 'build', 'three.min.js'), join(vendorDir, 'three.min.js'));
  cpSync(join(threeDir, 'examples', 'js', 'loaders', 'GLTFLoader.js'), join(vendorDir, 'GLTFLoader.js'));
  cpSync(join(threeDir, 'examples', 'js', 'utils', 'SkeletonUtils.js'), join(vendorDir, 'SkeletonUtils.js'));

  const indexPath = join(demoDir, 'index.html');
  let html = readFileSync(indexPath, 'utf8');
  html = html
    .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="agent-office-static" content="demo">')
    .replace('<title>Agent Office</title>', '<title>Agent Office · Live Demo</title>');
  writeFileSync(indexPath, html);
  writeFileSync(join(outDir, '.nojekyll'), '');
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] ? resolve(process.argv[2]) : undefined;
  const built = buildPages(target);
  console.log(`Built static demo at ${built}`);
}
