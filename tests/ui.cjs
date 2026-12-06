// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end test of the page: headless Chrome drives the real page against the Linux helper's
// simulated keyboard, the way a person would. No npm packages: Chrome's DevTools protocol over
// Node's built-in WebSocket. `node tests/ui.cjs` (needs Chrome or Chromium and python3).
// The packets the page sends are recorded by the helper and compared with tests/ui-golden.json,
// so a change to the page that changes what reaches the keyboard fails here.
// `node tests/ui.cjs --update` rewrites ui-golden.json (only after checking the change is intended).
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const CHROME = ['google-chrome', 'chromium', 'chromium-browser', 'google-chrome-stable'].find(c => {
  try { execFileSync('which', [c], { stdio: 'ignore' }); return true; } catch { return false; }
});
if (!CHROME) { console.log('Chrome not found; UI tests skipped'); process.exit(process.env.CI ? 1 : 0); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const fail = m => { fails++; console.log('FAIL', m); };

// Start the helper with a simulated keyboard; resolve with the page address.
function startHelper(fake, log) {
  const p = spawn('python3', ['-I', path.join(ROOT, 'roadsobriety.py'), '--fake=' + fake, '--no-browser', '--log=' + log],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let out = '';
    p.stdout.on('data', d => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/\?t=\S+/);
      if (m) resolve({ proc: p, url: m[0] });
    });
    p.on('exit', c => reject(Error('helper exited ' + c + ': ' + out)));
  });
}

async function startChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--remote-debugging-port=0', '--user-data-dir=' + dir, 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const waiting = new Map(), problems = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || 'exception');
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(JSON.stringify(m.params.args));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(m.params.entry.text);
  };
  const send = (method, params = {}) => new Promise(res => { const i = ++id; waiting.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable'); await send('DOM.enable');
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw Error(expr + ': ' + r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description || ''));
    return r.result.result.value;
  };
  return { proc, dir, send, js, problems, close: () => { ws.close(); proc.kill(); } };
}

// Actions on the page, written the way a person uses it.
const ui = c => ({
  click: sel => c.js(`document.querySelector(${JSON.stringify(sel)}).click()`),
  set: (sel, v, ev = 'input') => c.js(`{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(String(v))};e.dispatchEvent(new Event(${JSON.stringify(ev)}))}`),
  check: (sel, on) => c.js(`{const e=document.querySelector(${JSON.stringify(sel)});e.checked=${on};e.dispatchEvent(new Event('change'))}`),
  visible: sel => c.js(`{const e=document.querySelector(${JSON.stringify(sel)});!!e&&!e.closest('[hidden]')}`),
  text: sel => c.js(`document.querySelector(${JSON.stringify(sel)}).textContent`),
  tab: name => c.js(`[...document.querySelectorAll('#tabs button')].find(b=>b.textContent===${JSON.stringify(name)}).click()`),
  key: n => c.js(`document.querySelectorAll('#kbin .k')[${n}].click()`),
});

async function waitFor(c, expr, what, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    try { if (await c.js(expr)) return true; } catch { /* page still loading */ }
  }
  fail('timed out waiting for ' + what);
  return false;
}

// Press a Send-type button and wait for the page's own success message.
async function press(c, u, sel, okText) {
  await c.js(`document.getElementById('msg').textContent=''`);
  await u.click(sel);
  await waitFor(c, `document.getElementById('msg').textContent!==''`, sel);
  const msg = await u.text('#msg'), cls = await c.js(`document.getElementById('msg').className`);
  if (cls !== 'ok' || !msg.includes(okText)) fail(`${sel}: expected "${okText}", got ${cls} "${msg}"`);
}

async function scenario(c, u, name, packets) {
  await waitFor(c, `!document.getElementById('app').hidden||document.getElementById('msg').className==='err'`, 'connect ' + name);
  const status = await u.text('#status');
  if (!status.includes(name)) fail(`status shows "${status}" for ${name}`);
  if (await c.js(`document.getElementById('app').hidden`)) {
    throw Error('settings hidden after connecting: ' + await u.text('#msg'));
  }

  // Send to keyboard sends only what changed: turbo alone is one small command, nothing else.
  let mark = packets().length;
  await u.check('#turbo', true);
  await press(c, u, '#sendKeys', 'Key settings sent');
  const turboOnly = packets().slice(mark);
  if (turboOnly.length !== 1 || !turboOnly[0].startsWith('b5')) {
    fail(`${name}: turbo alone sent ${turboOnly.length} packets (${turboOnly.map(h => h.slice(0, 4))})`);
  }
  mark = packets().length;
  await press(c, u, '#sendKeys', 'Nothing changed');
  if (packets().length !== mark) fail(`${name}: nothing changed, but packets were sent`);
  mark = packets().length;
  await press(c, u, '#sendKeysAll', 'Key settings sent');
  const all = packets().slice(mark);
  for (const kind of ['01', '04', '05']) {
    if (!all.some(h => h.startsWith('b6' + kind) || h.startsWith('fd' + kind))) fail(`${name}: Send all missed table ${kind}`);
  }
  if (!all.some(h => h.startsWith('b5'))) fail(`${name}: Send all missed turbo/rapid`);
  await u.check('#turbo', false);

  // Keys: change actuation and rapid trigger for some keys, then all keys.
  await u.key(3); await u.key(4);
  await u.set('#ap', 1.2); await u.set('#down', 0.3); await u.set('#up', 0.4);
  await u.click('#all'); await u.set('#ap', 1.6);
  await u.check('#rapid', true); await u.check('#turbo', false);
  if (await u.visible('#matchRow')) await u.set('#match', 1, 'change');
  await press(c, u, '#sendKeys', 'Key settings sent');
  await u.click('#none');
  if (await u.visible('#adv')) {
    await u.key(20); await u.key(22); await u.click('#pair'); await u.click('#none');
    await u.check('#lw', true);
    await press(c, u, '#sendKeys', 'Key settings sent');
    await u.click('#unpair'); await u.check('#lw', false);
    await u.key(30); await u.key(31); await u.click('#rdtPair'); await u.click('#none');
    await u.check('#rdtOn', true);
    await press(c, u, '#sendKeys', 'Key settings sent');
    await u.click('#rdtUnpair'); await u.check('#rdtOn', false);
    await press(c, u, '#sendKeys', 'Key settings sent');
  }
  if (await u.visible('#slotRow')) {
    await u.set('#slots', 3, 'change');
    await waitFor(c, `document.getElementById('msg').className==='ok'&&/Slot count/.test(document.getElementById('msg').textContent)`, 'slot count');
    await c.js(`document.getElementById('msg').textContent=''`);
    await u.set('#slot', 1, 'change');
    await waitFor(c, `/slot 2/.test(document.getElementById('msg').textContent)`, 'slot switch');
  }
  if (await u.visible('#read')) await press(c, u, '#read', 'Settings read');

  // Lighting: every effect the model has, with per-key colors where the effect supports them.
  await u.tab('Lighting');
  const modes = await c.js(`[...document.getElementById('mode').options].map(o=>o.value)`);
  for (const m of modes) {
    await u.set('#mode', m, 'change');
    await u.set('#bright', 7); await u.set('#speed', 3);
    if (await u.visible('#customRow')) {
      await u.click('#all'); await u.set('#pick', '#10a0ff', 'input'); await u.click('#paint');
      await u.click('#none'); await u.key(5); await u.click('#unpaint'); await u.click('#none');
    } else if (await u.visible('#color')) {
      await u.set('#color', 0, 'change');  // rainbow, or the default color where rainbow is not allowed
      await press(c, u, '#sendLed', 'Lighting sent');
      await u.set('#color', 2, 'change');
    }
    if (await u.visible('#stripRow')) { await u.set('#smode', 4); await u.set('#sbright', 6); await u.set('#scolor', 3); }
    await press(c, u, '#sendLed', 'Lighting sent');
    await u.check('#turbo', true);  // per-key effects send turbo colors differently
    if (await u.visible('#customRow')) await press(c, u, '#sendLed', 'Lighting sent');
    await u.check('#turbo', false);
  }

  // Remap: a key on each layer, a knob action if there is a knob, then undo.
  await u.tab('Remap');
  const targets = await c.js(`[...document.getElementById('target').options].map(o=>o.value).filter(Boolean)`);
  for (const L of [0, 1, 2]) {
    await u.set('#layer', L, 'change');
    await u.key(10 + L); await u.set('#target', targets[(L * 13) % targets.length], 'change'); await u.click('#none');
  }
  if (await u.visible('#knobRow')) await u.set('#knob0', targets[2], 'change');
  await press(c, u, '#sendMap', 'Key remapping sent');
  await u.click('#resetMap');
  await press(c, u, '#sendMap', 'Key remapping sent');

  // Live view starts and stops cleanly.
  await u.tab('Live view'); await c.js(`document.getElementById('msg').textContent=''`); await u.click('#live');
  await waitFor(c, `document.getElementById('live').textContent==='Stop live view'`, 'live view start');
  await sleep(300); await u.click('#live');
  await waitFor(c, `document.getElementById('live').textContent==='Start live view'`, 'live view stop');
  if ((await c.js(`document.getElementById('msg').className`)) === 'err') fail('live view: ' + await u.text('#msg'));

  // Settings files: a broken one is refused, a saved one loads back.
  const bad = path.join(c.dir, 'bad.json'), good = path.join(c.dir, 'good.json');
  fs.writeFileSync(bad, '{not json');
  fs.writeFileSync(good, JSON.stringify({ model: name, ap: { 3: 1.1 }, bright: 4, remap: [{ 10: targets[0] }, {}, {}] }));
  const { root } = await c.send('DOM.getDocument').then(r => r.result);
  const { nodeId } = (await c.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#load' })).result;
  for (const [file, want, cls] of [[bad, 'not a settings file', 'err'], [good, 'Settings loaded', 'ok']]) {
    await c.js(`document.getElementById('msg').textContent=''`);
    await c.send('DOM.setFileInputFiles', { nodeId, files: [file] });  // fires the change event itself
    await waitFor(c, `document.getElementById('msg').textContent!==''`, 'load ' + path.basename(file));
    const msg = await u.text('#msg');
    if (!msg.includes(want) || (await c.js(`document.getElementById('msg').className`)) !== cls) fail(`loading ${path.basename(file)}: "${msg}"`);
  }
  await u.tab('Keys');
  await press(c, u, '#sendKeys', 'Key settings sent');
}

(async () => {
  // name, simulated model bytes, firmware: old low-precision, old high-precision, newest, light strip
  const cases = [['G65', '11,2,1,18'], ['G65', '11,2,1,19'], ['A75', '11,1,1,40'], ['A75 Master', '11,5,4,85'], ['X60', '11,6,5,20']];
  const goldPath = path.join(__dirname, 'ui-golden.json'), got = {};
  for (const [name, fake] of cases) {
    const key = name + ' ' + fake, log = path.join(os.tmpdir(), 'rs-ui-' + process.pid + '-' + fake.replace(/,/g, '_') + '.txt');
    fs.rmSync(log, { force: true });
    const helper = await startHelper(fake, log), c = await startChrome(), u = ui(c);
    try {
      await c.send('Page.navigate', { url: helper.url });
      const packets = () => fs.readFileSync(log, 'utf8').split('\n').filter(l => l.startsWith('>'))
        .map(l => l.split(' ').pop()).filter(h => !/^(b603|fd03)/.test(h));
      await scenario(c, u, name, packets);
      const msg = await u.text('#msg');
      if (/Something went wrong/.test(msg)) fail(key + ': ' + msg);
      for (const p of c.problems) fail(key + ': page error ' + p);
    } catch (e) { fail(key + ': ' + e.message); }
    finally { c.close(); helper.proc.kill(); }
    await sleep(100);
    // Live view polls depend on timing, so its packets are left out of the comparison.
    const sent = fs.readFileSync(log, 'utf8').split('\n').filter(l => l.startsWith('>')).map(l => l.split(' ').pop())
      .filter(h => !/^(b603|fd03)/.test(h));
    got[key] = [sent.length, crypto.createHash('sha256').update(sent.join('\n')).digest('hex')];
    const keep = process.argv.find(a => a.startsWith('--keep-logs='));
    if (keep) fs.copyFileSync(log, path.join(keep.slice(12), fake.replace(/,/g, '_') + '.txt'));
    fs.rmSync(log, { force: true }); fs.rmSync(c.dir, { recursive: true, force: true });
    console.log('ui:', key, sent.length, 'packets');
  }
  if (process.argv.includes('--update')) { fs.writeFileSync(goldPath, JSON.stringify(got, null, 1) + '\n'); console.log('ui-golden.json rewritten'); }
  const gold = JSON.parse(fs.readFileSync(goldPath, 'utf8'));
  for (const k of Object.keys(gold)) {
    const a = gold[k], b = got[k] || [];
    if (a[0] !== b[0] || a[1] !== b[1]) fail(`packets from the page changed for ${k} (${a[0]} expected, ${b[0]} sent)`);
  }
  console.log(fails ? fails + ' FAILED' : 'all UI tests passed'); process.exit(fails ? 1 : 0);
})();
