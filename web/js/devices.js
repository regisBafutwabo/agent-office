/* ---------- other devices: a phone, tablet or TV opens the office through a tunnel to its public address ---------- */
// The office answers its own computer over http and the public address only over https (bridge/auth.js), so the
// page's protocol says which side it is on. On the computer, Connect a device asks once for the public address
// (PUT /api/public-url), then shows a pairing code (POST /api/pair). On another device without the key, the page asks
// for that code instead of saying to open the office from the menu (connection.js).
const LOCAL_PAGE = !STATIC_WEB && location.protocol === 'http:';
const pairEl = $('#pair');
let pairTimer = 0;
$('#devices-title').hidden = $('#devices').hidden = !LOCAL_PAGE;

function pairView(view) {
  $('#pair-ask').hidden = view !== 'ask'; $('#pair-show').hidden = view !== 'show';
  $('#pair-address-error').hidden = true;
  if (!pairEl.open) pairEl.showModal();
  (view === 'ask' ? $('#pair-address') : $('#pair-done')).focus();
}
async function newPairCode() {
  clearInterval(pairTimer);
  let r = null; try { r = await officeAuth.fetch('/api/pair', { method: 'POST' }); } catch (_) {}
  if (r && r.status === 409) { pairView('ask'); return; }
  if (!r || !r.ok) { pairEl.close(); toast('Couldn’t make a code. Check that the office server is running, then try again.'); return; }
  const { code, link, address, expiresIn } = await r.json(), ends = Date.now() + expiresIn * 1000;
  $('#pair-code').textContent = code; $('#pair-link').textContent = link; $('#pair-copy').textContent = 'Copy link';
  $('#pair-host').textContent = address.replace(/^https:\/\//, ''); $('#pair-address').value = address;
  const tick = () => {
    const left = Math.max(0, Math.ceil((ends - Date.now()) / 1000));
    $('#pair-code').classList.toggle('gone', !left);
    $('#pair-timer').textContent = left ? `Works once in the next ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'This code has run out. Make a new one.';
    if (!left) clearInterval(pairTimer);
  };
  tick(); pairTimer = setInterval(tick, 1000);
  pairView('show');
}
$('#pair-open').onclick = newPairCode;
$('#pair-new').onclick = newPairCode;
$('#pair-change').onclick = () => { clearInterval(pairTimer); pairView('ask'); $('#pair-address').select(); };
$('#pair-cancel').onclick = $('#pair-done').onclick = () => pairEl.close();
pairEl.addEventListener('close', () => clearInterval(pairTimer));
$('#pair-ask').onsubmit = async e => {
  e.preventDefault();
  let r = null; try { r = await officeAuth.fetch('/api/public-url', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: $('#pair-address').value }) }); } catch (_) {}
  if (r && r.ok) { newPairCode(); return; }
  const err = $('#pair-address-error'); err.hidden = false;
  err.textContent = r && r.status === 400 ? 'Type the whole address, starting with https://, such as https://office.example.com.'
    : r && r.status === 409 ? 'The office server sets this address when it starts (AGENT_OFFICE_PUBLIC_URL). Change it there.'
    : 'Couldn’t save the address. Check that the office server is running, then try again.';
};
$('#pair-copy').onclick = () => navigator.clipboard.writeText($('#pair-link').textContent)
  .then(() => { $('#pair-copy').textContent = 'Copied'; }, () => getSelection().selectAllChildren($('#pair-link')));

function askForCode() {
  const d = $('#signin');
  if (!d.open) d.showModal();
  $('#signin-code').focus();
}
$('#signin-form').onsubmit = async e => {
  e.preventDefault();
  const go = $('#signin-go'); go.disabled = true; go.textContent = 'Connecting…';
  if (await officeAuth.redeem($('#signin-code').value)) { location.reload(); return; }
  go.disabled = false; go.textContent = 'Connect';
  $('#signin-error').hidden = false; $('#signin-code').select();
};
$('#signin-later').onclick = () => $('#signin').close();
