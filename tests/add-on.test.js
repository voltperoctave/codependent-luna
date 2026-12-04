import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const Luna = runInNewContext(read('../vendor/luna.global.js') + '\nLuna', {
  console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Blob, File, setTimeout, clearTimeout, queueMicrotask,
  atob, btoa, structuredClone, performance,
});
globalThis.Luna = Luna;
await import('../logic.js');
const C = globalThis.Codependent;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-3, `${msg}: ${a} vs ${b}`);
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

test('mapping: follow, invert, ranges, curves and switches', () => {
  const link = { sourceMin: 0, sourceMax: 1 };
  near(C.mapValue(0.25, link, { mode: 'follow', min: 0, max: 1 }), 0.25, 'follow');
  near(C.mapValue(0.25, link, { mode: 'invert', min: 0, max: 1 }), 0.75, 'invert');
  near(C.mapValue(1, link, { mode: 'invert', min: 0.2, max: 0.8 }), 0.2, 'invert, top of source gives bottom of range');
  near(C.mapValue(0, link, { mode: 'invert', min: 0.2, max: 0.8 }), 0.8, 'invert, bottom of source gives top of range');
  near(C.mapValue(0.5, link, { mode: 'follow', min: 0, max: 1, curve: 'slow' }), 0.25, 'slow start');
  near(C.mapValue(0.25, link, { mode: 'follow', min: 0, max: 1, curve: 'fast' }), 0.5, 'fast start');
  // A source range: only the middle of the source's travel moves the target.
  const part = { sourceMin: 0.4, sourceMax: 0.6 };
  near(C.mapValue(0.1, part, { mode: 'follow', min: 0, max: 1 }), 0, 'below the source range holds');
  near(C.mapValue(0.5, part, { mode: 'follow', min: 0, max: 1 }), 0.5, 'middle of the source range');
  near(C.mapValue(0.9, part, { mode: 'follow', min: 0, max: 1 }), 1, 'above the source range holds');
  assert.equal(C.mapValue(0.7, link, { mode: 'follow', min: 0, max: 1 }, true), 1, 'switch on');
  assert.equal(C.mapValue(0.7, link, { mode: 'invert', min: 0, max: 1 }, true), 0, 'switch inverted');
});

async function setup(names) {
  const engine = new Luna.MockEngine();
  engine.addSession('s1', { name: 'Song', focused: true });
  const luna = await Luna.connect({ port_: engine.port() });
  await luna.sessions.ready();
  const session = luna.sessions.current();
  await session.ready();
  const tracks = [];
  for (const name of names) {
    const [t] = await session.newTrack({ name, trackType: 'audio', stemFormat: 'mono' });
    tracks.push(t);
  }
  await luna.settled();
  for (const t of tracks) await C.loadChannel(t);
  return { luna, session, tracks };
}

test('one fader moves three others, inverted and following, each in its own range', async () => {
  const { luna, session, tracks: [a, b, c, d] } = await setup(['A', 'B', 'C', 'D']);
  try {
    const link = C.newLink({ channel: C.channelUid(a), kind: 'gain' });
    link.targets.push(
      { id: 't1', ref: { channel: C.channelUid(b), kind: 'gain' }, mode: 'invert', min: 0, max: 1, curve: 'linear', on: true },
      { id: 't2', ref: { channel: C.channelUid(c), kind: 'gain' }, mode: 'follow', min: 0.2, max: 0.6, curve: 'linear', on: true },
      { id: 't3', ref: { channel: C.channelUid(d), kind: 'pan' }, mode: 'follow', min: 0, max: 1, curve: 'linear', on: true },
    );
    const seen = [];
    const eng = new C.Engine(luna, session, { onActivity: (id, v) => seen.push(v), onError: (e) => { throw e; } });
    eng.setLinks([link]);
    await a.gain.normalized.set(0.25);
    await settle(); await luna.settled();
    near(b.gain.normalized.value, 0.75, 'B inverted');
    near(c.gain.normalized.value, 0.3, 'C follows within 0.2..0.6');
    near(C.resolve(session, link.targets[2].ref).normalized.value, 0.25, 'D pan follows');
    await a.gain.normalized.set(1);
    await settle(); await luna.settled();
    near(b.gain.normalized.value, 0, 'B all the way down');
    near(c.gain.normalized.value, 0.6, 'C at the top of its range');
    assert.ok(seen.length >= 2, 'activity reported');
    eng.stop();
  } finally { luna.close?.(); }
});

test('two links pointing at each other do not feed back', async () => {
  const { luna, session, tracks: [a, b] } = await setup(['A', 'B']);
  try {
    const ab = C.newLink({ channel: C.channelUid(a), kind: 'gain' });
    ab.targets.push({ id: 'x', ref: { channel: C.channelUid(b), kind: 'gain' }, mode: 'invert', min: 0, max: 1, curve: 'linear', on: true });
    const ba = C.newLink({ channel: C.channelUid(b), kind: 'gain' });
    ba.targets.push({ id: 'y', ref: { channel: C.channelUid(a), kind: 'gain' }, mode: 'invert', min: 0, max: 1, curve: 'linear', on: true });
    let moves = 0;
    const eng = new C.Engine(luna, session, { onActivity: () => moves++ });
    eng.setLinks([ab, ba]);
    await a.gain.normalized.set(0.3);
    await settle(200); await luna.settled();
    near(a.gain.normalized.value, 0.3, 'A stays where it was put');
    near(b.gain.normalized.value, 0.7, 'B mirrors it');
    assert.ok(moves <= 2, `no ping-pong (${moves} moves)`);
    // And the other way round.
    await b.gain.normalized.set(0.9);
    await settle(200); await luna.settled();
    near(a.gain.normalized.value, 0.1, 'A mirrors B');
    eng.stop();
  } finally { luna.close?.(); }
});

test('links are saved in the session and come back', async () => {
  const { luna, session, tracks: [a, b] } = await setup(['A', 'B']);
  try {
    const link = C.newLink({ channel: C.channelUid(a), kind: 'gain' });
    link.targets.push(C.newTarget({ channel: C.channelUid(b), kind: 'gain' }, b.gain));
    await C.saveLinks(session, [link]);
    const back = await C.loadLinks(session);
    assert.equal(back.length, 1);
    assert.equal(back[0].targets[0].mode, 'invert');
    assert.ok(C.sameRef(back[0].source, link.source));
    assert.match(C.describe(luna, session, back[0].targets[0].ref), /^B: Fader/);
  } finally { luna.close?.(); }
});

test('every channel offers its fader, pan and mute', async () => {
  const { luna, session, tracks: [a] } = await setup(['A']);
  try {
    const labels = C.controlsOn(luna, a).map((c) => c.label);
    for (const want of ['Fader', 'Mute']) assert.ok(labels.includes(want), want);
    assert.ok(labels.some((l) => /^Pan/.test(l)), 'a pan');
    for (const c of C.controlsOn(luna, a)) assert.ok(C.resolve(session, c.ref), `${c.label} resolves`);
  } finally { luna.close?.(); }
});

test('a target is held while the source moves, then released (one undo step, Touch/Latch records)', async () => {
  const { luna, session, tracks: [a, b] } = await setup(['A', 'B']);
  try {
    const link = C.newLink({ channel: C.channelUid(a), kind: 'gain' });
    link.targets.push({ id: 't', ref: { channel: C.channelUid(b), kind: 'gain' }, mode: 'follow', min: 0, max: 1, curve: 'linear', on: true });
    const eng = new C.Engine(luna, session);
    eng.setLinks([link]);
    // A hand on the source fader: touched, moved twice, let go.
    a.gain.begin();
    await a.gain.normalized.set(0.3);
    await a.gain.normalized.set(0.4);
    await settle(80);
    assert.equal(b.gain.inGesture, true, 'held while the source is held');
    a.gain.end();
    await settle(600);
    assert.equal(b.gain.inGesture, false, 'released when the source is let go');
    near(b.gain.normalized.value, 0.4, 'followed');
    eng.setEnabled(false);
    await a.gain.normalized.set(0.9);
    await settle(100);
    near(b.gain.normalized.value, 0.4, 'Links off: the target stays put');
    eng.stop();
  } finally { luna.close?.(); }
});

test('a target that is already where it should be does not jam the engine', async () => {
  const { luna, session, tracks: [a, b] } = await setup(['A', 'B']);
  try {
    const link = C.newLink({ channel: C.channelUid(a), kind: 'gain' });
    link.targets.push({ id: 't', ref: { channel: C.channelUid(b), kind: 'gain' }, mode: 'follow', min: 0, max: 1, curve: 'linear', on: true });
    const eng = new C.Engine(luna, session);
    eng.setLinks([link]);
    await a.gain.normalized.set(0.5);
    await settle(100);
    near(b.gain.normalized.value, 0.5, 'followed');
    // Re-applying writes a value B already has: that write finishes at once.
    eng.nudge(link.id); eng.nudge(link.id);
    await settle(600); // the gesture ends; this hung before the fix
    await a.gain.normalized.set(0.2);
    await settle(150);
    near(b.gain.normalized.value, 0.2, 'still following afterwards');
    eng.stop();
  } finally { luna.close?.(); }
});

test('typed values: dB for faders, L/C/R for pans, percentages otherwise', async () => {
  const { luna, session, tracks: [a] } = await setup(['A']);
  try {
    const taper = a.gain.taper.value;
    near(C.parseNormalized(a.gain, '0'), taper.toNormalized(0), '0 dB');
    near(C.parseNormalized(a.gain, '-6 dB'), taper.toNormalized(-6), '-6 dB');
    near(C.parseNormalized(a.gain, '+3'), taper.toNormalized(3), '+3 dB');
    assert.equal(C.parseNormalized(a.gain, '-inf'), 0, '-inf');
    assert.equal(C.parseNormalized(a.gain, 'loud'), undefined, 'nonsense is refused');
    const pan = C.resolve(session, C.controlsOn(luna, a).find((c) => /^Pan/.test(c.label)).ref);
    assert.equal(C.parseNormalized(pan, 'C'), 0.5, 'centre');
    near(C.parseNormalized(pan, 'L50'), 0.25, 'L50');
    near(C.parseNormalized(pan, 'R100'), 1, 'R100');
    assert.equal(C.parseNormalized({ id: 'x', isSwitch: false }, '25%'), 0.25, 'percent');
  } finally { luna.close?.(); }
});
