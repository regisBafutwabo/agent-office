#!/usr/bin/env node
// Build the static GitHub Pages bundle: the landing page at / and the office, in demo mode, at /demo/.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_SITE_BASE = 'https://agentofficeapp.vercel.app';

const OG_IMAGE = {
  path: 'media/og.jpg',
  width: 1200,
  height: 630,
  alt: 'Agent Office: a coding agent calls in a subagent in the 3D office',
};

/** Head tags crawlers need: absolute URLs, canonical page, Open Graph and Twitter large-image card. */
export function socialMetaBlock({
  siteBase = DEFAULT_SITE_BASE,
  pagePath,
  title,
  description,
  imagePath = OG_IMAGE.path,
  imageWidth = OG_IMAGE.width,
  imageHeight = OG_IMAGE.height,
  imageAlt = OG_IMAGE.alt,
}) {
  const base = siteBase.replace(/\/$/, '');
  const pageUrl = `${base}${pagePath.startsWith('/') ? pagePath : `/${pagePath}`}`;
  const imageUrl = `${base}/${imagePath.replace(/^\//, '')}`;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return [
    `<link rel="canonical" href="${pageUrl}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${pageUrl}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:image" content="${imageUrl}">`,
    `<meta property="og:image:width" content="${imageWidth}">`,
    `<meta property="og:image:height" content="${imageHeight}">`,
    `<meta property="og:image:alt" content="${esc(imageAlt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(description)}">`,
    `<meta name="twitter:image" content="${imageUrl}">`,
  ].join('\n');
}

export function applySocialMeta(html, opts) {
  let out = html
    .replace(/<meta property="og:[^"]*"[^>]*>\n?/g, '')
    .replace(/<meta name="twitter:[^"]*"[^>]*>\n?/g, '')
    .replace(/<link rel="canonical"[^>]*>\n?/g, '');
  const block = socialMetaBlock(opts);
  if (!out.includes('<meta name="description"')) {
    throw new Error('applySocialMeta: expected a meta description tag');
  }
  return out.replace(/(<meta name="description"[^>]*>)/, `$1\n${block}`);
}

export function buildPages(outDir = join(ROOT, 'dist', 'pages'), siteBase = process.env.SITE_BASE || DEFAULT_SITE_BASE) {
  const webDir = join(ROOT, 'web');
  const threeDir = join(ROOT, 'node_modules', 'three');

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(join(ROOT, 'site'), outDir, { recursive: true });
  cpSync(join(ROOT, 'desktop', 'src-tauri', 'icons', '128x128@2x.png'), join(outDir, 'media', 'icon.png'));

  const landingDesc =
    'Agent Office turns every session in Claude Code, Codex, Cursor, Antigravity and T3 Code into a teammate in a 3D office. See who is working, who is stuck and who needs you.';
  let landingHtml = readFileSync(join(outDir, 'index.html'), 'utf8');
  landingHtml = applySocialMeta(landingHtml, {
    siteBase,
    pagePath: '/',
    title: 'Agent Office',
    description:
      'A 3D command center for your coding agents. Free and open source, runs on your Mac.',
  });
  writeFileSync(join(outDir, 'index.html'), landingHtml);

  const demoDir = join(outDir, 'demo');
  cpSync(webDir, demoDir, { recursive: true });
  cpSync(join(ROOT, 'desktop', 'src-tauri', 'icons', 'icon.ico'), join(demoDir, 'favicon.ico'));
  const vendorDir = join(demoDir, 'vendor');
  mkdirSync(vendorDir, { recursive: true });
  cpSync(join(threeDir, 'build', 'three.min.js'), join(vendorDir, 'three.min.js'));
  cpSync(join(threeDir, 'examples', 'js', 'loaders', 'GLTFLoader.js'), join(vendorDir, 'GLTFLoader.js'));
  cpSync(join(threeDir, 'examples', 'js', 'utils', 'SkeletonUtils.js'), join(vendorDir, 'SkeletonUtils.js'));

  const indexPath = join(demoDir, 'index.html');
  let html = readFileSync(indexPath, 'utf8');
  html = html
    .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="agent-office-static" content="demo">')
    .replace('<title>Agent Office</title>', '<title>Agent Office · Live Demo</title>')
    .replace(
      '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
      '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n<meta name="description" content="Try the Agent Office 3D command center in your browser. No install required.">'
    )
    .replace('<link rel="stylesheet" href="office.css">', '<link rel="icon" href="favicon.ico">\n<link rel="stylesheet" href="office.css">');
  html = applySocialMeta(html, {
    siteBase,
    pagePath: '/demo/',
    title: 'Agent Office · Live Demo',
    description: 'Try the Agent Office 3D command center in your browser. No install required.',
  });
  writeFileSync(indexPath, html);
  writeFileSync(join(outDir, '.nojekyll'), '');
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] ? resolve(process.argv[2]) : undefined;
  const built = buildPages(target);
  console.log(`Built static demo at ${built}`);
}