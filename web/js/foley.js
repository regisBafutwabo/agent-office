/* ---------- foley: the sounds an agent makes at work ---------- */
// Each sound is made on the spot with Web Audio (shaped noise and short tones), so there are no sound files.
// Every cue is (ctx, dest, t, opts): it plays into dest at time t on ctx's clock. opts.gain scales it (1 is its usual
// level) and opts.rng (0 to 1) varies it a little each time, so no two keys or steps sound quite the same.
// This file only makes the sounds. hear.js decides which ones play and when, so it can be swapped on its own.
const FOLEY = (() => {
  const noiseOf = new WeakMap();
  // One second of white noise per audio context, shared by every cue: each plays a random slice of it.
  function noise(ctx, rng) {
    let b = noiseOf.get(ctx);
    if (!b) {
      b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = rng() * 2 - 1;
      noiseOf.set(ctx, b);
    }
    return b;
  }
  const vary = (rng, by) => 1 + (rng() * 2 - 1) * by;
  // Once a sound has played, let go of its nodes, so nothing piles up in the audio graph.
  const tidy = (src, nodes) => { src.onended = () => nodes.forEach(n => n.disconnect()); };
  // Filtered noise that rises fast and falls away: the body of most sounds here. fall is the time to silence.
  function noiseHit(ctx, dest, t, { rng, type = 'bandpass', freq, to = freq, q = 1, peak, rise = .001, fall }) {
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), len = rise + fall;
    src.buffer = noise(ctx, rng); f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(freq, t); if (to !== freq) f.frequency.exponentialRampToValueAtTime(to, t + len);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + rise); g.gain.exponentialRampToValueAtTime(1e-4, t + len);
    src.connect(f).connect(g).connect(dest);
    src.start(t, rng() * (.98 - len)); src.stop(t + len + .01); tidy(src, [src, f, g]);
  }
  function toneHit(ctx, dest, t, { type = 'sine', freq, to = freq, peak, rise = .002, fall }) {
    const o = ctx.createOscillator(), g = ctx.createGain(), len = rise + fall;
    o.type = type; o.frequency.setValueAtTime(freq, t); if (to !== freq) o.frequency.exponentialRampToValueAtTime(to, t + len);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + rise); g.gain.exponentialRampToValueAtTime(1e-4, t + len);
    o.connect(g).connect(dest); o.start(t); o.stop(t + len + .01); tidy(o, [o, g]);
  }

  // A soft, low keyboard: a muted click, the keycap landing on a thock, and a faint tick as the key comes back up.
  // The space bar and Enter are bigger keys, so they sit lower and ring a little longer.
  const KEYS = { key: { pitch: 1, gain: 1, body: 1 }, backspace: { pitch: .93, gain: .95, body: 1 },
    enter: { pitch: .84, gain: 1.15, body: 1.3 }, space: { pitch: .7, gain: 1.1, body: 1.6 } };
  function keyStroke(ctx, dest, t, { kind = 'key', gain = 1, rng = Math.random } = {}) {
    const k = KEYS[kind] || KEYS.key, p = k.pitch * vary(rng, .07), v = gain * k.gain * vary(rng, .18);
    noiseHit(ctx, dest, t, { rng, freq: 2700 * p, q: 1.1, peak: .16 * v, fall: .022 });
    noiseHit(ctx, dest, t + .002, { rng, freq: 950 * p, q: 1.5, peak: .3 * v, fall: .045 * k.body });
    toneHit(ctx, dest, t + .002, { freq: 225 * p, to: 165 * p, peak: .08 * v, fall: .06 * k.body });
    if (kind === 'space') noiseHit(ctx, dest, t + .011, { rng, freq: 2100, q: 3, peak: .04 * v, fall: .02 });   // its stabilizer rattles a little
    noiseHit(ctx, dest, t + .07 + .04 * rng(), { rng, freq: 3600 * p, q: 1.2, peak: .05 * v, fall: .014 });
  }
  // Typing as a person does it: each word in a quick burst at its own speed, a longer gap before a space, now and then
  // a typo taken back with backspace, a new line, or a pause to think. Each stroke's dt is its time in seconds from
  // the start, and every stroke comes before `seconds` is up.
  function typingSchedule(rng = Math.random, seconds = 4) {
    const out = []; let t = 0, rest = 0;
    const gap = base => Math.max(.045, base * Math.exp((rng() + rng() + rng() - 1.5) * .5));   // near base, now and then much longer
    const add = (dt, kind) => { dt += rest; rest = 0; if (t + dt >= seconds) return false; t += dt; out.push({ dt: t, kind }); return true; };
    for (;;) {
      const pace = .13 * vary(rng, .25), n = 2 + Math.floor(rng() * 7);
      for (let i = 0; i < n; i++) if (!add(gap(pace), 'key')) return out;
      if (rng() < .08) {
        const k = 1 + Math.floor(rng() * 3);
        for (let i = 0; i < k; i++) if (!add(gap(i ? .1 : .35), 'backspace')) return out;
        for (let i = 0; i < k; i++) if (!add(gap(pace), 'key')) return out;
      }
      const line = rng() < .1;
      if (!add(gap(pace * 1.5), line ? 'enter' : 'space')) return out;
      if (line || rng() < .12) rest = .35 + rng() * (line ? 1.4 : .8);
    }
  }

  // A step on the floor: the heel's thud and the weight behind it, a knock from a wooden board, then the sole rolling
  // down to the toe. A run lands harder and quicker. The left and right foot are a touch apart, as people's are.
  const GROUND = { wood: { thud: 320, knock: 210, grit: 1800, gain: 1 }, carpet: { thud: 200, knock: 0, grit: 900, gain: .6 },
    concrete: { thud: 450, knock: 0, grit: 3200, gain: .9 } };
  function footstep(ctx, dest, t, { foot = 'L', pace = 'walk', surface = 'wood', gain = 1, rng = Math.random } = {}) {
    const g = GROUND[surface] || GROUND.wood, run = pace === 'run', p = (foot === 'L' ? .97 : 1.03) * vary(rng, .05);
    const v = gain * g.gain * (run ? 1.3 : 1) * vary(rng, .15), quick = run ? .7 : 1;
    noiseHit(ctx, dest, t, { rng, type: 'lowpass', freq: g.thud * p, q: .8, peak: .55 * v, rise: .003, fall: .09 * quick });
    toneHit(ctx, dest, t, { freq: 95 * p, to: 60 * p, peak: .3 * v, rise: .003, fall: .08 * quick });
    if (g.knock) toneHit(ctx, dest, t + .004, { type: 'triangle', freq: g.knock * p, to: g.knock * p * .9, peak: .06 * v, fall: .05 });
    noiseHit(ctx, dest, t + (run ? .025 : .05) + .02 * rng(), { rng, freq: g.grit * p, q: .9, peak: .1 * v * (run ? 1.3 : 1), rise: .004, fall: .05 * quick });
  }
  // Sliding into the chair after a sprint: soles scraping the floor, and a squeak of rubber.
  function skid(ctx, dest, t, { gain = 1, rng = Math.random } = {}) {
    const v = gain * vary(rng, .1);
    noiseHit(ctx, dest, t, { rng, freq: 2400, to: 800, q: 1.4, peak: .2 * v, rise: .02, fall: .38 });
    const o = ctx.createOscillator(), wob = ctx.createOscillator(), depth = ctx.createGain(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(1650 * vary(rng, .06), t); o.frequency.exponentialRampToValueAtTime(1150, t + .3);
    wob.frequency.value = 28; depth.gain.value = 45; wob.connect(depth).connect(o.frequency);
    f.type = 'bandpass'; f.frequency.value = 1500; f.Q.value = 4;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.05 * v, t + .03); g.gain.exponentialRampToValueAtTime(1e-4, t + .32);
    o.connect(f).connect(g).connect(dest); o.start(t); wob.start(t); o.stop(t + .33); wob.stop(t + .33); tidy(o, [o, wob, depth, f, g]);
  }
  // Turning a page at the library: the sheet sweeping over, the paper crinkling, and the page landing flat.
  function pageTurn(ctx, dest, t, { gain = 1, rng = Math.random } = {}) {
    const v = gain * vary(rng, .2);
    noiseHit(ctx, dest, t, { rng, freq: 900, to: 3200 * vary(rng, .15), q: .8, peak: .14 * v, rise: .07, fall: .2 });
    for (let i = 0; i < 3; i++) noiseHit(ctx, dest, t + .04 + .18 * rng(), { rng, type: 'highpass', freq: 4500, q: .7, peak: .04 * v, fall: .012 });
    noiseHit(ctx, dest, t + .24, { rng, type: 'lowpass', freq: 700, peak: .08 * v, fall: .06 });
  }
  return { keyStroke, typingSchedule, footstep, skid, pageTurn };
})();
