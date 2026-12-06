// SPDX-License-Identifier: GPL-3.0-or-later
// Protocol core: no DOM, no dependencies.
// A transport (`io`) is {send(bytes63), recv(ms) -> Uint8Array | null}, optionally with
// xfer(bytes63, ms) that sends and waits for the matching reply in one step.
for (const model of DATA.models) {
  model.layers = model.layers.map(i => DATA.layers[i]);
  model.modes = DATA.modes[model.modes];
}
const COLORS = ["rainbow", "red", "green", "blue", "yellow", "magenta", "cyan", "white"];
const KEY_COUNT = 126;

// Returns a safe copy of saved settings: anything missing, mistyped or out of range is replaced
// by the value in `base`. Used for files the user loads and for settings kept by the browser.
function cleanProfile(saved, base) {
  const out = JSON.parse(JSON.stringify(base));
  if (!saved || typeof saved !== "object") return out;
  const isObject = v => v && typeof v === "object" && !Array.isArray(v);
  const isKey = k => /^\d{1,3}$/.test(k) && +k < KEY_COUNT;
  const isTarget = v => typeof v === "string" && Object.hasOwn(DATA.targets, v);
  const number = (v, lo, hi, fallback) =>
    (typeof v === "number" || typeof v === "string") && v !== "" && +v >= lo && +v <= hi ? +v : fallback;
  const whole = (v, lo, hi, fallback) => Math.round(number(v, lo, hi, fallback));

  for (const table of ["ap", "down", "up"]) {
    if (!isObject(saved[table])) continue;
    for (const key in saved[table]) {
      if (!isKey(key)) continue;
      const v = number(saved[table][key], 0, 4, null);
      if (v !== null) out[table][key] = v;
    }
  }
  for (const flag of ["rapid", "turbo", "lw", "rdtOn", "pairsSent"]) if (flag in saved) out[flag] = +!!saved[flag];
  if (typeof saved.mode === "string") out.mode = saved.mode.slice(0, 40);
  out.color = whole(saved.color, 0, 7, out.color);
  out.bright = whole(saved.bright, 0, 9, out.bright);
  out.speed = whole(saved.speed, 0, 9, out.speed);
  if ([0, 1, 2, 255].includes(saved.match)) out.match = saved.match;
  if (isObject(saved.paint)) {
    for (const key in saved.paint) {
      if (isKey(key) && /^[0-9a-f]{6}$/i.test(saved.paint[key])) out.paint[key] = saved.paint[key].toLowerCase();
    }
  }
  if (Array.isArray(saved.remap)) {
    saved.remap.slice(0, 3).forEach((layer, n) => {
      if (!isObject(layer)) return;
      for (const key in layer) if (isKey(key) && isTarget(layer[key])) out.remap[n][key] = layer[key];
    });
  }
  const pairList = list => !Array.isArray(list) ? [] : list
    .filter(p => Array.isArray(p) && p.length === 2 && p.every(x => Number.isInteger(x) && x >= 0 && x < KEY_COUNT)
      && p[0] !== p[1])
    .slice(0, 5)
    .map(p => [p[0], p[1]]);
  out.pairs = pairList(saved.pairs);
  out.rdtPairs = pairList(saved.rdtPairs);
  if (Array.isArray(saved.knob)) out.knob = out.knob.map((_, i) => isTarget(saved.knob[i]) ? saved.knob[i] : null);
  if (isObject(saved.strip)) {
    const s = saved.strip;
    out.strip = {
      mode: whole(s.mode, 0, 4, 0), color: whole(s.color, 0, 6, 0),
      bright: whole(s.bright, 0, 9, 9), speed: whole(s.speed, 0, 9, 5),
    };
  }
  return out;
}

// A 63-byte report with `bytes` at the start and zeros after.
function report(bytes) {
  const r = new Uint8Array(63);
  r.set(bytes);
  return r;
}

// Wait for a reply whose first bytes match `test`; null when `ms` runs out.
async function waitFor(io, ms, test) {
  const end = Date.now() + ms;
  for (;;) {
    const left = end - Date.now();
    if (left <= 0) return null;
    const r = await io.recv(left);
    if (r && test(r)) return r;
  }
}

// One target from DATA.targets is [type, code, kind]: kind 0 is a key code, kind 1 and 2 are modifier
// and media codes, other kinds carry no code byte.
class Board {
  constructor(io) { this.io = io; }

  // Send one command and wait for the reply that carries the same command byte.
  async xfer(bytes, ms = 2000) {
    if (bytes[0] === 0xF9) throw Error("Firmware commands are never sent by this tool.");
    const packet = report(bytes);
    if (this.io.xfer) {  // a transport may do the send and the wait in one step
      const r = await this.io.xfer(packet, ms);
      if (r) return r;
    } else {
      await this.io.send(packet);
      const r = await waitFor(this.io, ms, r => r[0] === bytes[0]);
      if (r) return r;
    }
    throw Error("The keyboard did not answer (command 0x" + bytes[0].toString(16)
      + "). Check the cable, then press Connect keyboard again.");
  }

  // Ask the keyboard who it is and work out what it supports.
  // `pick` chooses between models that share the same id bytes.
  async identify(pick) {
    const r = await this.xfer([0xA0, 2]);
    if (r.length < 33 || r[1] !== 2) {
      throw Error("The keyboard sent an unexpected answer. Unplug it, plug it back in and try again.");
    }
    const id = [r[4], r[5], r[6]];
    const candidates = DATA.models.filter(m => m.ids.some(i => i + "" === id + ""));
    if (!candidates.length) throw Error("Unknown keyboard, id bytes " + id);
    this.m = candidates.find(m => m.name === pick) || candidates[0];
    this.choices = candidates.map(m => m.name);
    this.fw = Number("" + r[8] + r[7]);  // firmware version: two decimal digits, tens in byte 8
    this.id = r;

    // "new": newest protocol; "hp": older protocol with 0.01 mm steps; "lo": oldest, 0.1 mm steps
    const threshold = this.m.thr;
    this.mode = threshold === "new" ? "new" : (threshold !== null && this.fw >= threshold ? "hp" : "lo");
    this.apMax = this.mode === "hp" ? 2 : 3.3;
    this.rtMax = this.mode === "hp" ? 2 : 3.1;
    this.step = this.mode === "lo" ? .1 : .01;
    this.turbo = r[15];
    this.rapid = r[16];

    const isNew = this.mode === "new", isX60 = this.m.name === "X60";
    this.rdt = +!!r[18];
    this.lw = +!!r[19];
    this.match = isNew && r[30] ? r[31] : 255;
    this.slot = isNew ? r[20] : 0;
    this.canPull = isNew && (isX60 || this.fw >= 33);
    this.canMatch = isNew && (isX60 || this.fw >= 37);
    this.canLw = isNew || (this.m.rtp != null && this.fw >= this.m.rtp);
    this.canKnob = isNew && !isX60 && this.fw >= 63;
    this.canStrip = isX60;
    this.canSlots = isNew && this.fw >= (isX60 ? 19 : 81);
    return this;
  }

  // kind: 1 actuation point, 4 rapid-trigger downstroke, 5 upstroke. values: 126 numbers in mm.
  async table(kind, values) {
    const lo = kind === 1 ? .2 : 0, hi = kind === 1 ? this.apMax : this.rtMax;
    const clamp = x => Math.min(hi, Math.max(lo, +x || 0));
    if (this.mode === "new") {  // 5 chunks of 30 keys, 16-bit values in units of 1/200 mm
      for (let chunk = 0; chunk < 5; chunk++) {
        const packet = [0xFD, kind, chunk];
        for (let key = chunk * 30; key < Math.min(KEY_COUNT, chunk * 30 + 30); key++) {
          const n = Math.round(clamp(values[key]) * 200);
          packet.push(n & 255, n >> 8);
        }
        await this.xfer(packet);
      }
    } else {  // 3 chunks of 59 keys, one byte per key in 1/100 or 1/10 mm
      const scale = this.mode === "hp" ? 100 : 10;
      for (let chunk = 0; chunk < 3; chunk++) {
        const bytes = Array.from(values.slice(chunk * 59, chunk * 59 + 59), x => Math.round(clamp(x) * scale));
        await this.xfer([0xB6, kind, 0, chunk, ...bytes]);
      }
    }
  }

  async common(turbo, rapid) {
    await this.xfer([0xB5, 0, 30, 1, 0, 0, 1, +!!turbo, +!!rapid, 0, this.lw | this.rdt << 1, +(this.match !== 255)]);
    this.turbo = +!!turbo;
    this.rapid = +!!rapid;
  }

  // Newer models only: read a table back. kind as in table(). Returns 126 values in mm.
  async readTable(kind) {
    const reply = {1: 8, 4: 10, 5: 11}[kind], out = [];
    await this.io.send(report([0xFD, 7, {1: 1, 4: 3, 5: 4}[kind]]));
    const end = Date.now() + 3000;
    while (out.length < KEY_COUNT) {
      const left = end - Date.now();
      if (left <= 0) throw Error("Keyboard did not send its settings");
      const r = await this.io.recv(left);
      if (!r || r[0] !== 0xFD || r[1] !== reply) continue;
      for (let i = 3; i + 1 < 63; i += 2) out.push((r[i] | r[i + 1] << 8) / 200);
    }
    return out.slice(0, KEY_COUNT);
  }

  // Key pairs. lw: last-key-wins pairs, rdt: dual-trigger pairs, each [[keyA, keyB], ...] (max 5).
  // Newer models store them directly. Older models encode them in the normal key layer plus
  // small macros, so the remap layers (`over`) are sent again here; rdt wins if both are on.
  async pairs(lw, rdt, lwOn, rdtOn, over, rapid) {
    this.lw = +!!lwOn;
    this.rdt = +!!rdtOn;
    lw = lw.slice(0, 5);
    rdt = rdt.slice(0, 5);
    if (this.mode === "new") {
      await this.xfer([0xFC, 10, this.lw | this.rdt << 1]);
      await this.xfer([0xFC, 1, 0, lw.length, ...lw.flatMap(p => [p[0], p[1], 0, 0])]);
      await this.xfer([0xFC, 3, rdt.length, ...rdt.flatMap(p => [p[0], p[1], 50, 0, 44, 1, 0, 0])]);
      return;
    }
    const MODIFIER_CODES = {1: 224, 2: 225, 4: 226, 8: 227, 16: 228, 32: 229, 64: 230};
    const special = {};  // key index -> [macro number, group, role] written into the normal layer
    const macros = {};   // second key of a dual-trigger pair -> its macro
    let macroCount = 1, group = 0;
    const keyCode = key => {
      const name = over && over[0] && over[0][key];
      const target = (name && DATA.targets[name]) || this.m.layers[0][key];
      if (!target) return 0;
      return target[2] === 1 ? MODIFIER_CODES[target[1]] || target[1] : target[1];
    };
    if (this.rdt) {
      for (const [a, b] of rdt) {
        const macro = macros[b] || (macros[b] = {n: macroCount++, g: group++});
        special[a] = [macro.n, macro.g, 0];
        macro.code = keyCode(b);
      }
    } else if (this.lw) {
      for (const [a, b] of lw) {
        special[a] = [0, group, 0];
        special[b] = [0, group, 1];
        group++;
      }
    }
    await this.remap(over, special, rapid);
    if (!Object.keys(special).length) return;
    await this.xfer([0xAA, 0, 1]);
    for (const macro of Object.values(macros)) {
      await this.xfer([0xA7, macro.n, 0, 43, 1]);
      const packet = report([0xA8, macro.n, 1, 1, 1, 38, 1]);
      packet.set([2, macro.code, 1, 0, 109, 3, macro.code], 37);
      await this.xfer(packet);
    }
  }

  // Newer models only: read stored pairs back. Layout follows the original's reader (count in
  // byte 2 for last-key-wins and byte 3 for dual-trigger, key indexes at bytes 5 and 6 of each
  // entry). Returns {lw, rdt}; a list is null when the keyboard sent nothing for it.
  async readPairs() {
    const ask = async (request, reply) => {
      await this.io.send(report([0xFC, request]));
      return waitFor(this.io, 1200, r => r[0] === 0xFC && r[1] === reply);
    };
    const out = {lw: null, rdt: null};
    let r = await ask(5, 6);
    if (r) {
      out.lw = [];
      // the keyboard lists each pair in both directions, so reversed repeats are dropped
      for (let e = 4; e < (r[2] + 1) * 4 && r[2]; e += 4) {
        const a = r[e + 1], b = r[e + 2];
        if (!out.lw.some(p => (p[0] === b && p[1] === a) || (p[0] === a && p[1] === b))) out.lw.push([a, b]);
      }
    }
    r = await ask(7, 8);
    if (r) {
      out.rdt = [];
      for (let e = 4; e < r[3] * 8; e += 8) out.rdt.push([r[e + 1], r[e + 2]]);
    }
    return out;
  }

  // Knob (A75 Ultra / Master): six actions, each a target name from DATA.targets or null.
  // Order: turn right, turn left, press, release, press and turn right, press and turn left.
  async knob(actions) {
    for (let i = 0; i < 6; i++) {
      const target = actions[i] && DATA.targets[actions[i]], packet = [0xC1, 3, i + 1, target ? 1 : 0, 0, 0, 0, 0];
      if (target) {
        packet[5] = target[0];
        if (target[2] === 0) packet[7] = target[1];
        else if (target[2] < 3) packet[6] = target[1];
      }
      await this.xfer(packet);
    }
  }

  // Light strip (X60). mode 0 off, 1 marquee, 2 neon, 3 solid, 4 breathing; color 0..6.
  async strip(mode, bright, speed, color) { await this.xfer([0xC2, 32, mode, bright, speed, color]); }

  // On-board profile slots (newer models): count 1..5, slot is 0-based.
  async slotCount() {
    const r = await this.xfer([0xA2, 0]);
    return Math.max(1, Math.min(5, r[1] || 1));
  }

  // Change how many slots are in use, the way the original did it: a removed slot is deleted
  // explicitly (highest first), a new slot becomes the current one, then the count is stored.
  async setSlotCount(old, count) {
    if (count < old) {
      for (let slot = old - 1; slot >= count; slot--) await this.post([0xAB, slot]);
      await this.useSlot(Math.min(this.slot, count - 1), count);
    } else if (count > old) {
      await this.useSlot(count - 1, count);
    }
    await this.xfer([0xA2, count]);
  }

  // Send a command whose reply code is unknown: wait briefly for any answer, never fail.
  async post(bytes, ms = 600) {
    await this.io.send(report(bytes));
    await this.io.recv(ms);
  }

  async useSlot(slot, count) {
    await this.xfer([0xFB, 5, slot, ...Array.from({length: count}, (_, k) => k)]);
    this.slot = slot;
  }

  // Newer models only: rapid-trigger tuning preset. 0 standard, 1 competitive, 2 hardcore, 255 off.
  async matchMode(mode) {
    this.match = mode;
    await this.xfer([0xFD, 12, mode]);
  }

  async led(modeId, speed, bright, color) { await this.xfer([0xAE, 1, 0, 0, modeId, speed, bright, color]); }

  // colors: {keyIndex: "rrggbb"}; keys without an entry are sent as black. 13 keys per packet.
  async paint(colors, turbo, bright) {
    const keys = this.m.vis.flat().map(k => k[0]);
    for (let chunk = 0; chunk < this.m.chunks; chunk++) {
      const packet = [0xAE, 1, +!!turbo, 0, this.m.custom, 6, bright, 255];
      for (const key of keys.slice(chunk * 13, chunk * 13 + 13)) {
        const hex = /^[0-9a-f]{6}$/i.test(colors[key]) ? colors[key] : "000000";
        const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
        packet.push(128 + key, r, g, b);
      }
      packet.push(255);
      await this.xfer(packet);
    }
  }

  // over: [{}, {}, {}] per layer (default, Fn1, Fn2): keyIndex -> target name from DATA.targets.
  // special: keys that carry a pair entry instead (see pairs()). 14 pages of 9 keys per layer.
  async remap(over, special, rapid) {
    for (let layer = 0; layer < 3; layer++) {
      for (let page = 1; page <= 14; page++) {
        const packet = report([0xA0, 2, 4, page, 14, layer + 1]);
        for (let slot = 0; slot < 9; slot++) {
          const key = (page - 1) * 9 + slot, at = 6 + slot * 6;
          const name = over && over[layer] && over[layer][key];
          const target = (name && DATA.targets[name]) || this.m.layers[layer][key];
          if (!target || !target[0]) continue;
          if (layer === 0 && special && special[key]) {
            packet.set([key, 248, ...special[key], +!!rapid], at);
            continue;
          }
          packet[at] = key;
          packet[at + 1] = target[0];
          if (target[2] === 0) packet[at + 3] = target[1];
          else if (target[2] < 3) packet[at + 2] = target[1];
        }
        packet[60] = 165;
        await this.xfer(packet);
      }
    }
  }

  // One poll of key travel: returns 126 values 0..1 (fraction of full travel).
  async travel() {
    const isNew = this.mode === "new", out = new Array(KEY_COUNT).fill(0);
    await this.io.send(report(isNew ? [0xFD, 3, 1] : [0xB6, 3, 1]));
    const end = Date.now() + 1000;
    for (;;) {
      const left = end - Date.now();
      if (left <= 0) throw Error("No key travel data");
      const r = await this.io.recv(left);
      if (!r) continue;
      if (isNew && r[0] === 0xFD && r[1] === 6) {  // 5 chunks of 30 keys, 16-bit, full travel = 660
        const chunk = r[2], n = chunk > 3 ? 6 : 30;
        for (let i = 0; i < n; i++) {
          out[chunk * 30 + i] = Math.min(1, (r[3 + 2 * i] | r[4 + 2 * i] << 8) / 660);
        }
        if (chunk > 3) return out;
      }
      if (!isNew && r[0] === 0xB7) {  // 59 + 59 + 8 keys, one byte each
        const chunk = r[3], base = chunk > 1 ? 118 : chunk * 59, n = chunk > 1 ? 8 : 59;
        const full = this.mode === "hp" ? 200 : 33;
        for (let i = 0; i < n; i++) out[base + i] = Math.min(1, r[4 + i] / full);
        if (chunk > 1) return out;
      }
    }
  }

  async travelStop() { await this.io.send(report(this.mode === "new" ? [0xFD, 3, 0] : [0xB6, 3, 0])); }
}
