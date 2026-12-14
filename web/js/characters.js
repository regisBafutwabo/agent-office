/* ---------- agents ---------- */
const agents = []; const pickables = [];
let seq = 0, simTime = 0, speed = 1, toolCalls = 0, uiDirty = true, selected = null, follow = false, showLabels = true, detailDirty = true;
function createAgent(o) {
  const a = Object.assign({ id: 'a' + (++seq), state:'idle', activity:'Starting up', where:'', log:[], pending:[], path:[], yaw:0, pose:'idle', animT: Math.random() * 10,
    approval:null, appear:1, leaving:false, spot:null, busy:false, floor:curFloor, labelDirty:true, arms:{ l:0, r:0, rz:0 }, tilt:0, pref:'anywhere' }, o);
  a.scale = a.kind === 'sub' ? .78 : AGENT_SCALE;
  buildAvatar(a); agents.push(a); uiDirty = true; return a;
}
const AGENT_SCALE = .9;   // a main agent's size: the seats' heights (spot.y) are set for it
/* ---------- characters (from the Character Lab) ---------- */
// Screen-face robots: the face shows the agent's status, and every part of the look is customizable.
const BODIES = { round: { label: 'Round', R: .40, h: .78, taper: .72 }, tall: { label: 'Tall', R: .31, h: 1.0, taper: .8 }, compact: { label: 'Compact', R: .46, h: .62, taper: .7 } };
const FACE_STYLES = { classic: 'Classic', pixel: 'Pixel', anime: 'Big eyes', minimal: 'Minimal' };
const ACCESSORIES = { headphones: 'Headphones', beanie: 'Beanie', cap: 'Cap', glasses: 'Glasses', antenna: 'Antenna', scarf: 'Scarf', backpack: 'Backpack', mug: 'Mug' };
const HATS = ['beanie', 'cap'];
const TRIM_COLORS = ['#15212A', '#F4F1EA', '#FFB400', '#2B59C3', '#E4572E', '#98A4AA'];
const ACCENT_COLORS = ['#E4572E', '#2B59C3', '#FFB400', '#15212A', '#F4F1EA', '#6CB26B', '#B16AD9', '#FF7EB6'];
const FACE_COLORS = { thinking: '#C8BFFF', working: '#8BE9F5', waiting: '#FFC867', done: '#98F1B0', idle: '#AEBFC6', error: '#FF9C94' };
const TOOL_ACCESSORY = { cursor: 'headphones', codex: 'cap', gemini: 'antenna', copilot: 'glasses', factory: 'backpack', qwen: 'beanie',
  goose: 'scarf', kiro: 'antenna', windsurf: 'headphones', cline: 'glasses', opencode: 'cap', amp: 'antenna', ollama: 'mug', antigravity: 'glasses' };
const LEG = .3;                                  // hip height when standing
// Subagents are workers: a short capsule that is body and head at once, with one big round eye. Their build follows the parent's body.
const WORKER_BODIES = { round: { R: .44, h: .96, pill: true }, tall: { R: .38, h: 1.08, pill: true }, compact: { R: .48, h: .96, pill: true } };
const WORKER_GEAR = ['backpack', 'mug'];   // the accessories that fit a capsule with a hard hat and no neck (internLook drops both today)
// Workers dress alike: a yellow hard hat, work trousers and boots. The parent's color is on the hat's badge and the pocket,
// so you can tell whose worker it is; the body keeps the subagent's own color, a light shade of its parent's.
const WORKER_WEAR = { hat: '#FFC20E', band: '#1E2226', khaki: '#B8A27A', khakiDark: '#9C8862', boot: '#5A3E2B' };
// The status eye: its size (a share of the body's radius) and how far it looks up.
const WORKER_EYE = { size: .42, tilt: .2 };
// The hard hat, in shares of the body's radius R: its rim height above the head's center (base), the shell's radius (width)
// and height. The peak reaches `peak` further out at the front and bends down by `droop` per unit forward; `thick` is the
// brim's thickness. workerEyeTop and workerPeakUnder let the unit test check that the peak never covers the eye.
const WORKER_HAT = { base: .87, width: .84, height: .62, peak: .13, droop: .45, thick: .028 };
// How far a worker reaches from its middle in a swivel chair. Behind, in shares of R: its hard hat, tipped back to look up.
// In front, below a table's top: the rim of its eye, which looks up (shares of R); its arms held straight out to type or
// stretch (body units, as the arms are the same on every build); and a coffee in its hand, swung toward the table as the
// chair turns or lifted to sip.
const WORKER_REACH = { back: 1.15, eye: 1.2, hands: .5, cup: .67 };
// How far a worker's swivel chair goes up at a desk and at the meeting table, per build (world units). Measured: the
// least lift that keeps all but its legs above the table's top past the table's edge, in every pose, plus .005 or so.
// What sets it is the front of the lower body (the pocket and the belly), leaning in to type at a desk.
const WORKER_PERCH = { round: { desk: .345, meeting: .32 }, compact: { desk: .36, meeting: .315 }, tall: { desk: .335, meeting: .205 } };
const workerEyeTop = R => { const e = R * WORKER_EYE.size + .03, c = Math.cos(WORKER_EYE.tilt), s = Math.sin(WORKER_EYE.tilt);
  return { y: e * c + (R + .012) * s, z: (R + .012) * c - e * s }; };   // the top edge of the eye's bezel, in the head's frame
const workerPeakUnder = (R, z) => { const rb = R * WORKER_HAT.width;   // the underside of the brim at depth z
  return R * WORKER_HAT.base + .012 - WORKER_HAT.thick - Math.max(0, z - rb * .8) * WORKER_HAT.droop; };
const ANIMALS = { bear: {label:'Bear', fur:'#A57A55', muzzle:'#E5C7A1'}, cat: {label:'Cat', fur:'#DDA66C', muzzle:'#FFE8C8'}, rabbit: {label:'Rabbit', fur:'#C3BBC9', muzzle:'#F7EBEE'}, maltese: {label:'Maltese', fur:'#FFF9EF', muzzle:'#FFFFFF'}, raccoon: {label:'Raccoon', fur:'#9296A2', muzzle:'#E7E5E1'}, duck: {label:'Duck', fur:'#F6DE83', muzzle:'#E9A044'} };
const petSpecies = a => Object.hasOwn(ANIMALS, a.look.species) ? a.look.species : a.parent ? petSpecies(a.parent) : Object.keys(ANIMALS)[seedHash(a.cwd || a.name) % 6];
const JOINT = M('#2A3035', { roughness: .5 });
const seedHash = s => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };

// A look that stays the same for a given project, so agents are recognizable between visits.
function lookFor(seed, color, toolAccessory) {
  const h = seedHash(seed), keys = Object.keys(ACCESSORIES);
  const acc = [toolAccessory || keys[(h >> 9) % keys.length]];
  const extra = keys[(h >> 13) % keys.length];
  if ((h >> 4) % 3 === 0 && !acc.includes(extra) && !(HATS.includes(extra) && acc.some(a => HATS.includes(a)))) acc.push(extra);
  return { body: Object.keys(BODIES)[h % 3], face: Object.keys(FACE_STYLES)[(h >> 3) % 4], color,
    trim: TRIM_COLORS[(h >> 5) % TRIM_COLORS.length], accent: ACCENT_COLORS[(h >> 7) % ACCENT_COLORS.length], accessories: acc, intern: false };
}
function randomLook(color) {
  const keys = Object.keys(ACCESSORIES).sort(() => Math.random() - .5), acc = [];
  for (const k of keys) { if (acc.length >= 1 + Math.floor(Math.random() * 2)) break; if (HATS.includes(k) && acc.some(a => HATS.includes(a))) continue; acc.push(k); }
  return { body: pick(Object.keys(BODIES)), face: pick(Object.keys(FACE_STYLES)), color, trim: pick(TRIM_COLORS), accent: pick(ACCENT_COLORS), accessories: acc, intern: false,
    ...(uiPrefs.crew === 'pets' ? { species: pick(Object.keys(ANIMALS)) } : {}) };
}
// Subagents keep their parent's look as small workers (see buildRig): an "intern" copy with their own color.
const internLook = (parent, color) => ({ ...parent.look, color, intern: true, accessories: parent.look.accessories.filter(a => a !== 'mug' && a !== 'backpack') });

// Takeaway cup inside the coffee group: held by its side (x, inward of the left hand), a little forward (z); lid height.
const CUP = { x: .09, z: .1, lid: .16 };
// How big the body really is: the agent's size times its rig's (interns' rigs are smaller).
const bodyScale = a => a.scale * a.rig.scale.y;
// Where the hips go on a seat, and where a swivel chair goes (body frame). A smaller body is lifted to the same height, so
// it sits on the cushion, not in it. An agent is deep enough that a swivel chair's backrest disappears inside it; a worker
// is not, so it sits forward until its back and hard hat are clear of the backrest. A worker is also deeper than the room
// between the backrest and the table, so its chair goes up (`up`, world units) until it leans over the table instead of
// into it. A model pack's chair has no gas lift: there the worker rolls the chair back (`chair`) until its front clears
// the table's edge. `cup`: it holds a coffee.
function seatAt(a, sp, cup = false) {
  const b = bodyScale(a), y = (sp.y + .29) * (AGENT_SCALE / b), C = a.clear;
  if (!sp.chair) return { y, z: 0, chair: 0, up: 0 };
  const z = Math.max(0, C.back - CHAIR_BACK / b), up = sp.chair.userData.canRise() && C.up[sp.type] || 0;
  if (up) return { y: y + up / b, z, chair: 0, up };
  const chair = Math.min(0, sp.table.d / b - z - Math.max(C.front, cup ? C.cup : 0));
  return { y, z: z + chair, chair, up: 0 };
}
const UPPER = .2, FORE = .2;   // shoulder to elbow, elbow to hand
// Puts the left hand on a target (shoulder at (-sx, sy, 0) in the body's frame): the shoulder's rotation.x and .z, and
// the elbow's bend e (negative folds the forearm forward). The right arm mirrors it (z flips, e stays). Only a target
// beyond the arm's reach (round bellies are deep) stretches it, by s, up to `most`.
function armReach(sx, sy, tx, ty, tz, most = 1.3) {
  const Tx = tx + sx, Ty = ty - sy, D = Math.hypot(Tx, Ty, tz);
  const s = clamp(D / (UPPER + FORE) / .98, 1, most), U = UPPER * s, F = FORE * s, d = Math.min(D, (U + F) * .98), k = d / D;
  const e = -(Math.PI - Math.acos(clamp((U * U + F * F - d * d) / (2 * U * F), -1, 1)));
  const hy = -U - F * Math.cos(e), hz = -F * Math.sin(e);                    // the hand in the arm's own frame
  const z = Math.asin(clamp(Tx * k / -hy, -1, 1)), Y = hy * Math.cos(z);   // swing out or in, then up or forward
  return { x: Math.atan2(tz * k, Ty * k) - Math.atan2(hz, Y), z, e, s };
}
// Hands on a desk's keyboard (body frame). The keyboard sits right at the belly, so the agent leans in (LEAN) to reach it:
// the target is worked out in the leaning body's frame.
const LEAN = .2;
// Hands resting on the swivel chair's armrests (body frame), for leaning back to think.
function armrestAt(a, sp) {
  const b = bodyScale(a), S = seatAt(a, sp);
  return armReach(a.shoulder.sx, a.shoulder.sy, -ARMREST.x / b, (ARMREST.y + S.up) / b - S.y + .06, ARMREST.z / b + S.chair - S.z, 1.2);
}
// A worker reaches the keyboard only from a raised chair. From a rolled-back one its own face is in the way, so it types
// as at a table without one (null).
function keysAt(a, sp) {
  const K = sp.keys, S = seatAt(a, sp); if (a.worker && !S.up) return null;
  const y = K.y / bodyScale(a) - S.y + .06, z = K.d / bodyScale(a) - .03 - S.z, c = Math.cos(LEAN), s = Math.sin(LEAN);
  return armReach(a.shoulder.sx, a.shoulder.sy, -.12, y * c + z * s, z * c - y * s, 1.4);
}
// Where a coffee is set down (body frame): on the seat's table to the left, or on the seat's own rest.
function cupDownAt(a, sp) {
  const T = sp.table, S = seatAt(a, sp);
  if (T) return { x: -.45, y: T.y / bodyScale(a) - S.y, z: T.d / bodyScale(a) + .12 - S.z };
  const R = sp.rest;
  return R ? { x: R.x / bodyScale(a), y: R.y / bodyScale(a) - S.y, z: -S.z } : null;   // nowhere to put it: it stays out of sight
}
// Where the laptop sits (body frame) and where the hands reach to type: on the seat's table if it has one, else on the lap.
// Its keys can overhang the table's edge a little, but never sink into the belly.
function laptopAt(a, sp) {
  const T = sp && sp.table, L = a.lap0;
  const S = T ? seatAt(a, sp) : null, y = T ? T.y / bodyScale(a) - S.y + .011 : L.y, z = T ? Math.max(L.z, T.d / bodyScale(a) + .045 - S.z) : L.z;
  return { y, z, type: armReach(a.shoulder.sx, a.shoulder.sy, -.2, y + .07, z - .1) };
}
function bodyRadius(S, t) {                      // rounded bottom, gentle taper, rounded shoulders
  if (S.pill) { const y = t * S.h, e = Math.max(0, S.R - y, y - (S.h - S.R)) / S.R; return S.R * Math.sqrt(Math.max(0, 1 - e * e)); }   // a capsule: round at both ends
  const bottom = Math.sqrt(Math.max(0, 1 - Math.pow(1 - Math.min(t / .22, 1), 2)));
  const top = 1 - (1 - S.taper) * Math.pow(Math.max(0, (t - .35) / .65), 1.6);
  const cap = t > .88 ? Math.sqrt(Math.max(0, 1 - Math.pow((t - .88) / .12, 2))) : 1;
  return S.R * bottom * top * cap;
}

// The parts that belong to the agent and survive a change of look: ring, selection ring, name tag, click target.
function buildAvatar(a) {
  const g = new THREE.Group(); a.g = g;
  a.ring = new THREE.Mesh(new THREE.RingGeometry(.4, .5, 40), new THREE.MeshBasicMaterial({ color: '#888', transparent: true, opacity: .9, depthWrite: false }));
  a.ring.rotation.x = -Math.PI / 2; a.ring.position.y = .025; g.add(a.ring);
  a.selRing = new THREE.Mesh(new THREE.RingGeometry(.6, .66, 48), new THREE.MeshBasicMaterial({ color: '#FFFFFF', transparent: true, opacity: .95, depthWrite: false }));
  a.selRing.rotation.x = -Math.PI / 2; a.selRing.position.y = .026; a.selRing.visible = false; g.add(a.selRing);
  a.L = canvasTex(512, 128);
  a.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: a.L.t, depthTest: false, transparent: true }));
  a.label.scale.set(2.8, .7, 1); a.label.renderOrder = 10; a.label.visible = showLabels; g.add(a.label);
  a.tagStem = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true, opacity: .9 }));
  a.tagStem.renderOrder = 9; a.tagStem.visible = false; g.add(a.tagStem);
  const hit = new THREE.Mesh(new THREE.CylinderGeometry(.55, .55, 2.1, 8), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
  hit.position.y = 1; hit.userData.agentId = a.id; g.add(hit); pickables.push(hit); a.hit = hit;
  const fc = document.createElement('canvas'); fc.width = 256; fc.height = 200; a.faceCtx = fc.getContext('2d');
  a.faceTex = new THREE.CanvasTexture(fc); a.faceTex.anisotropy = 4; a.faceT = 1;
  a.blink = 0; a.blinkIn = rand(1.5, 4); a.pelvisY = LEG; a.pelvisZ = 0; a.legs = { l: 0, r: 0 };
  if (!a.look) a.look = a.kind === 'sub' && a.parent ? internLook(a.parent, a.color) : lookFor(a.name + (a.cwd || ''), a.color, TOOL_ACCESSORY[a.agentName]);
  buildRig(a);
  g.scale.setScalar(a.scale); scene.add(g);
}

// Frees what an agent owns in `root`: every geometry, and each material that is not one all agents share (JOINT, mats).
// withMaps also frees those materials' textures (name tag, face screen, bubble): only when the agent is gone for good,
// because a new look keeps them.
function freeParts(root, withMaps) {
  const shared = new Set([JOINT, ...Object.values(mats)]), owned = new Set();
  root.traverse(o => { if (o.geometry) o.geometry.dispose(); [].concat(o.material || []).forEach(m => shared.has(m) || owned.add(m)); });
  owned.forEach(m => { if (withMaps && m.map) m.map.dispose(); m.dispose(); });
}
// A pack character is a clone that shares the pack's geometry, materials and textures with every other agent,
// so only its tinted materials and its skeleton's bone texture are the agent's own.
function freeCharacter(a) {
  a.g.remove(a.char.root);
  a.char.root.traverse(o => { if (o.isSkinnedMesh) o.skeleton.dispose(); });
  a.char.owned.forEach(m => m.dispose()); a.char = null;
}
// An agent that left: free its GPU memory, or each visit leaves dozens of geometries and 2 textures behind.
function freeAgent(a) {
  if (a.char) freeCharacter(a);
  freeParts(a.g, true);
  a.faceTex.dispose(); if (a.B) a.B.t.dispose();   // also when they are not on a mesh now (pets have no face screen)
  for (const id of faceCache.keys()) if (id.startsWith(a.id + '|')) faceCache.delete(id);
}

// The body itself, rebuilt whenever the look changes.
function buildRig(a) {
  const L = a.look = { ...a.look, color: a.color, accessories: [...(a.look.accessories || [])] };
  if (a.char) freeCharacter(a);
  if (a.rig) { a.g.remove(a.rig); freeParts(a.rig, false); }
  const worker = a.worker = a.kind === 'sub';   // every subagent, in any crew
  const owner = worker ? M((a.parent && a.parent.color) || a.color, { roughness: .6 }) : null;   // the parent's color on its worker
  const S = (worker ? WORKER_BODIES : BODIES)[L.body] || (worker ? WORKER_BODIES : BODIES).round, rig = a.rig = new THREE.Group(); a.g.add(rig);
  const animal = !worker && uiPrefs.crew === 'pets' ? ANIMALS[petSpecies(a)] : null;
  if (animal) L.species = petSpecies(a);
  const fur = animal ? M(animal.fur, { roughness: .95 }) : null;
  a.animalEyes = null; a.ears = []; a.tail = null; a.animalMouth = null; a.hat = null;
  if (L.intern) rig.scale.setScalar(.9);
  const mBody = M(L.color, { roughness: .5 }), mTrim = M(L.trim, { roughness: .45 }), mAcc = M(L.accent, { roughness: .75 });
  const pelvis = a.pivot = new THREE.Group(); pelvis.position.set(0, a.pelvisY, a.pelvisZ); rig.add(pelvis);
  const RE = WORKER_REACH;   // what a swivel chair's backrest and table must clear (seatAt), in body units
  a.clear = worker ? { back: S.R * RE.back, front: Math.max(S.R * RE.eye, RE.hands), cup: RE.cup, up: WORKER_PERCH[L.body] || WORKER_PERCH.round } : { back: 0, front: 0, cup: 0, up: {} };
  // A worker's lathe stops where its round top begins: the top is a sphere in the head, so the head turns without a seam.
  const top = worker ? (S.h - S.R) / S.h : 1;
  const pts = []; for (let i = 0; i <= 24; i++) { const t = top * i / 24; pts.push(new THREE.Vector2(Math.max(bodyRadius(S, t), .001), t * S.h)); }
  part(new THREE.LatheGeometry(pts, 32), mBody, pelvis);
  a.lightMat = new THREE.MeshBasicMaterial({ color: STATUS[a.state].hex });
  if (worker) buildWorkerWear(a, S, mTrim, mAcc, owner);   // its status light is the belt buckle
  else {
    // status light on the chest
    const zc = bodyRadius(S, .55);
    const badge = part(new THREE.CylinderGeometry(.085, .085, .03, 20), mTrim, pelvis, 0, S.h * .55, zc - .005); badge.rotation.x = Math.PI / 2;
    const light = part(new THREE.CylinderGeometry(.05, .05, .034, 16), a.lightMat, pelvis, 0, S.h * .55, zc + .002, false); light.rotation.x = Math.PI / 2;
  }
  // legs
  const khaki = worker ? M(WORKER_WEAR.khaki, { roughness: .9 }) : null, boot = worker ? M(WORKER_WEAR.boot, { roughness: .7 }) : null;
  a.hips = [-1, 1].map(s => { const hip = new THREE.Group(); hip.position.set(s * S.R * .42, .06, 0); pelvis.add(hip);
    part(new THREE.CylinderGeometry(worker ? .09 : .075, worker ? .085 : .068, LEG - .06, 12), fur || khaki || JOINT, hip, 0, -(LEG - .06) / 2);
    const foot = part(new THREE.SphereGeometry(animal || worker ? .12 : .095, 14, 10), fur || boot || mTrim, hip, 0, -LEG + .07, .04); foot.scale.set(1, .6, 1.45); return hip; });   // workers stand in stubby work boots
  // arms (office code drives armL/armR)
  const shY = worker ? .5 : .72, sx = bodyRadius(S, shY) + .045;   // a worker's arms come out of its middle; they keep the robots' length to reach the keys
  [a.armL, a.armR] = [-1, 1].map(s => { const sh = new THREE.Group(); sh.position.set(s * sx, S.h * shY, 0); sh.rotation.z = s * .12; pelvis.add(sh);
    part(new THREE.SphereGeometry(.07, 12, 10), mBody, sh);
    // upper arm, elbow, forearm, hand: office code turns the shoulder (sh) and bends the elbow
    const upper = part(new THREE.CylinderGeometry(.055, .05, UPPER, 10), mBody, sh, 0, -UPPER / 2);
    const elbow = new THREE.Group(); elbow.position.y = -UPPER; sh.add(elbow); part(new THREE.SphereGeometry(.052, 10, 8), mBody, elbow);
    const fore = part(new THREE.CylinderGeometry(.05, .045, FORE, 10), mBody, elbow, 0, -FORE / 2);
    const hand = new THREE.Group(); hand.position.y = -FORE; elbow.add(hand); part(new THREE.SphereGeometry(animal || worker ? .09 : .072, 12, 10), fur || (worker ? JOINT : mTrim), hand);
    Object.assign(sh.userData, { hand, elbow, upper, fore }); return sh; });
  // neck and screen head (a worker's head is the round top of its capsule)
  if (!worker) part(new THREE.CylinderGeometry(.075, .085, .09, 14), JOINT, pelvis, 0, S.h + .02);
  const head = a.head = new THREE.Group(); head.position.y = worker ? S.h - S.R : S.h + .07 + .27; pelvis.add(head);
  if (animal) buildAnimal(a, animal, fur);
  else if (worker) buildWorkerHead(a, S, mBody, owner);
  else {
    part(roundedBox(.56, .44, .3, .13, .05), mBody, head);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(.54, .42), new THREE.MeshBasicMaterial({ map: a.faceTex })); screen.position.z = .204; head.add(screen);
  }
  const A = worker ? L.accessories.filter(k => WORKER_GEAR.includes(k)) : L.accessories;
  if (!animal && !worker && !A.includes('headphones')) [-1, 1].forEach(s => { const b = part(new THREE.CylinderGeometry(.05, .05, .05, 14), mTrim, head, s * .34, 0, 0); b.rotation.z = Math.PI / 2; });
  a.antennaMat = null;
  if (A.includes('headphones')) { part(new THREE.TorusGeometry(.37, .03, 8, 24, Math.PI), JOINT, head, 0, .02, 0);
    [-1, 1].forEach(s => { const cup = part(new THREE.CylinderGeometry(.11, .11, .1, 18), mAcc, head, s * .37, .02, 0); cup.rotation.z = Math.PI / 2; }); }
  if (A.includes('beanie')) { const d = part(new THREE.SphereGeometry(.36, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mAcc, head, 0, .2, 0); d.scale.set(1, .8, 1.02);
    part(new THREE.CylinderGeometry(.37, .375, .1, 20), mAcc, head, 0, .22, 0); part(new THREE.SphereGeometry(.075, 10, 8), mTrim, head, 0, .5, 0); }
  if (A.includes('cap')) { const d = part(new THREE.SphereGeometry(.35, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mAcc, head, 0, .24, 0); d.scale.set(1, .6, 1.02);
    const brim = part(new THREE.CylinderGeometry(.24, .24, .03, 20), mAcc, head, 0, .25, .3); brim.scale.set(1.25, 1, 1.4); }
  if (A.includes('glasses')) { const z = animal ? .325 : .232; [-1, 1].forEach(s => part(new THREE.TorusGeometry(.085, .016, 8, 18), JOINT, head, s * .125, .03, z)); part(new THREE.BoxGeometry(.07, .016, .016), JOINT, head, 0, .05, z); }
  if (A.includes('antenna') && !A.some(h => HATS.includes(h))) { part(new THREE.CylinderGeometry(.014, .014, .26, 8), JOINT, head, .14, .4, 0);
    a.antennaMat = new THREE.MeshBasicMaterial({ color: STATUS[a.state].hex }); part(new THREE.SphereGeometry(.05, 12, 8), a.antennaMat, head, .14, .55, 0, false); }
  if (A.includes('scarf')) { const sc = part(new THREE.TorusGeometry(.16, .06, 8, 20), mAcc, pelvis, 0, S.h + .01, 0); sc.rotation.x = Math.PI / 2;
    const tail = part(new THREE.BoxGeometry(.1, .26, .05), mAcc, pelvis, .1, S.h - .13, bodyRadius(S, .86) + .06); tail.rotation.z = .15; }
  if (A.includes('backpack')) part(roundedBox(.34, .34, .1, .08, .03), mAcc, pelvis, 0, S.h * .55, -(bodyRadius(S, .55) + .06));
  if (A.includes('mug')) { const hand = a.armL.userData.hand; part(new THREE.CylinderGeometry(.05, .045, .11, 14), mats.mug, hand, 0, 0, .08); part(new THREE.TorusGeometry(.03, .01, 6, 10), mats.mug, hand, .055, 0, .08); }
  // a takeaway coffee in the left hand, from the coffee bar until it's finished (updateAgent shows it and keeps it upright)
  a.hasMug = A.includes('mug'); a.coffee = null;
  if (!a.hasMug) {
    const c = a.coffee = new THREE.Group(); a.armL.userData.hand.add(c);
    part(new THREE.CylinderGeometry(.08, .064, .2, 16), mats.mug, c, CUP.x, .05, CUP.z);
    part(new THREE.CylinderGeometry(.082, .072, .08, 16), mats.cupSleeve, c, CUP.x, .035, CUP.z);
    part(new THREE.CylinderGeometry(.086, .086, .025, 16), mats.cupLid, c, CUP.x, CUP.lid, CUP.z);
    c.visible = false;
    a.cupDown = c.clone(); pelvis.parent.add(a.cupDown); a.cupSpot = null;   // the same cup, set down (beside the body, so it doesn't lean with it)
  }
  if (L.intern && worker) part(roundedBox(.1, .12, .02, .02, .008), mats.mug, pelvis, .16, S.R * .75 - .11, bodyRadius(S, (S.R * .75 - .11) / S.h) + .02);   // a badge clipped under the belt
  else if (L.intern) { const ly = part(new THREE.TorusGeometry(.13, .012, 6, 20), mAcc, pelvis, 0, S.h - .02, .02); ly.rotation.x = Math.PI / 2 - .35;
    part(new THREE.BoxGeometry(.1, .13, .012), mats.mug, pelvis, 0, S.h * .62, bodyRadius(S, .62) + .02);
    part(new THREE.BoxGeometry(.1, .03, .014), mAcc, pelvis, 0, S.h * .62 + .045, bodyRadius(S, .62) + .021); }
  // laptop for working away from the desk, held in front
  a.laptop = new THREE.Group(); a.laptop.position.set(0, S.h * .5, bodyRadius(S, .5) + .135); a.laptop.scale.set(1.4, 1.2, 1); pelvis.add(a.laptop);   // its near edge just clear of the belly
  a.laptop.rotation.y = Math.PI;                      // hinge on the far side, screen facing the agent
  box(.36, .018, .25, mats.steel, 0, 0, 0, a.laptop);
  const lid = new THREE.Group(); lid.position.set(0, .01, -.12); lid.rotation.x = -.3; a.laptop.add(lid);
  box(.36, .23, .012, mats.steel, 0, .115, 0, lid);
  a.lapScreen = new THREE.MeshBasicMaterial({ color: '#1E262B' });
  const ls = new THREE.Mesh(new THREE.PlaneGeometry(.32, .19), a.lapScreen); ls.position.set(0, .115, .007); lid.add(ls);
  a.laptop.visible = false;
  // Where the left arm goes to sip (lid at the lower face) and to type (hand on the near keys); the right arm mirrors it.
  const sy = S.h * shY, faceY = worker ? S.h - S.R : S.h + .34, faceZ = worker ? S.R + .1 : .3;   // sx: the shoulders, from the arms above
  a.reach = { sip: armReach(sx, sy, -.06 - CUP.x, faceY - .12 - CUP.lid, faceZ - CUP.z) };
  a.shoulder = { sx, sy }; a.lap0 = { y: S.h * .5, z: bodyRadius(S, .5) + .135 }; a.lapSpot = null;
  a.lap = laptopAt(a, null);
  // closed laptop carried in the right hand while walking around the office (never on the roof)
  a.carry = new THREE.Group(); a.carry.position.set(.03, -.14, 0); a.carry.scale.setScalar(1.4); a.armR.userData.hand.add(a.carry);
  box(.03, .25, .36, mats.steel, 0, 0, 0, a.carry);
  a.carry.visible = false;
  // the "needs you" marker floats above the head
  const headTop = animal ? (petSpecies(a) === 'rabbit' ? 1.04 : .72) : .54;
  if (worker) a.beaconY = S.h - S.R + S.R * (WORKER_HAT.base + WORKER_HAT.height) + .05 + .3;   // above the hard hat
  else a.beaconY = S.h + .07 + headTop + .3 + (A.includes('antenna') || A.includes('beanie') ? .2 : 0);
  a.beacon = new THREE.Mesh(new THREE.OctahedronGeometry(.13), new THREE.MeshBasicMaterial({ color: STATUS.waiting.hex })); a.beacon.position.y = a.beaconY; a.beacon.visible = false; pelvis.add(a.beacon);
  a.topY = (LEG + (worker ? S.h - S.R + S.R * (WORKER_HAT.base + WORKER_HAT.height) + .05 : S.h + .07 + headTop + (A.includes('beanie') || A.includes('antenna') ? .2 : .04))) * (L.intern ? .9 : 1);
  a.label.position.y = a.topY + .5;
  a.faceT = 1; updateScreen(a);
  if (packChar) attachCharacter(a);
}

// The worker's round top: a status eye set into the dome (drawWorkerEye), under a hard hat.
function buildWorkerHead(a, S, mBody, mOwner) {
  const R = S.R, er = R * WORKER_EYE.size, zf = Math.sqrt(R * R - (er + .03) * (er + .03));
  part(new THREE.SphereGeometry(R, 32, 20), mBody, a.head);
  // The eye looks a little up, so it still shows over a desk's monitor. Its bezel is the body's own color: a screen
  // set into the body, with nothing that wraps around the head.
  const face = new THREE.Group(); face.rotation.x = -WORKER_EYE.tilt; a.head.add(face);
  const bezel = part(new THREE.CylinderGeometry(er + .03, er + .03, R + .012 - zf, 32), mBody, face, 0, 0, (zf + R + .012) / 2); bezel.rotation.x = Math.PI / 2;
  const lens = new THREE.Mesh(new THREE.CircleGeometry(er, 40), new THREE.MeshBasicMaterial({ map: a.faceTex })); lens.position.z = R + .014; face.add(lens);
  part(new THREE.TorusGeometry(er + .015, .02, 10, 40), mBody, face, 0, 0, R + .012);
  buildWorkerHat(a, R, mOwner);
}
// A hard hat that stands up from the head: a glossy shell on a dark headband, a brim with a long, bent-down peak at the
// front and a narrow lip elsewhere, three ridges, and a badge in the parent's color.
function buildWorkerHat(a, R, mOwner) {
  const H = WORKER_HAT, yb = R * H.base, rb = R * H.width, hh = R * H.height;
  const hat = a.hat = new THREE.Group(); a.head.add(hat);
  const mHat = new THREE.MeshPhysicalMaterial({ color: WORKER_WEAR.hat, roughness: .22, metalness: 0, clearcoat: .7, clearcoatRoughness: .12, side: THREE.DoubleSide });
  const shell = part(new THREE.SphereGeometry(1, 40, 16, 0, Math.PI * 2, 0, Math.PI / 2), mHat, hat, 0, yb, 0); shell.scale.set(rb, hh, rb);
  part(new THREE.CylinderGeometry(rb * .96, rb * .96, .035, 40, 1, true), M(WORKER_WEAR.band, { roughness: .6, side: THREE.DoubleSide }), hat, 0, yb - .012, 0);
  // The brim: a ring whose outer edge reaches further at the front (+y in the shape is the front), tucked under the shell.
  const outline = new THREE.Shape(), N = 64;
  for (let i = 0; i <= N; i++) { const t = i / N * Math.PI * 2, r = rb + .025 + H.peak * Math.pow(Math.max(0, Math.sin(t)), 2);
    if (i) outline.lineTo(Math.cos(t) * r, Math.sin(t) * r); else outline.moveTo(Math.cos(t) * r, Math.sin(t) * r); }
  const hole = new THREE.Path(); hole.absarc(0, 0, rb - .03, 0, Math.PI * 2, true); outline.holes.push(hole);
  const geo = new THREE.ExtrudeGeometry(outline, { depth: H.thick, bevelEnabled: false, curveSegments: 48 });
  geo.rotateX(Math.PI / 2);   // the shape's front faces +z; the thickness hangs below the rim
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) { const z = pos.getZ(i); if (z > rb * .8) pos.setY(i, pos.getY(i) - (z - rb * .8) * H.droop); }   // the peak bends down
  geo.computeVertexNormals();
  part(geo, mHat, hat, 0, yb + .012, 0);
  // Ridges: one down the middle and a smaller one each side, laid on the shell's curve.
  [[0, .065], [-.38, .045], [.38, .045]].forEach(([d, tube]) => {
    const k = Math.sqrt(1 - d * d), ridge = part(new THREE.TorusGeometry(1, tube, 8, 40, Math.PI), mHat, hat, d * rb, yb, 0);
    ridge.rotation.y = Math.PI / 2; ridge.scale.set(rb * k, hh * k, rb);
  });
  const t = .38, ny = Math.sin(t) / hh, nz = Math.cos(t) / rb, n = Math.hypot(ny, nz);
  const badge = part(new THREE.CylinderGeometry(.05, .05, .014, 20), mOwner, hat, 0, yb + hh * Math.sin(t) + .022 * ny / n, rb * Math.cos(t) + .022 * nz / n);
  badge.rotation.x = Math.atan2(nz, ny);
}
// Work clothes: khaki trousers over the lower body with a front pocket in the parent's color, and a tool belt whose buckle is the status light.
function buildWorkerWear(a, S, mTrim, mAcc, mOwner) {
  const y = S.R * .75, r = bodyRadius(S, y / S.h) + .012, khaki = M(WORKER_WEAR.khaki, { roughness: .9 }), dark = M(WORKER_WEAR.khakiDark, { roughness: .9 });
  const pts = []; for (let i = 0; i <= 12; i++) { const yy = y * i / 12; pts.push(new THREE.Vector2(Math.max(bodyRadius(S, yy / S.h) + .008, .001), yy)); }
  part(new THREE.LatheGeometry(pts, 32), khaki, a.pivot);
  const py = y - .15; part(roundedBox(.15, .11, .02, .02, .008), mOwner, a.pivot, 0, py, bodyRadius(S, py / S.h) + .01);
  part(new THREE.CylinderGeometry(r, r + .006, .085, 32), mTrim, a.pivot, 0, y, 0);
  part(new THREE.BoxGeometry(.13, .1, .03), mTrim, a.pivot, 0, y, r + .01);
  const light = part(new THREE.CylinderGeometry(.035, .035, .02, 16), a.lightMat, a.pivot, 0, y, r + .027, false); light.rotation.x = Math.PI / 2;
  [-1, 1].forEach(s => { const ang = s * 1.0, pouch = new THREE.Group(); pouch.position.set(Math.sin(ang) * (r + .03), y - .03, Math.cos(ang) * (r + .03)); pouch.rotation.y = ang; a.pivot.add(pouch);
    part(roundedBox(.11, .12, .06, .02, .01), dark, pouch); part(new THREE.BoxGeometry(.115, .035, .065), mTrim, pouch, 0, .045, 0); });
  const tool = new THREE.Group(), ang = 2.3; tool.position.set(Math.sin(ang) * (r + .025), y, Math.cos(ang) * (r + .025)); tool.rotation.y = ang; a.pivot.add(tool);
  part(new THREE.CylinderGeometry(.022, .022, .09, 10), mAcc, tool, 0, .04, 0); part(new THREE.CylinderGeometry(.008, .008, .1, 6), mats.steel, tool, 0, -.05, 0);
}

function buildAnimal(a, animal, fur) {
    const species = petSpecies(a), pale = M(animal.muzzle, { roughness: .95 }), pink = M('#DCA7A1', { roughness: .95 }), ink = M('#25202A', { roughness: .65 });
    const oval = (parent, material, x,y,z, sx,sy,sz) => { const o = part(new THREE.SphereGeometry(1,16,12), material,parent,x,y,z); o.scale.set(sx,sy,sz); return o; };
    const trimmed = species === 'maltese';
    oval(a.head,fur,0,.015,0,trimmed ? .32 : .37,trimmed ? .30 : .33,.28);
    // A low, swept fringe softens Lumi's crown without adding bulk around the eyes.
    if (trimmed) {
      [-1, 0, 1].forEach(i => {
        const tuft = oval(a.head,fur,i*.065,.285-Math.abs(i)*.012,.025,.06,.055,.13);
        tuft.rotation.z = -.25 + i*.12;
      });
    }
    [-1,1].forEach(side => {
      const ear = new THREE.Group(); a.head.add(ear); a.ears.push(ear);
      ear.position.set(side*.29, species==='maltese' ? .07 : .24, -.035);
      if(species==='rabbit') { oval(ear,fur,side*.035,.25,0,.095,.32,.075); oval(ear,pink,side*.035,.25,.063,.052,.23,.018); }
      else if(species==='maltese') { oval(ear,fur,side*.055,-.12,.005,.115,.22,.09); oval(ear,pale,side*.06,-.15,.045,.09,.18,.055); }
      else if(species==='cat'||species==='raccoon') { const outer=part(new THREE.ConeGeometry(.14,.27,3),fur,ear,0,.075,0); outer.rotation.y=Math.PI; const inner=part(new THREE.ConeGeometry(.075,.16,3),pink,ear,0,.08,.066); inner.rotation.y=Math.PI; }
      else if(species==='bear') { oval(ear,fur,0,.035,0,.14,.14,.075); oval(ear,pink,0,.035,.063,.085,.085,.018); }
      else { oval(a.head,fur,side*.06,.32,-.02,.06,.13,.06); }
    });
    if(species==='raccoon') [-1,1].forEach(side => { const mask=oval(a.head,ink,side*.14,.04,.245,.15,.105,.055); mask.rotation.z=side*.2; });
    a.animalEyes = [-1,1].map(side => {
      const eye = new THREE.Group(); a.head.add(eye); eye.position.set(side*.135,.055,.263);
      oval(eye,M('#FFFDF8'),0,0,0,.07,.088,.035); oval(eye,ink,side*-.005,0,.032,.045,.064,.023); oval(eye,M('#FFFFFF'),-.013,.026,.052,.014,.019,.01);
      return eye;
    });
    if(species==='duck') { oval(a.head,pale,0,-.1,.3,.19,.062,.15); }
    else { [-1,1].forEach(side=>oval(a.head,pale,side*(trimmed ? .045 : .065),-.09,.255,trimmed ? .078 : .108,trimmed ? .06 : .083,trimmed ? .06 : .075)); oval(a.head,ink,0,-.065,trimmed ? .32 : .334,.045,.032,.026); }
    // A small curved mouth changes with the state, independently of the robot screen faces.
    const curve=new THREE.QuadraticBezierCurve3(new THREE.Vector3(-.045,0,0),new THREE.Vector3(0,-.035,0),new THREE.Vector3(.045,0,0));
    a.animalMouth=part(new THREE.TubeGeometry(curve,12,.009,6,false),ink,a.head,0,-.165,species==='duck'?.38:.306);
    if(species==='cat') [-1,1].forEach(side=> { for(let i=0;i<2;i++){const w=part(new THREE.BoxGeometry(.14,.006,.006),ink,a.head,side*.24,-.09-i*.04,.265);w.rotation.z=side*(i?.15:-.15);} });
    a.tail=new THREE.Group(); a.tail.position.set(0,.18,-.18); a.pivot.add(a.tail);
    if(species==='cat'||species==='raccoon') {
      for(let i=0;i<7;i++) oval(a.tail,species==='raccoon'&&i%2?ink:fur,.08+i*.055,i*.075,-.12-i*.055,species==='raccoon'?.1:.05,.075,.075);
    } else if(species==='maltese') { for(let i=0;i<6;i++) {const angle=i*.45;oval(a.tail,fur,.12+Math.sin(angle)*.12,.04+i*.04,-.15-Math.cos(angle)*.12,.095,.08,.08);} }
    else oval(a.tail,fur,0,.03,-.15,.13,.12,.12);

}

function drawAnimalFace(a) {
  const st = a.faceErrorUntil > a.animT ? 'error' : a.state;
  const open = a.blink > 0 ? .08 : st === 'idle' ? .65 : st === 'done' ? .55 : st === 'waiting' ? 1.15 : 1;
  a.animalEyes.forEach(eye => { eye.scale.y = open; eye.rotation.z = st === 'error' ? (eye.position.x > 0 ? -.15 : .15) : 0; });
  a.animalMouth.rotation.z = st === 'error' ? Math.PI : 0;
  a.ears.forEach((ear, i) => { ear.rotation.z = (i ? 1 : -1) * (st === 'waiting' ? -.1 : st === 'idle' ? .12 : .03); });
  a.tail.rotation.y = Math.sin(a.animT * (st === 'done' ? 7 : 2)) * (st === 'done' ? .35 : .08);
}

function hexA(hex, alpha) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`; }
// One big eye on a round lens. The lens maps the whole canvas onto a circle, so it draws in a square 256 x 256 space.
function drawWorkerEye(a) {
  const x = a.faceCtx, L = a.look, t = a.animT, st = a.faceErrorUntil > t ? 'error' : a.state, col = FACE_COLORS[st], glow = st === 'error' ? '#E5534B' : STATUS[st].hex;
  const happy = st === 'done', lost = !!a.stuck && a.busy && st !== 'waiting' && st !== 'error';
  let look = { x: 0, y: 0 }, open = 1, iris = 52;
  if (st === 'thinking') look = { x: 22, y: -24 };
  if (st === 'working') { open = .62; look = { x: Math.sin(t * 1.6) * 26, y: 8 }; }
  if (st === 'waiting') iris = 62 + 4 * Math.sin(t * 6);
  if (st === 'idle') { open = .4 + .06 * Math.sin(t * .8); look.y = 10; }
  if (st === 'error') { open = .78; look = { x: -6, y: 6 }; }
  if (lost) { look = { x: -24, y: -14 }; open = .9; }
  if (a.pose === 'frozen') { look = { x: 0, y: 0 }; open = 1; }   // gone quiet: staring straight ahead
  if (a.blink > 0 && !happy) open = .08;
  x.save(); x.fillStyle = '#0C1216'; x.fillRect(0, 0, 256, 200); x.scale(1, 200 / 256);
  const g = x.createRadialGradient(128, 128, 40, 128, 128, 128); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, hexA(glow, st === 'waiting' ? .3 + .15 * Math.sin(t * 6) : .22));
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  x.lineCap = 'round';
  if (happy) { x.strokeStyle = col; x.lineWidth = 20; x.beginPath(); x.arc(128, 156, 54, Math.PI * 1.15, Math.PI * 1.85); x.stroke(); }
  else {
    const cx = 128 + look.x, cy = 128 + look.y;
    x.fillStyle = col; x.beginPath(); x.arc(cx, cy, iris, 0, 7); x.fill();
    x.fillStyle = '#0C1216'; x.beginPath(); x.arc(cx + look.x * .2, cy + look.y * .2, iris * .46, 0, 7); x.fill();
    x.fillStyle = '#FFFFFF'; x.beginPath(); x.arc(cx - iris * .32, cy - iris * .38, iris * .17, 0, 7); x.fill();
    // The eyelid is the body's own color sliding down; it slants when something went wrong.
    const edge = 256 * (1 - open), slant = st === 'error' ? 30 : 0;
    if (edge > 2 || slant) {
      x.fillStyle = L.color; x.beginPath(); x.moveTo(-4, -4); x.lineTo(260, -4); x.lineTo(260, edge + slant); x.quadraticCurveTo(128, edge + 26, -4, edge - slant); x.closePath(); x.fill();
      x.strokeStyle = L.trim; x.lineWidth = 8; x.beginPath(); x.moveTo(-4, edge - slant); x.quadraticCurveTo(128, edge + 26, 260, edge + slant); x.stroke();
    }
  }
  x.strokeStyle = hexA(col, st === 'waiting' ? .55 + .4 * Math.sin(t * 8) : .45); x.lineWidth = 8; x.beginPath(); x.arc(128, 128, 118, 0, 7); x.stroke();
  x.fillStyle = col;
  if (lost) { x.fillStyle = LOST; x.globalAlpha = .75 + .25 * Math.sin(t * 5); x.font = '700 64px "Bricolage Grotesque", sans-serif'; x.textAlign = 'center'; x.fillText('?', 196, 92); x.textAlign = 'left'; x.globalAlpha = 1; }
  else if (st === 'thinking') { for (let k = 0; k < 3; k++) { x.globalAlpha = (Math.floor(t * 3) % 3) === k ? 1 : .35; x.beginPath(); x.arc(100 + k * 28, 218, 9, 0, 7); x.fill(); } x.globalAlpha = 1; }
  else if (st === 'idle') { x.font = '700 30px "IBM Plex Sans", sans-serif'; ['z', 'Z'].forEach((z, k) => { const u = (t * .35 + k * .5) % 1; x.globalAlpha = Math.sin(u * Math.PI); x.fillText(z, 168 + k * 20 + u * 10, 80 - u * 40); }); x.globalAlpha = 1; }
  else if (st === 'working') { x.fillStyle = hexA(col, .55); for (let k = 0; k < 3; k++) { const w = 24 + ((k * 37 + Math.floor(t * 4) * 13) % 40); x.fillRect(128 - w / 2, 200 + k * 10, w, 5); } }
  x.restore(); a.faceTex.needsUpdate = true;
}
function drawFace(a) {
  if (a.animalEyes) { drawAnimalFace(a); return; }
  if (a.worker) { drawWorkerEye(a); return; }
  const x = a.faceCtx, W = 256, H = 200, L = a.look, t = a.animT;
  const st = a.faceErrorUntil > t ? 'error' : a.state, col = FACE_COLORS[st], glow = st === 'error' ? '#E5534B' : STATUS[st].hex;
  x.fillStyle = '#0C1216'; x.fillRect(0, 0, W, H);
  const g = x.createRadialGradient(W / 2, H / 2, 30, W / 2, H / 2, 170); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, hexA(glow, st === 'waiting' ? .28 + .14 * Math.sin(t * 6) : .2));
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = 'rgba(255,255,255,.035)'; for (let y = 0; y < H; y += 4) x.fillRect(0, y, W, 1);
  x.strokeStyle = L.trim; x.lineWidth = 8; rrect(x, 4, 4, W - 8, H - 8, 26); x.stroke();
  let look = { x: 0, y: 0 }, open = 1;
  const happy = st === 'done', lost = !!a.stuck && a.busy && st !== 'waiting' && st !== 'error';
  if (st === 'thinking') look = { x: 12, y: -16 };
  if (st === 'working') { open = .55; look = { x: Math.sin(t * 1.6) * 12, y: 4 }; }
  if (st === 'waiting') open = 1.25;
  if (st === 'idle') { open = .32 + .06 * Math.sin(t * .8); look.y = 6; }
  if (st === 'error') { open = .85; look = { x: -4, y: 2 }; }
  if (lost) { look = { x: -12, y: -8 }; open = .9; }
  if (a.pose === 'frozen') { look = { x: 0, y: 0 }; open = 1; }   // gone quiet: staring straight ahead
  if (a.blink > 0 && !happy) open = .08;
  x.fillStyle = col; x.strokeStyle = col; x.lineCap = 'round'; x.lineJoin = 'round';
  [[96, 92], [160, 92]].forEach(([ex, ey], i) => {
    const cx = ex + look.x, cy = ey + look.y;
    if (happy) { x.lineWidth = L.face === 'minimal' ? 7 : 10; x.beginPath(); x.arc(cx, cy + 8, 18, Math.PI * 1.1, Math.PI * 1.9); x.stroke(); return; }
    if (L.face === 'pixel') { const rows = Math.max(1, Math.round(6 * open)), px = 8; for (let r = 0; r < rows; r++) for (let q = 0; q < 4; q++) x.fillRect(cx - 16 + q * px, cy - rows * px / 2 + r * px, px - 2, px - 2); }
    else if (L.face === 'anime') {
      const ry = Math.max(3, 26 * open);
      x.beginPath(); x.ellipse(cx, cy, 22, ry, 0, 0, Math.PI * 2); x.fill();
      if (ry > 8) { x.fillStyle = '#0C1216'; x.beginPath(); x.ellipse(cx + look.x * .15, cy + 3, 11, Math.min(14, ry * .55), 0, 0, Math.PI * 2); x.fill();
        x.fillStyle = '#FFFFFF'; x.beginPath(); x.arc(cx - 7, cy - 8, 5, 0, 7); x.fill(); x.beginPath(); x.arc(cx + 6, cy + 6, 2.5, 0, 7); x.fill(); x.fillStyle = col; }
    }
    else if (L.face === 'minimal') { if (open < .5) { x.lineWidth = 7; x.beginPath(); x.moveTo(cx - 13, cy); x.lineTo(cx + 13, cy); x.stroke(); } else { x.beginPath(); x.arc(cx, cy, 9 * Math.min(1.3, open), 0, 7); x.fill(); } }
    else { const h = Math.max(5, 46 * open); rrect(x, cx - 15, cy - h / 2, 30, h, Math.min(15, h / 2)); x.fill(); }
    if (st === 'error' && L.face !== 'minimal') { x.lineWidth = 6; x.beginPath(); const s = i ? -1 : 1; x.moveTo(cx - 16, cy - 30 - s * 5); x.lineTo(cx + 16, cy - 30 + s * 5); x.stroke(); }
  });
  x.lineWidth = 6;
  const mx = 128 + look.x * .4, my = 142;
  if (happy) { x.beginPath(); x.arc(mx, my - 12, 18, Math.PI * .15, Math.PI * .85); x.stroke(); }
  else if (st === 'error') { x.beginPath(); x.arc(mx, my + 10, 16, Math.PI * 1.2, Math.PI * 1.8); x.stroke(); }
  else if (st === 'waiting') { x.beginPath(); x.ellipse(mx, my, 8, 10, 0, 0, 7); x.stroke(); }
  else if (st === 'thinking') { x.beginPath(); x.moveTo(mx - 6, my); x.lineTo(mx + 10, my - 3); x.stroke(); }
  else if (st === 'idle') { x.beginPath(); x.moveTo(mx - 8, my); x.lineTo(mx + 8, my); x.stroke(); }
  if (lost) { x.fillStyle = LOST; x.globalAlpha = .75 + .25 * Math.sin(t * 5); x.font = '700 60px "Bricolage Grotesque", sans-serif'; x.textAlign = 'center'; x.fillText('?', 214, 86); x.textAlign = 'left'; x.globalAlpha = 1; x.fillStyle = col; }
  else if (st === 'thinking') { for (let k = 0; k < 3; k++) { x.globalAlpha = (Math.floor(t * 3) % 3) === k ? 1 : .35; x.beginPath(); x.arc(196 + k * 16, 42, 6, 0, 7); x.fill(); } x.globalAlpha = 1; }
  if (st === 'waiting') { x.globalAlpha = .7 + .3 * Math.sin(t * 8); x.font = '700 64px "Bricolage Grotesque", sans-serif'; x.textAlign = 'center'; x.fillText('!', 214, 88); x.textAlign = 'left'; x.globalAlpha = 1; }
  if (st === 'idle') { x.font = '700 22px "IBM Plex Sans", sans-serif'; ['z', 'Z'].forEach((z, k) => { const u = (t * .35 + k * .5) % 1; x.globalAlpha = Math.sin(u * Math.PI); x.fillText(z, 190 + k * 16 + u * 10, 70 - u * 40); }); x.globalAlpha = 1; }
  if (st === 'error') { x.fillStyle = '#8FD3FF'; x.beginPath(); const sy = 40 + ((t * 30) % 30); x.moveTo(206, sy); x.quadraticCurveTo(216, sy + 16, 206, sy + 20); x.quadraticCurveTo(196, sy + 16, 206, sy); x.fill(); }
  if (st === 'working') { x.fillStyle = hexA(col, .55); for (let k = 0; k < 3; k++) { const w = 20 + ((k * 37 + Math.floor(t * 4) * 13) % 40); x.fillRect(40, 160 + k * 9, w, 4); } }
  a.faceTex.needsUpdate = true;
}

// A small picture of an agent's head, for toasts, the agent list and the Mac banners.
// Drawn once per look and mood with its own tiny renderer, then cached.
let faceRig = null;
const faceCache = new Map();
function faceShot(a, mood = 'done') {
  if (!a || !a.head || a.gone) return '';
  const id = `${a.id}|${mood}`, key = `${uiPrefs.crew}|${a.color}|${JSON.stringify(a.look)}`, hit = faceCache.get(id);
  if (hit && hit.key === key) return hit.url;
  try {
    if (!faceRig) {
      const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); r.setPixelRatio(2); r.setSize(96, 96, false);
      const sc = new THREE.Scene(), key = new THREE.DirectionalLight(0xffffff, .75); key.position.set(1.5, 2, 3);
      sc.add(new THREE.HemisphereLight(0xffffff, 0x888888, 1), key);
      faceRig = { r, sc, cam: new THREE.PerspectiveCamera(28, 1, .1, 20) };
    }
    const { r, sc, cam } = faceRig, was = [a.state, a.blink, a.faceErrorUntil];
    a.state = mood; a.blink = 0; a.faceErrorUntil = -1; drawFace(a);
    [a.state, a.blink, a.faceErrorUntil] = was;
    const head = a.head.clone(); head.position.set(0, 0, 0); head.rotation.set(0, -.35, 0); sc.add(head);
    const box = new THREE.Box3().setFromObject(head), c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    cam.position.set(c.x, c.y + size.y * .1, c.z + Math.max(size.x, size.y) * .52 / Math.tan(THREE.MathUtils.degToRad(14))); cam.lookAt(c);
    r.render(sc, cam); sc.remove(head);
    const url = r.domElement.toDataURL('image/png');
    drawFace(a);   // back to its real face
    faceCache.set(id, { key, url });
    return url;
  } catch (_) { return ''; }
}
const faceImg = a => { const url = faceShot(a); return url ? `<img class="av-face" src="${url}" alt="">` : esc(a.name[0] || '?'); };
// The desktop app shows these faces on its "done" and "needs you" banners. The browser-only office ignores them.
const sentFaces = new Map();
function sendFaces(a) {
  if (!a.live || a.kind !== 'main' || !a.sessionId) return;
  for (const mood of ['done', 'waiting']) {
    const url = faceShot(a, mood), k = `${a.sessionId}|${mood}`;
    if (!url || sentFaces.get(k) === url) continue;
    sentFaces.set(k, url);
    fetch(url).then(r => r.blob()).then(png => officeAuth.fetch(`/api/face/${encodeURIComponent(a.sessionId)}/${mood}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png })).catch(() => {});
  }
}

// A sprite always faces the camera. Measure its space in screen pixels too: in Plan, moving
// a tag higher in the room hardly moves it on the screen at all.
const tagPoint = new THREE.Vector3();
function tagScreen(obj) {
  const p = obj.getWorldPosition(tagPoint).applyMatrix4(camera.matrixWorldInverse);
  const px = vo.h * camera.projectionMatrix.elements[5] / (-2 * p.z);
  p.applyMatrix4(camera.projectionMatrix);
  return { x: (1 + p.x) * vo.w / 2, y: (1 - p.y) * vo.h / 2, px };
}
const tagOverlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
function layoutAgentTags(dt) {
  camera.updateWorldMatrix(true, false);
  const taken = [], tags = [];
  for (const a of agents) {
    a.tagStem.visible = false;
    if (!a.g.visible) { a.tagRect = null; continue; }
    const anchor = tagScreen(a.label), head = tagScreen(a.head), feet = tagScreen(a.g);
    if (anchor.px <= 0 || head.px <= 0 || a.appear <= 0 || anchor.x < 0 || anchor.x > vo.w) {
      a.tagRect = null; a.label.visible = false;
      if (a.bub) a.bub.visible = false;
      continue;
    }
    const unit = anchor.px * a.g.scale.y, r = head.px * a.g.scale.y * .5;
    // topY includes ears, hard hats and antennas. Their height matters most side-on.
    const crown = a.topY - (LEG + a.head.position.y) * a.rig.scale.y;
    const top = Math.min(head.y - r, a.beacon.visible ? tagScreen(a.beacon).y - .18 * unit
      : head.y - (crown + .08) * unit * Math.sin(cam.phi));
    const bottom = Math.max(head.y, feet.y) + r;
    const body = { left: head.x - r, right: head.x + r, top, bottom };
    taken.push(body);
    // Reactions still need to avoid heads when the user turns the name tags off.
    if (!a.label.visible && !a.bub?.visible) { a.tagRect = null; continue; }
    const priority = a === selected ? 3 : a.state === 'waiting' || a.bub?.visible ? 2 : a.kind === 'main' ? 1 : 0;
    tags.push({ a, anchor, unit, body, priority });
  }
  if (!tags.length) return;
  const panels = [liftEl, detail, panel, $('.topbar'), needsEl, headsupEl].filter(el => !el.hidden).map(el => el.getBoundingClientRect());
  // Give the selected bot and anyone asking for help first choice of space.
  tags.sort((a, b) => b.priority - a.priority);
  for (const tag of tags) {
    const { a } = tag;
    a.tagRect = a.label.visible ? placeAgentTag(tag, taken, panels, dt) : null;
    a.label.visible = !!a.tagRect;
    if (a.tagRect) taken.push(a.tagRect);
  }
  // Reserve all names before adding reactions. A burst must not displace another bot's tag.
  taken.push(...panels);
  for (const tag of tags) if (tag.a.bub?.visible) placeReaction(tag, taken);
}

function placeReaction({ a, anchor, body }, taken) {
  const b = a.bub, p = tagScreen(b), unit = p.px * a.g.scale.y;
  // Reserve the settled size throughout the pop so it doesn't switch sides mid-animation.
  const size = 1.45 * (BUB[a.bubKind].scale || 1), pop = Math.min(1, b.scale.y / size);
  const maxH = Math.min(84, size * unit), angle = b.material.rotation;
  const above = Math.min(body.top, a.tagRect?.top ?? Infinity) - 2;
  const below = Math.max(body.bottom, a.tagRect?.bottom ?? 0) + 2;
  // Prefer a slightly smaller burst above the name. On a phone the card can
  // occupy that whole area, so also try beside the head and below the chair.
  for (const overhead of [true, false]) for (const k of [1, .8, .65]) {
    const h = maxH * k;
    if (h <= 0 || pop <= 0) break;
    const pad = h * (a.bubKind === 'heard' ? .11 : a.bubKind === 'fail' ? .06 : 0);
    const rx = h + pad, ry = h / 2 + pad;
    const x = clamp(anchor.x, rx, vo.w - rx);
    const spots = overhead ? [[x, above - ry], [x, above - 3 * ry - 2]] :
      [[body.left - rx - 2, body.top + ry], [body.right + rx + 2, body.top + ry],
       [x, below + ry], [x - rx - 12, above - ry], [x + rx + 12, above - ry]];
    for (const [cx, cy] of spots) {
      const rect = { left: cx - rx, right: cx + rx, top: cy - ry, bottom: cy + ry };
      if (rect.left < 0 || rect.right > vo.w || rect.top < 0 || rect.bottom > vo.h || taken.some(t => tagOverlap(t, rect))) continue;
      // Three rotates the offset around the sprite origin. Undo that rotation to keep the
      // centre of a shaking reaction inside its reserved space.
      const dx = cx - p.x, dy = cy - p.y, c = Math.cos(angle), s = Math.sin(angle), height = h * pop;
      b.scale.set(2 * height / unit, height / unit, 1);
      b.center.set(.5 - (c * dx - s * dy) / (2 * height), .5 + (s * dx + c * dy) / height);
      taken.push(rect);
      return;
    }
  }
  b.visible = false;
}

function placeAgentTag({ a, anchor, unit, body: { top, bottom } }, taken, panels, dt) {
  const w = Math.min(unit * 5, clamp(unit * 2.8, 92 * a.appear, 168 * a.appear)), h = w / 4;
  const compact = w < 136 * a.appear;
  if (a.tagCompact !== compact) { a.tagCompact = compact; a.labelDirty = true; }
  const near = taken.filter(b => anchor.x - w / 2 < b.right && anchor.x + w / 2 > b.left);
  // Try a second row, then the space below the chair. In a crowd leave the
  // remaining names in the Agents list instead of covering another face.
  for (const up of [true, false]) {
    const start = up ? top - h - 2 : bottom + 2;
    let y = start, hit;
    while ((hit = near.find(b => y < b.bottom && y + h > b.top))) {
      y = up ? hit.top - h - 1 : hit.bottom + 1;
      if (Math.abs(y - start) > 1.7 * h) break;
    }
    if (hit || y < 0 || y + h > vo.h) continue;
    // Slide the tag clear of a panel edge only if it still points to this bot.
    let left = clamp(anchor.x - w / 2, 0, vo.w - w);
    for (const b of panels) {
      if (y >= b.bottom || y + h <= b.top || left >= b.right || left + w <= b.left) continue;
      if (up && anchor.x >= b.left && anchor.x <= b.right && b.bottom + h <= top) y = b.bottom;
      else left = anchor.x > b.right ? b.right + 3 : b.left - w - 3;
    }
    const fits = r => r.left + 4 <= anchor.x && anchor.x <= r.right - 4 &&
      !taken.some(b => tagOverlap(r, b)) && !panels.some(b => tagOverlap(r, b));
    if (!fits({ left, right: left + w, top: y, bottom: y + h })) continue;
    // Ease back into a free space, but never slide through a head or another tag.
    const prev = a.tagRect;
    if (!reduced && dt > 0 && prev?.up === up) {
      const keep = Math.exp(-dt * 14);
      const x = left + (prev.left - left) * keep, t = y + (prev.top - y) * keep;
      const next = { left: x, right: x + w, top: t, bottom: t + h };
      if (next.right <= vo.w && next.bottom <= vo.h && fits(next)) { left = x; y = t; }
    }
    a.label.scale.set(w / unit, h / unit, 1);
    a.label.center.set((anchor.x - left) / w, (y + h - anchor.y) / h);
    // A short stem ties a staggered tag to the right head or chair.
    const length = Math.max(2, up ? top - y - h + 2 : y - bottom + 2), stem = a.tagStem;
    stem.visible = true; stem.position.copy(a.label.position);
    stem.scale.set(1.5 / unit, length / unit, 1);
    stem.center.y = ((up ? top : y + 2) - anchor.y) / length;
    stem.material.color.set(sceneT.dark ? '#253238' : '#FFFFFF');
    return { left, right: left + w, top: y, bottom: y + h, up };
  }
  return null;
}

function drawLabel(a) {
  a.tagSelected = a === selected;
  const x = a.L.x; x.clearRect(0, 0, 512, 128);
  x.fillStyle = sceneT.dark ? 'rgba(18,26,30,.9)' : 'rgba(255,255,255,.94)'; rrect(x, 6, 10, 500, 108, 30); x.fill();
  x.strokeStyle = a.tagSelected ? (sceneT.dark ? '#7D9BFF' : '#3D63DD') : (sceneT.dark ? '#253238' : '#DCE3E6');
  x.lineWidth = a.tagSelected ? 11 : 3; x.stroke();
  const compact = a.tagCompact;
  x.fillStyle = STATUS[a.state].hex; x.beginPath(); x.arc(46, 64, compact ? 19 : 15, 0, 7); x.fill();
  const cup = a.kind === 'main' && a.context, tw = cup ? 352 : 410;
  x.fillStyle = sceneT.dark ? '#E2EAED' : '#15212A'; x.font = `700 ${compact ? 62 : 40}px "Bricolage Grotesque", sans-serif`;
  x.fillText(fitText(x, a.name, tw), 76, compact ? 85 : 58);
  if (!compact) {
    x.fillStyle = sceneT.dark ? '#AEBFC6' : '#475862'; x.font = '400 32px "IBM Plex Sans", sans-serif';
    x.fillText(fitText(x, a.activity, tw), 76, 98);
  }
  // Memory as a coffee cup: full when the chat is fresh, draining as the context window fills.
  if (cup) { const left = 1 - ctxShare(a.context), X = 440, Y = 30, Wc = 40, Hc = 66, ink = sceneT.dark ? '#8C9DA5' : '#5B6A72';
    x.save(); rrect(x, X, Y, Wc, Hc, 8); x.clip(); x.fillStyle = ctxColor(a.context); x.fillRect(X, Y + Hc * (1 - left), Wc, Hc * left); x.restore();
    x.strokeStyle = ink; x.lineWidth = 4; rrect(x, X, Y, Wc, Hc, 8); x.stroke();
    x.beginPath(); x.arc(X + Wc + 2, Y + Hc * .45, 12, -Math.PI / 2, Math.PI / 2); x.stroke(); }
  a.L.t.needsUpdate = true; a.labelDirty = false;
}
const stateColor = a => a.state === 'idle' ? sceneT.screenOff : STATUS[a.state].hex;
function setAgentLook(a, patch) {
  a.look = { ...a.look, ...patch }; buildRig(a);
  agents.filter(s => s.parent === a).forEach(s => { s.look = internLook(a, s.color); buildRig(s); });
  a.labelDirty = true; saveAgentPrefs(a); sendFaces(a);
}
function setState(a, state, activity) {
  if (/failed|Denied/.test(activity || '')) a.faceErrorUntil = a.animT + 4;   // a worried face for a few seconds
  if (state === 'waiting' && a.state !== 'waiting') a.waitingSince = Date.now(); else if (state !== 'waiting') a.waitingSince = 0;
  a.state = state; a.activity = activity; a.labelDirty = true; uiDirty = true; detailDirty = true; updateScreen(a); }
function updateScreen(a) {
  if (a.gone) return; const c = stateColor(a);
  a.lapScreen.color.set(c);
  if (a.spot && a.spot.screen && !a.path.length && a.floor === curFloor) a.spot.screen.color.set(c);
}
function setAgentColor(a, hex) {
  a.color = hex; buildRig(a);
  if (a.home && a.home.owner === a && a.floor === curFloor) a.home.chairMat.color.set(hex);
  agents.filter(s => s.parent === a).forEach(s => { s.look = internLook(a, mix(hex, '#ffffff', .35)); setAgentColor(s, mix(hex, '#ffffff', .35)); });
  a.labelDirty = true; uiDirty = true; detailDirty = true; sendFaces(a);
}

/* ---------- events ---------- */
const BASE = 9 * 3600 + 41 * 60;
const clock = t => { const s = Math.floor(BASE + t); return [s / 3600 | 0, (s / 60 | 0) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':'); };
const feedEl = $('#feed');
const wallClock = ms => new Date(ms).toLocaleTimeString([], { hour12: false });
const stamp = e => e.at ? wallClock(e.at) : clock(e.t);
// Hook names are for developers; the feed says what happened in plain words (the hook name stays on hover).
const HOOK_WORDS = { SessionStart: 'Joined', SessionFound: 'Joined', SessionEnd: 'Left', UserPromptSubmit: 'Got a prompt', PreToolUse: 'Started',
  PostToolUse: 'Finished', PostToolUseFailure: 'Failed', PermissionRequest: 'Asked to run', PermissionResolved: 'Answered', Notification: 'Needs you',
  Stop: 'Done', SubagentStart: 'Subagent in', SubagentStop: 'Subagent out', PreCompact: 'Compacting', GoingInCircles: 'Going in circles', Quiet: 'Gone quiet',
  SameFile: 'Same file', Merged: 'Merged', Unstuck: 'Unstuck', Passed: 'Passed' };
const hookTag = (hook, warn) => `<code class="hook${warn ? ' warn' : ''}" title="${esc(hook)}">${esc(HOOK_WORDS[hook] || hook)}</code>`;
function emit(a, hook, detail, at) {
  const e = { t: simTime, at, hook, detail, a };
  a.log.unshift(e); a.log.length = Math.min(a.log.length, 6);
  const li = document.createElement('li');
  const warn = hook === 'Notification' || /denied/.test(detail);
  li.innerHTML = `<time>${stamp(e)}</time><div class="top">${hookTag(hook, warn)}<span class="by" style="--c:${a.color}" title="${esc(a.name)}">${esc(a.name)}</span></div><div class="what" title="${esc(detail)}">${esc(detail)}</div>`;
  feedEl.prepend(li); while (feedEl.children.length > 80) feedEl.lastChild.remove();
  if (a === selected) detailDirty = true;
}
