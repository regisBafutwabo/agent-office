/* ---------- other devices: a phone, tablet or TV opens the office through a tunnel to its public address ---------- */
// The office answers its own computer over http and the public address only over https (bridge/auth.js), so the
// page's protocol says which side it is on. On the computer, Connect a device asks once for the public address
// (PUT /api/public-url), then shows a pairing code (POST /api/pair). On another device without the key, the page asks
// for that code instead of saying to open the office from the menu (connection.js).
const LOCAL_PAGE = !STATIC_WEB && location.protocol === 'http:';
const pairEl = $('#pair');
// pairTimer: the countdown on screen. pairAsk counts requests for a code: an answer to an older one, or one that
// comes after the dialog closed, is dropped. pairBusy: one request at a time, so a double click makes one code.
let pairTimer = 0, pairAsk = 0, pairBusy = false;
const stopPairTimer = () => { clearInterval(pairTimer); pairTimer = 0; };
$('#devices-title').hidden = $('#devices').hidden = !LOCAL_PAGE;

// The link as a QR code, so a phone's camera opens it. Whole pixels per module and the standard quiet zone of 4
// modules keep it sharp and readable; office.css keeps it dark on light in both themes.
function drawPairQr(link) {
  const qr = qrcode(0, 'M'); qr.addData(link); qr.make();
  const n = qr.getModuleCount(), side = n + 8, px = side * Math.max(2, Math.floor(160 / side));
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  const svg = $('#pair-qr'), path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d);
  svg.setAttribute('viewBox', `0 0 ${side} ${side}`); svg.setAttribute('width', px); svg.setAttribute('height', px);
  svg.setAttribute('shape-rendering', 'crispEdges'); svg.replaceChildren(path);
}
function pairView(view) {
  $('#pair-ask').hidden = view !== 'ask'; $('#pair-show').hidden = view !== 'show';
  $('#pair-address-error').hidden = true;
  if (!pairEl.open) pairEl.showModal();
  (view === 'ask' ? $('#pair-address') : $('#pair-done')).focus();
}
async function newPairCode() {
  if (pairBusy) return;
  const ask = ++pairAsk; pairBusy = true; stopPairTimer();
  let r = null, made = null;
  try { r = await officeAuth.fetch('/api/pair', { method: 'POST' }); if (r.ok) made = await r.json(); } catch (_) {}
  pairBusy = false;
  if (ask !== pairAsk) return;
  if (r && r.status === 409) { pairView('ask'); return; }
  if (!made) { pairEl.close(); toast('Couldn’t make a code. Check that the office server is running, then try again.'); return; }
  const { code, link, address, expiresIn } = made, ends = Date.now() + expiresIn * 1000;
  $('#pair-code').textContent = code; $('#pair-link').textContent = link; $('#pair-copy').textContent = 'Copy link';
  $('#pair-host').textContent = address.replace(/^https:\/\//, ''); $('#pair-address').value = address;
  drawPairQr(link);
  // Each countdown stops only its own timer, so one that runs out can't stop the countdown of a newer code.
  let timer = 0;
  const tick = () => {
    const left = Math.max(0, Math.ceil((ends - Date.now()) / 1000));
    $('#pair-code').classList.toggle('gone', !left);
    $('#pair-scan').hidden = !left;                // a camera would open a link that no longer works
    $('#pair-timer').textContent = left ? `Works once in the next ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'This code has run out. Make a new one.';
    if (!left) { clearInterval(timer); if (pairTimer === timer) pairTimer = 0; }
  };
  tick(); pairTimer = timer = setInterval(tick, 1000);
  pairView('show');
}
$('#pair-open').onclick = newPairCode;
$('#pair-new').onclick = newPairCode;
$('#pair-change').onclick = () => { pairAsk++; stopPairTimer(); pairView('ask'); $('#pair-address').select(); };
$('#pair-cancel').onclick = $('#pair-done').onclick = () => pairEl.close();
pairEl.addEventListener('close', () => { pairAsk++; stopPairTimer(); });
$('#pair-ask').onsubmit = async e => {
  e.preventDefault();
  let r = null; try { r = await officeAuth.fetch('/api/public-url', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: $('#pair-address').value }) }); } catch (_) {}
  if (r && r.ok) { newPairCode(); return; }
  // The office says why when it refuses an address for more than its form, such as one of this computer's own.
  const said = r && r.status === 400 ? (await r.json().catch(() => ({}))).message : '';
  const err = $('#pair-address-error'); err.hidden = false;
  err.textContent = said || (r && r.status === 400 ? 'Type the whole address, starting with https://, such as https://office.example.com.'
    : r && r.status === 409 ? 'The office server sets this address when it starts (AGENT_OFFICE_PUBLIC_URL). Change it there.'
    : 'Couldn’t save the address. Check that the office server is running, then try again.');
};
$('#pair-copy').onclick = () => navigator.clipboard.writeText($('#pair-link').textContent)
  .then(() => { $('#pair-copy').textContent = 'Copied'; }, () => getSelection().selectAllChildren($('#pair-link')));

function askForCode() {
  const d = $('#signin');
  if (!d.open) d.showModal();
  $('#signin-code').focus();
}
const SIGNIN_WRONG = $('#signin-error').textContent;
$('#signin-form').onsubmit = async e => {
  e.preventDefault();
  const go = $('#signin-go'); go.disabled = true; go.textContent = 'Connecting…';
  const result = await officeAuth.redeem($('#signin-code').value);
  if (result === 'ok') { location.reload(); return; }
  go.disabled = false; go.textContent = 'Connect';
  $('#signin-error').textContent = result === 'wait' ? 'Too many wrong codes. Wait a minute and try again.' : SIGNIN_WRONG;
  $('#signin-error').hidden = false; $('#signin-code').select();
};
// Wrong codes paused pairing (bridge/auth.js): tell the person on the computer, who may not be the one typing them.
// 'client': one device typed 5 and must wait; 'tunnel': devices typed many, and none can connect through the tunnel.
function onPairingPaused(who) {
  if (!LOCAL_PAGE) return;
  if (who === 'client') toast({ title: 'A device must wait a minute', detail: 'It typed 5 wrong pairing codes. Other devices can still connect. If it wasn’t you, protect the address with Cloudflare Access.', ms: 15000 });
  else toast({ title: 'No device can connect for a minute', detail: 'Devices typed many wrong pairing codes. If it wasn’t you, protect the address with Cloudflare Access.', ms: 15000 });
}
$('#signin-later').onclick = () => $('#signin').close();
