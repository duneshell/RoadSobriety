// SPDX-License-Identifier: GPL-3.0-or-later
// Tests for the protocol core. No dependencies: `node tests/run.cjs`.
// `node tests/run.cjs --update` rewrites golden.json (only after checking the change is intended).
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const src = f => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const DATA = JSON.parse(src('data.json'));
eval(src('core.js') + ';globalThis.Board=Board;globalThis.cleanProfile=cleanProfile');

let sent, fails = 0;
const fail = m => { fails++; console.log('FAIL', m); };
// A keyboard that acknowledges everything, like the real ones do.
const fakeIO = (id, fw) => ({
  send: async b => { if (!(b instanceof Uint8Array) || b.length !== 63) fail('packet is not 63 bytes'); sent.push(Buffer.from(b).toString('hex')); },
  recv: async () => {
    const l = Buffer.from(sent[sent.length - 1], 'hex'), r = new Uint8Array(63); r[0] = l[0];
    if (l[0] === 0xA0 && l[2] === 0) r.set([0xA0, 2, 0, 0, ...id, fw, 0]);
    if (l[0] === 0xB6 && l[1] === 3) r.set([0xB7, 0, 0, 2]);
    if (l[0] === 0xFD && l[1] === 3) r.set([0xFD, 6, 4]);
    if (l[0] === 0xFD && l[1] === 7) r.set([0xFD, { 1: 8, 3: 10, 4: 11 }[l[2]]]);
    if (l[0] === 0xFC && (l[1] === 5 || l[1] === 7)) r[1] = l[1] + 1;
    return r;
  },
});
const blank = d => ({ ap: {}, down: {}, up: {}, lw: 0, pairs: [], rdtOn: 0, rdtPairs: [], knob: [null, null, null, null, null, null],
  strip: { mode: 0, color: 0, bright: 9, speed: 5 }, match: 255, rapid: 0, turbo: 0, mode: d.m.modes[0][0], color: 0, bright: 9, speed: 5, paint: {}, remap: [{}, {}, {}] });

async function everything(d) {
  const keys = d.m.vis.flat().map(k => k[0]), names = Object.keys(DATA.targets);
  for (const kind of [1, 4, 5]) await d.table(kind, Array.from({ length: 126 }, (_, i) => [0.5, 1, 1.5, 2, 0.2, 3.3][i % 6]));
  await d.common(1, 0); await d.common(0, 1);
  for (const md of d.m.modes) md[2] ? await d.paint(Object.fromEntries(keys.map((k, i) => [k, ['ff0000', '00a1ff', '102030'][i % 3]])), md[2] === 'turbo', 7) : await d.led(md[1], 3, 8, 2);
  const over = [{}, {}, {}]; keys.forEach((k, i) => { over[i % 3][k] = names[(i * 7) % names.length]; });
  await d.remap(over); await d.remap([{}, {}, {}]);
  if (d.canLw) { await d.pairs([[keys[20], keys[22]]], [[keys[30], keys[31]]], 1, 0, over, 1); await d.pairs([[keys[20], keys[22]]], [[keys[30], keys[31]]], 0, 1, over, 1); }
  await d.travel(); await d.travelStop();
  if (d.canPull) { for (const k of [1, 4, 5]) if ((await d.readTable(k)).length !== 126) fail('readTable length'); await d.readPairs(); }
  if (d.canMatch) for (const x of [0, 1, 2, 255]) await d.matchMode(x);
  if (d.canKnob) await d.knob(['VolUp', null, 'Esc', 'LCtrl', 'Fn', 'MouseLeft']);
  if (d.canStrip) await d.strip(4, 9, 9, 6);
  if (d.canSlots) { await d.slotCount(); await d.setSlotCount(1, 3); await d.useSlot(1, 3); await d.setSlotCount(3, 1); }
}

(async () => {
  // 1. Golden packets: the exact bytes for representative keyboards must never change by accident.
  const cases = [['G65', 18], ['G65', 19], ['G65 Lite', 5], ['A75', 40], ['A75 ISO DE', 30], ['G60 M2', 3], ['X60', 20], ['A75 Master', 85]];
  const gp = path.join(__dirname, 'golden.json'), got = {};
  for (const [name, fw] of cases) {
    const m = DATA.models.find(x => x.name === name); sent = [];
    await everything(await new Board(fakeIO(m.ids[0], fw)).identify(name));
    got[name + ' fw' + fw] = [sent.length, crypto.createHash('sha256').update(sent.join('\n')).digest('hex')];
  }
  if (process.argv.includes('--update')) { fs.writeFileSync(gp, JSON.stringify(got, null, 1) + '\n'); console.log('golden.json rewritten'); }
  const gold = JSON.parse(fs.readFileSync(gp, 'utf8'));
  for (const k of Object.keys(gold)) {
    const a = gold[k], b = got[k] || [];
    if (a[0] !== b[0] || a[1] !== b[1]) fail(`packets changed for ${k} (${a[0]} expected, ${b[0]} sent)`);
  }
  console.log('golden packets:', Object.values(gold).reduce((n, a) => n + a[0], 0), 'packets,', Object.keys(gold).length, 'keyboards');

  // 2. Every model at many firmware versions: nothing may throw.
  let n = 0;
  for (const m of DATA.models) for (const fw of [0, 1, 5, 8, 9, 12, 13, 17, 18, 19, 21, 24, 25, 33, 35, 37, 63, 81, 85, 99]) {
    sent = [];
    try { const d = await new Board(fakeIO(m.ids[0], fw)).identify(m.name); if (d.m.name !== m.name) fail('wrong model for ' + m.name); await everything(d); n++; }
    catch (e) { fail(`${m.name} fw${fw}: ${e.message}`); }
  }
  console.log('model sweep:', n, 'combinations');

  // 3. Hostile settings files: cleanProfile must survive anything and its output must always be sendable.
  let seed = 7; const rnd = k => (seed = (seed * 1103515245 + 12345) >>> 0) % k;
  const junk = depth => { const t = rnd(depth > 2 ? 7 : 10);
    return [null, undefined, -1, 1e9, NaN, 'x', '__proto__', true, 0.5, () => [rnd(200), rnd(200)],
      () => Array.from({ length: rnd(8) }, () => junk(depth + 1)), () => Object.fromEntries(Array.from({ length: rnd(8) }, () => [['0', '5', '125', '126', '-1', 'a', '__proto__', 'constructor'][rnd(8)], junk(depth + 1)]))][t >= 9 ? 9 + rnd(3) : t]; };
  const val = () => { const v = junk(0); return typeof v === 'function' ? v() : v; };
  const d = await new Board(fakeIO([11, 6, 5], 20)).identify(), fields = Object.keys(blank(d)).concat(['pairsSent', 'model', '__proto__']);
  for (let i = 0; i < 3000; i++) {
    const j = i % 50 === 0 ? val() : Object.fromEntries(fields.filter(() => rnd(3)).map(f => [f, val()]));
    let p; try { p = cleanProfile(j, blank(d)); } catch (e) { fail('cleanProfile threw on ' + JSON.stringify(j)); continue; }
    try {
      for (const k of ['ap', 'down', 'up']) for (const [i2, v] of Object.entries(p[k])) if (!(+i2 < 126 && v >= 0 && v <= 4)) throw Error('bad ' + k);
      if (!Array.isArray(p.remap) || p.remap.length !== 3 || p.knob.length !== 6 || p.pairs.length > 5 || p.rdtPairs.length > 5) throw Error('bad shape');
      if (({}).polluted !== undefined) throw Error('prototype pollution');
      if (i % 25 === 0) { sent = []; const arr = k => Array.from({ length: 126 }, (_, n) => p[k][n] ?? 1);
        await d.table(1, arr('ap')); await d.paint(p.paint, 0, p.bright); await d.remap(p.remap); await d.pairs(p.pairs, p.rdtPairs, p.lw, p.rdtOn, p.remap, p.rapid);
        await d.knob(p.knob); await d.strip(p.strip.mode, p.strip.bright, p.strip.speed, p.strip.color); await d.led(0, p.speed, p.bright, p.color); }
    } catch (e) { fail('unsafe result (' + e.message + ') for ' + JSON.stringify(j)); }
  }
  console.log('hostile settings files: 3000 tried');

  // 4. A silent keyboard gives a clear error, never a hang.
  try { await new Board({ send: async () => {}, recv: async ms => new Promise(r => setTimeout(() => r(null), Math.min(ms, 20))) }).xfer([0xA0, 2], 60); fail('no timeout'); }
  catch (e) { if (!/did not answer/.test(e.message)) fail('wrong timeout message'); }
  try { await new Board(fakeIO([11, 2, 1], 18)).xfer([0xF9, 0, 0]); fail('firmware command was sent'); } catch (e) { if (!/Firmware/.test(e.message)) fail('wrong firmware refusal'); }
  try { await new Board(fakeIO([1, 2, 3], 1)).identify(); fail('unknown model accepted'); } catch (e) { if (!/Unknown keyboard/.test(e.message)) fail('wrong unknown-model message: ' + e.message); }

  // 5. The two simulated keyboards agree: the Linux helper's (used by its tests and --fake) and the one
  // above. Every feature is run through the helper's HTTP bridge, the way the page talks to it on
  // Linux, and must send exactly the same packets as against the simulator in this file.
  const { spawn } = require('child_process');
  for (const [name, fw] of cases) {
    const m = DATA.models.find(x => x.name === name), id = m.ids[0];
    const helper = spawn('python3', ['-I', path.join(__dirname, '..', 'roadsobriety.py'), '--fake=' + [...id, fw].join(','), '--no-browser'],
      { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      const url = await new Promise((res, rej) => {
        let out = '';
        helper.stdout.on('data', d => { out += d; const u = out.match(/http:\/\/127\.0\.0\.1:\d+\/\?t=\S+/); if (u) res(u[0]); });
        helper.on('exit', c => rej(Error('helper exited ' + c)));
      });
      const base = url.replace(/\/\?t=.*/, ''), q = url.slice(url.indexOf('?'));
      const bridge = {
        send: async b => { sent.push(Buffer.from(b).toString('hex')); const r = await fetch(base + '/w' + q, { method: 'POST', body: b }); if (!r.ok) throw Error('bridge ' + r.status); },
        recv: async ms => { const r = await fetch(base + '/r' + q + '&ms=' + Math.ceil(ms)); return r.status === 200 ? new Uint8Array(await r.arrayBuffer()) : null; },
      };
      sent = [];
      await everything(await new Board(bridge).identify(name));
      const h = [sent.length, crypto.createHash('sha256').update(sent.join('\n')).digest('hex')], g = got[name + ' fw' + fw];
      if (h[0] !== g[0] || h[1] !== g[1]) fail(`simulators disagree for ${name} fw${fw} (${g[0]} vs ${h[0]} packets)`);
    } catch (e) { fail(`helper simulator, ${name} fw${fw}: ${e.message}`); }
    finally { helper.kill(); }
  }
  console.log('simulator agreement:', cases.length, 'keyboards');

  console.log(fails ? fails + ' FAILED' : 'all tests passed'); process.exit(fails ? 1 : 0);
})();
