/* ---------- fix bench: the pull requests a bot such as Cursor's cloud agents opened on one GitHub repository ---------- */
// The office server reads them with GitHub CLI and shares one reading a minute (bridge/fixes.js). The page asks while
// it is on screen. The board outside the war room shows the counts and the newest ones.
const FIX_POLL_MS = 60_000, FIX_ROWS = 6;
const FIX_TONE = { pass: '#52C96F', fail: '#FF7B72', running: '#F2A22C', none: '#7D8F98' };
const FIX_CHECKS = { pass: 'Checks passed', fail: 'A check failed', running: 'Checks are running', none: 'No checks' };
// Why the office server has no list, in words for a person: what happened and what to do next.
const FIX_SAY = {
  off: 'Pick a repository in Customize to see the pull requests a bot opens there.',
  'no-gh': 'The office reads GitHub with GitHub CLI (gh). Install it on this computer and sign in with gh auth login.',
  'signed-out': 'GitHub CLI (gh) is not signed in. Run gh auth login in a terminal. The board tries again within a minute.',
  'no-repo': 'GitHub can’t find this repository, or your account can’t see it. Check its name in Customize.',
  timeout: 'GitHub took too long to answer. The board tries again within a minute.',
  failed: 'The office couldn’t read the pull requests from GitHub. The board tries again within a minute.',
};
// fixAsk counts requests: only the answer to the newest one counts, so a reading from before a save can't come back.
let fixState = null, fixAsk = 0, fixReadAt = 0, fixSig = '';
// The demo's bench: made-up pull requests, with times that stay recent.
const fixDemo = () => {
  const at = ago => new Date(Date.now() - ago * 60_000).toISOString();
  const open = [['fix: keep the cart total when a coupon expires mid-checkout', 'pass', 12], ['fix: stop the search box from losing focus on every keystroke', 'fail', 40],
    ['fix: retry the image upload once when the signed URL has expired', 'running', 95], ['fix: show the right currency symbol for Swiss francs', 'none', 300]]
    .map(([title, checks, m], i) => ({ number: 412 - i, title, url: '', branch: 'cursor/demo', draft: checks === 'none', checks, updatedAt: at(m) }));
  const merged = [['fix: keep the filter chips when you go back to the list', 900], ['fix: round the discount before tax, not after', 3000], ['fix: close the menu when you tap outside it', 7000]]
    .map(([title, m], i) => ({ number: 404 - i, title, url: '', mergedAt: at(m) }));
  return { ok: true, demo: true, repo: 'acme/shop', author: 'app/cursor', stale: false, at: Date.now(), openCount: open.length, open, mergedCount: merged.length, merged };
};
const fixesShown = () => MODE === 'live' ? fixState : fixDemo();
const fixWhen = iso => { const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60_000 | 0); return m < 60 ? `${m} min ago` : m < 1440 ? `${m / 60 | 0} h ago` : `${m / 1440 | 0} d ago`; };

async function loadFixes() {
  if (MODE !== 'live') return;
  const ask = ++fixAsk; let got = null;
  try { const r = await officeAuth.fetch('/api/fixes'); if (r.ok) got = await r.json(); } catch (_) {}
  if (ask !== fixAsk || !got) return;
  fixState = got; fixReadAt = Date.now();
}
setInterval(() => { if (!document.hidden) loadFixes(); }, FIX_POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - fixReadAt > FIX_POLL_MS) loadFixes(); });
loadFixes();

/* the board: drawn from drawScreens (changes.js), only when what it shows has changed */
function fixWrap(x, s, max) {
  const lines = []; let line = '';
  for (const w of s.split(' ')) { const t = line ? line + ' ' + w : w; if (line && x.measureText(t).width > max) { lines.push(line); line = w; } else line = t; }
  return line ? [...lines, line] : lines;
}
function drawFixBoard(force) {
  const f = fixesShown(), sig = JSON.stringify(!f ? null : !f.ok ? [f.repo, f.reason]
    : [f.repo, f.author, f.openCount, f.mergedCount, f.stale, hm(f.at), f.open.slice(0, FIX_ROWS).map(p => [p.number, p.title, p.checks, p.draft])]);
  if (!force && sig === fixSig) return; fixSig = sig;
  const x = fixBoard.x, W = 1024, H = 576, HEAD = 76;
  x.textAlign = 'left'; x.fillStyle = '#0A1115'; x.fillRect(0, 0, W, H); x.fillStyle = '#131E24'; x.fillRect(0, 0, W, HEAD);
  x.fillStyle = '#DDE7EB'; x.font = `600 30px ${SANS}`; x.fillText('F I X   B E N C H', 32, 50);
  if (f && f.repo) { x.textAlign = 'right'; x.fillStyle = '#7D8F98'; x.font = `500 26px ${MONO}`; x.fillText(fitText(x, f.repo, 560), W - 32, 50); x.textAlign = 'left'; }
  if (!f || !f.ok) {
    x.textAlign = 'center'; x.fillStyle = '#DDE7EB'; x.font = `500 36px ${SANS}`;
    const lines = fixWrap(x, f ? FIX_SAY[f.reason] || FIX_SAY.failed : 'Reading GitHub…', W - 160), top = HEAD + (H - HEAD) / 2 - (lines.length - 1) * 24;
    lines.forEach((l, i) => x.fillText(l, W / 2, top + i * 48 + 12));
    x.textAlign = 'left'; fixBoard.t.needsUpdate = true; return;
  }
  // The counts on the left, the newest open pull requests on the right.
  x.fillStyle = '#F2F5F6'; x.font = '700 96px "Bricolage Grotesque", sans-serif'; x.fillText(String(f.openCount), 32, HEAD + 120);
  x.fillStyle = '#7D8F98'; x.font = `500 26px ${SANS}`; x.fillText('open', 36, HEAD + 156);
  x.fillStyle = '#A194FF'; x.font = '700 64px "Bricolage Grotesque", sans-serif'; x.fillText(String(f.mergedCount), 32, HEAD + 272);
  x.fillStyle = '#7D8F98'; x.font = `500 26px ${SANS}`; x.fillText('merged this week', 36, HEAD + 306);
  x.fillStyle = '#1D2A31'; x.fillRect(272, HEAD + 28, 2, H - HEAD - 100);
  const rows = f.open.slice(0, FIX_ROWS);
  if (!rows.length) { x.fillStyle = '#7D8F98'; x.font = `500 30px ${SANS}`; x.fillText(fitText(x, `No open pull requests from ${f.author}`, 680), 304, HEAD + 70); }
  rows.forEach((p, i) => {
    const y = HEAD + 64 + i * 62;
    x.fillStyle = FIX_TONE[p.checks] || FIX_TONE.none; x.beginPath(); x.arc(316, y - 10, 11, 0, 7); x.fill();
    x.fillStyle = '#7D8F98'; x.font = `500 26px ${MONO}`; const num = `#${p.number}`; x.fillText(num, 340, y);
    const tx = 340 + x.measureText(num).width + 16; x.fillStyle = p.draft ? '#9AA9B0' : '#F2F5F6'; x.font = `500 28px ${SANS}`;
    x.fillText(fitText(x, (p.draft ? 'Draft · ' : '') + p.title.replace(/^fix(\([^)]*\))?:\s*/i, ''), W - 32 - tx), tx, y);
  });
  const more = f.openCount - rows.length;
  x.font = `500 24px ${SANS}`; x.fillStyle = f.stale ? '#F2A22C' : '#7D8F98';
  x.fillText(f.stale ? `Couldn’t update · showing the list from ${hm(f.at)}` : `${more > 0 ? `${more} more · ` : ''}Read at ${hm(f.at)} · Click for the list`, 32, H - 26);
  fixBoard.t.needsUpdate = true;
}
