import assert from 'node:assert/strict';
import { between } from './office-source.mjs';
import vm from 'node:vm';
import test from 'node:test';
import THREE from 'three';

const source = between;
function setup() {
  const context = vm.createContext({ THREE, M: color => new THREE.MeshStandardMaterial({ color }) });
  vm.runInContext(source('const ANIMALS =', '// A look that stays'), context);
  vm.runInContext(source('function part(', 'function roundedBox'), context);
  vm.runInContext(source('function buildAnimal(', 'function hexA'), context);
  return { context, run: code => vm.runInContext(code, context) };
}

test('all six pet heads and tails have finite geometry and expressive faces', () => {
  const { context, run } = setup();
  for (const species of run('Object.keys(ANIMALS)')) {
    context.a = { name: 'Ada', look: { species }, head: new THREE.Group(), pivot: new THREE.Group(), ears: [], state: 'working', animT: 1, blink: 0 };
    run('buildAnimal(a, ANIMALS[petSpecies(a)], M(ANIMALS[petSpecies(a)].fur))');
    assert.equal(context.a.animalEyes.length, 2);
    for (const group of [context.a.head, context.a.tail]) group.traverse(o => {
      if (o.geometry) assert.ok([...o.geometry.attributes.position.array].every(Number.isFinite), species);
    });
    run('drawAnimalFace(a)'); const working = context.a.animalEyes[0].scale.y;
    context.a.blink = .1; run('drawAnimalFace(a)');
    assert.ok(context.a.animalEyes[0].scale.y < working);
    context.a.blink = 0; context.a.state = 'waiting'; run('drawAnimalFace(a)');
    assert.ok(context.a.animalEyes[0].scale.y > working);
    context.a.state = 'error'; run('drawAnimalFace(a)');
    assert.equal(context.a.animalMouth.rotation.z, Math.PI);
  }
});

test('default pets are stable between visits and invalid species fall back to a real pet', () => {
  const { context, run } = setup();
  context.a = { name: 'Ada', cwd: '/repo', look: {} };
  const species = run('petSpecies(a)');
  context.a.name = 'Renamed'; assert.equal(run('petSpecies(a)'), species);
  context.a.look.species = 'missing'; assert.equal(run('petSpecies(a)'), species);
  context.a.look.species = 'maltese'; assert.equal(run('petSpecies(a)'), 'maltese');
  context.sub = { name: 'Explorer', look: {}, parent: context.a };
  assert.equal(run('petSpecies(sub)'), 'maltese');
});

test('worker bodies are capsules: round at both ends, full width in the middle, every build shorter than a robot', () => {
  const context = vm.createContext({});
  vm.runInContext(source('const WORKER_BODIES =', 'const ANIMALS =') + source('function bodyRadius(', '// The parts that belong'), context);
  for (const [build, S] of Object.entries(vm.runInContext('WORKER_BODIES', context))) {
    const r = t => vm.runInContext(`bodyRadius(WORKER_BODIES.${build}, ${t})`, context);
    assert.equal(r(0), 0, build); assert.ok(r(1) < 1e-6, build);
    assert.ok(Math.abs(r(.5) - S.R) < 1e-9, build);
    for (const t of [.1, .2, .3]) assert.ok(Math.abs(r(t) - r(1 - t)) < 1e-9, `${build} is symmetric`);
    assert.ok(S.h < .78 + .07 + .54, `${build} is shorter than a robot's body and head`);
  }
});

test('the hard hat\'s peak stays above the status eye, and the hat stands up from the head, on every worker build', () => {
  const context = vm.createContext({});
  vm.runInContext(source('const WORKER_BODIES =', 'const ANIMALS ='), context);
  const { WORKER_BODIES, WORKER_HAT, WORKER_GEAR } = vm.runInContext('({ WORKER_BODIES, WORKER_HAT, WORKER_GEAR })', context);
  for (const [build, { R }] of Object.entries(WORKER_BODIES)) {
    context.R = R;
    const eye = vm.runInContext('workerEyeTop(R)', context), under = vm.runInContext(`workerPeakUnder(R, ${eye.z})`, context);
    assert.ok(under > eye.y + .005, `${build}: the peak would cover the eye`);
    // The shell is wider than the body where it sits, and its top clears the body's top.
    assert.ok(R * WORKER_HAT.width > Math.sqrt(R * R - (R * WORKER_HAT.base) ** 2) + .05, `${build}: the shell is not wider than the head`);
    assert.ok(R * (WORKER_HAT.base + WORKER_HAT.height) > R + .1, `${build}: the hat does not stand up from the head`);
  }
  assert.ok(!WORKER_GEAR.includes('headphones'), 'headphones would go through the hard hat');
});
