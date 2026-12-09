/* ---------- hearing the selected agent at work ---------- */
// The agent you've selected sounds like what it's doing: keys while it types, steps while it walks. Only that one, so
// the office stays quiet until you pick someone, and only while you can see it. foley.js makes the sounds.
const hearOn = () => uiPrefs.hear !== false;
const HEAR_GAIN = .6;                                              // with the camera close; the chimes stay louder
const HEAR_FAR = .35;                                              // a far camera still hears it, at this share
const HEAR_FADE = { in: .4, out: .4, hidden: .2 };                 // seconds: picking an agent, letting go or switching, the tab going away
const HEAR_LEAD = .05;                                             // each sound plays this late: the longest frame, so none is due in the past
// Its own random numbers, so listening never changes what the demo agents do next (the trailer seeds Math.random).
let hearSeed = Date.now() % 2147483647 || 1;
const hearRand = () => { hearSeed ^= hearSeed << 13; hearSeed ^= hearSeed >>> 17; hearSeed ^= hearSeed << 5; return (hearSeed >>> 0) / 4294967296; };

// The moments in (t0, t1] when a limb swinging as sin(w·t) is at the end of its swing, as you see it: arms and legs
// ease toward their pose (LIMB_EASE), which shows each end a little later. On sin = +1 the left leg is back, so the
// right foot is the one landing.
function swingEnds(t0, t1, w) {
  const lag = Math.atan(w * speed / LIMB_EASE) / w, out = [];
  for (let k = Math.ceil(w * (t0 - lag) / Math.PI - .5); ; k++) {
    const t = (Math.PI / 2 + k * Math.PI) / w + lag;
    if (t > t1) return out;
    if (t > t0) out.push([t, k % 2 ? 'L' : 'R']);
  }
}
// What each pose sounds like. A voice gets the stretch (t0, t1] of the agent's animation clock (a.animT) that this frame
// moved through, and a memory m that lasts as long as the pose, and returns the sounds due in that stretch as
// [time on that clock, cue in FOLEY, options]. Poses with no voice are quiet: thinking, waiting, idling, dancing.
// Every floor and the roof deck are planks, so steps land on wood.
const HEARD = {
  type(a, t0, t1, m) {
    m.keys ||= []; m.until ??= t0;
    while (m.until < t1) { for (const s of FOLEY.typingSchedule(hearRand, 6)) m.keys.push([m.until + s.dt, 'keyStroke', { kind: s.kind }]); m.until += 6; }
    const due = []; while (m.keys.length && m.keys[0][0] <= t1) due.push(m.keys.shift());
    return due;
  },
  read(a, t0, t1, m) {                                             // a page as it opens the book, then one now and then
    m.next ??= t0;
    if (m.next > t1) return [];
    const t = m.next; m.next = Math.max(m.next, t0) + 5 + 4 * hearRand();
    return [[t, 'pageTurn', {}]];
  },
  walk(a, t0, t1, m) {
    const S = a.sprint, skidding = !!S?.skid, due = skidding && !m.skid ? [[t1, 'skid', {}]] : [];
    m.skid = skidding;
    if (S && (S.hold > 0 || skidding)) return due;                 // crouched to go, or sliding: the feet stay put
    const pace = S ? 'run' : 'walk';
    return due.concat(swingEnds(t0, t1, STRIDE[pace]).map(([t, foot]) => [t, 'footstep', { foot, pace, surface: 'wood' }]));
  },
  pace: (a, t0, t1) => swingEnds(t0, t1, STRIDE.walk)              // softer as it slows to turn
    .map(([t, foot]) => [t, 'footstep', { foot, pace: 'walk', surface: 'wood', gain: Math.abs(Math.cos(t * PACE_RATE)) }]).filter(c => c[2].gain > .25),
};

// One set of nodes for each time you pick an agent: fade (coming and going) → near (camera distance) → pan → speakers.
// Letting go fades it out and drops it, so switching agents crossfades the two.
let hearing = null;                                                // { a, pose, m, fade, near, pan, mixIn } while the selected agent is heard
const audible = () => !document.hidden || renderer.xr.isPresenting;
function hearSelected(dt, sdt) {
  const a = hearOn() && selected && selected.g.visible && audible() && actx && actx.state === 'running' ? selected : null;
  if (hearing && hearing.a !== a) stopHearing(HEAR_FADE.out);
  if (!a) return;
  const now = actx.currentTime;
  if (!hearing) {
    const fade = actx.createGain(), near = actx.createGain(), pan = actx.createStereoPanner ? actx.createStereoPanner() : null;
    fade.connect(near).connect(pan || actx.destination); pan?.connect(actx.destination);
    fade.gain.setValueAtTime(0, now); fade.gain.linearRampToValueAtTime(1, now + HEAR_FADE.in);
    hearing = { a, fade, near, pan, pose: null, m: {}, mixIn: 0 };
    mixHearing(hearing, now, true);
  }
  const h = hearing;
  if ((h.mixIn -= dt) <= 0) { h.mixIn = .1; mixHearing(h, now); }
  const pose = animationPose(a, a.path.length > 0);
  if (pose !== h.pose) { h.pose = pose; h.m = {}; }
  const voice = HEARD[pose];
  if (!voice || !sdt) return;
  for (const [t, cue, opts] of voice(a, a.animT - sdt, a.animT, h.m))
    FOLEY[cue](actx, h.fade, Math.max(now, now + HEAR_LEAD + (t - a.animT) / speed), { gain: 1, rng: hearRand, ...opts });
}
// Closer is louder, and the sound leans toward the side of the screen the agent is on. In VR the page can't tell
// where you look, so it plays straight ahead.
const hearPos = new THREE.Vector3();
function mixHearing(h, now, at) {
  let near = 1, side = 0;
  if (!renderer.xr.isPresenting) {
    hearPos.copy(worldPos(h.a)); near = clamp(14 / camera.position.distanceTo(hearPos), HEAR_FAR, 1);
    side = clamp(hearPos.project(camera).x, -1, 1) * .6;
  }
  if (at) { h.near.gain.value = HEAR_GAIN * near; if (h.pan) h.pan.pan.value = side; return; }
  h.near.gain.setTargetAtTime(HEAR_GAIN * near, now, .1);
  h.pan?.pan.setTargetAtTime(side, now, .1);
}
// Fades from wherever the sound is now, so letting go mid-fade-in never jumps. Sounds already playing end inside the fade.
function stopHearing(seconds) {
  if (!hearing) return;
  const { fade, near, pan } = hearing, g = fade.gain, now = actx.currentTime, v = g.value; hearing = null;
  g.cancelScheduledValues(now); g.setValueAtTime(v, now); g.linearRampToValueAtTime(0, now + seconds);
  setTimeout(() => { fade.disconnect(); near.disconnect(); pan?.disconnect(); }, seconds * 1000 + 100);
}
document.addEventListener('visibilitychange', () => { if (!audible()) stopHearing(HEAR_FADE.hidden); });
$('#opt-hear').checked = hearOn();
$('#opt-hear').onchange = e => { uiPrefs.hear = e.target.checked; saveUi(); if (e.target.checked) audio(); };
