// Codependent: the window.
(() => {
  const C = globalThis.Codependent;
  const V = globalThis.CODEPENDENT ?? { version: '?', stage: '' };
  const $ = (id) => document.getElementById(id);
  $('ver').textContent = `${V.version}${V.stage ? ` ${V.stage}` : ''}`;
  const status = (text, error = false) => { $('status').textContent = text; $('status').classList.toggle('error', error); };
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

  let luna, session, engine;
  let links = [];
  let selId;
  let viewOffs = [];   // subscriptions for what the editor shows
  let sessionOffs = [];
  let learning;        // { kind: 'source' | 'target', id?, offs, timer }

  // ---------- saving ----------
  let saveTimer;
  function changed({ editor = false } = {}) {
    engine?.setLinks(links);
    renderList();
    if (editor) renderEditor();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => C.saveLinks(session, links).catch((e) => status(`Couldn't save the links in the session: ${e.message || e}`, true)), 250);
  }
  const selected = () => links.find((l) => l.id === selId);

  // ---------- the list of links ----------
  function renderList() {
    $('empty-links').hidden = links.length > 0;
    $('links').replaceChildren(...links.map((link) => {
      const tgts = (link.targets ?? []).map((t) => C.describe(luna, session, t.ref));
      const item = el('div', { className: `link-item${link.id === selId ? ' sel' : ''}${link.on === false ? ' off' : ''}`, title: tgts.join('\n') },
        el('span', { className: 'src', textContent: C.describe(luna, session, link.source) }),
        el('span', { className: 'pulse' }),
        el('span', { className: 'to', textContent: tgts.length ? `→ ${tgts.join(', ')}` : 'no targets yet' }));
      item.dataset.id = link.id;
      item.onclick = () => { selId = link.id; renderList(); renderEditor(); };
      return item;
    }));
  }
  function pulse(linkId) {
    const dot = document.querySelector(`.link-item[data-id="${linkId}"] .pulse`);
    if (!dot) return;
    dot.classList.add('hot');
    clearTimeout(dot._t); dot._t = setTimeout(() => dot.classList.remove('hot'), 120);
  }

  // ---------- pickers ----------
  const refKey = (ref) => JSON.stringify([ref.kind, ref.output ?? '', ref.slot ?? '', ref.param ?? '']);
  function channelSelect(ref, onPick) {
    const sel = el('select', { title: 'Track or bus' });
    const chans = C.channelsOf(session);
    sel.append(...chans.map((ch) => new Option(C.channelName(ch), C.channelUid(ch))));
    if (!chans.some((ch) => C.channelUid(ch) === ref?.channel)) sel.prepend(new Option('Missing track', ref?.channel ?? ''));
    sel.value = ref?.channel ?? '';
    sel.onchange = () => onPick({ channel: sel.value, kind: 'gain' });
    return sel;
  }
  function controlSelect(ref, onPick) {
    const sel = el('select', { title: 'Control' });
    const ch = C.findChannel(session, ref?.channel);
    const list = ch ? C.controlsOn(luna, ch) : [];
    const groups = new Map();
    for (const c of list) {
      if (!groups.has(c.group)) groups.set(c.group, el('optgroup', { label: c.group }));
      groups.get(c.group).append(new Option(c.label, refKey(c.ref)));
    }
    sel.append(...groups.values());
    if (!list.some((c) => C.sameRef(c.ref, ref))) sel.prepend(new Option('Missing control', ref ? refKey(ref) : ''));
    sel.value = ref ? refKey(ref) : '';
    sel.onchange = () => { const c = list.find((x) => refKey(x.ref) === sel.value); if (c) onPick(c.ref); };
    return sel;
  }

  // ---------- the console ----------
  const fmt = (control, n) => C.formatNormalized(control, n);
  // Faders and sends in dB from the taper, so the readouts match the scale; anything else as LUNA shows it.
  const showVal = (control) => (control?.taper?.value ? fmt(control, control.normalized.value) : control?.display?.value || fmt(control, control?.normalized?.value));

  let drags = 0, renderWanted = false;
  /** Redraw the console, but never under the user's hand: not mid-drag, nor with a menu open. */
  function renderEditorSoon() {
    const busy = drags > 0 || ['SELECT', 'INPUT'].includes(document.activeElement?.tagName);
    if (busy) { renderWanted = true; return; }
    renderEditor();
  }
  addEventListener('focusout', () => { if (renderWanted) setTimeout(() => { if (renderWanted) { renderWanted = false; renderEditorSoon(); } }, 0); });
  const dragEnded = () => { drags = Math.max(0, drags - 1); if (drags === 0 && renderWanted) { renderWanted = false; renderEditor(); } };

  /**
   * Type a value in place of a display: dB for faders and sends, L/C/R for pans, % otherwise.
   * Enter sets it, Esc or clicking away cancels.
   */
  function typeValue(anchor, control, current, label, onSet) {
    const input = el('input', { className: 'typein', value: fmt(control, current).replace(/ dB$/, '').replace('−∞', '-inf'), title: label ? `Type the ${label} value` : 'Type a value' });
    anchor.replaceChildren(input);
    drags++;
    input.focus(); input.select();
    let closed = false;
    const close = (apply) => {
      if (closed) return;
      closed = true;
      if (apply) {
        const n = C.parseNormalized(control, input.value);
        if (n === undefined) status(`"${input.value}" isn't a value I can read. Try a number like -6, -inf, L30, C or 50%.`, true);
        else { onSet(n); status(''); }
      }
      anchor.textContent = showVal(control);
      dragEnded();
    };
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') close(true); if (e.key === 'Escape') close(false); };
    input.onblur = () => close(false);
    input.onclick = (e) => e.stopPropagation();
  }

  function follow(control, draw) {
    if (!control) return;
    draw();
    viewOffs.push(control.normalized.onChange(draw), control.display?.onChange?.(draw));
  }

  /** The scale beside a fader: dB marks on the control's own taper, L/C/R for pans, % otherwise. */
  // ---------- the desk's fader law ----------
  // On a desk fader the scale is evenly spaced: 10, 5, 0, 5, 10, 20, 30, 40, ∞, one step apart,
  // with a little more travel above 10 (to LUNA's +12). Faders and sends move along that law;
  // the dB they send to LUNA is exact. Anything without a dB taper moves in a straight line.
  const LAW_DB = [-40, -30, -20, -10, -5, 0, 5, 10];   // marks 1..8 above ∞
  const LAW_STEP = 0.94 / 8;                           // ∞ at the bottom, 10 dB at 94% of the travel
  const LAW_FLOOR = -100;                              // the bottom step runs from here to -40
  function toPos(control, n) {
    const taper = control?.taper?.value;
    if (!taper || n === undefined || n === null) return n ?? 0;
    if (n <= 0) return 0;
    const db = taper.toDb(n);
    if (!Number.isFinite(db) || db <= LAW_FLOOR) return 0;
    if (db >= 10) return Math.min(1, 8 * LAW_STEP + ((db - 10) / Math.max(0.01, taper.maxDb - 10)) * (1 - 8 * LAW_STEP));
    if (db < -40) return ((db - LAW_FLOOR) / (-40 - LAW_FLOOR)) * LAW_STEP;
    for (let i = 0; i < LAW_DB.length - 1; i++) {
      const a = LAW_DB[i], b = LAW_DB[i + 1];
      if (db >= a && db <= b) return (i + 1 + (db - a) / (b - a)) * LAW_STEP;
    }
    return 0;
  }
  function fromPos(control, p) {
    const taper = control?.taper?.value;
    if (!taper) return Math.min(1, Math.max(0, p));
    if (p <= 0.0005) return 0;
    let db;
    if (p >= 8 * LAW_STEP) db = 10 + ((p - 8 * LAW_STEP) / (1 - 8 * LAW_STEP)) * (taper.maxDb - 10);
    else if (p < LAW_STEP) db = LAW_FLOOR + (p / LAW_STEP) * (-40 - LAW_FLOOR);
    else { const k = p / LAW_STEP, i = Math.floor(k) - 1; db = LAW_DB[i] + (k - Math.floor(k)) * (LAW_DB[i + 1] - LAW_DB[i]); }
    return Math.min(1, Math.max(0, taper.toNormalized(Math.min(taper.maxDb, Math.max(taper.minDb, db)))));
  }

  function marksFor(control) {
    const taper = control?.taper?.value;
    if (taper) {
      // Printed like the desk's, evenly spaced and without signs.
      return [...[10, 5, 0, -5, -10, -20, -30, -40].reverse().map((d, i) => [(i + 1) * LAW_STEP, String(Math.abs(d))]).reverse(), [0, '∞']];
    }
    if (/pan/.test(control?.id ?? '')) return [[1, 'R'], [0.75, '50'], [0.5, 'C'], [0.25, '50'], [0, 'L']];
    if (control?.isSwitch) return [[1, 'ON'], [0, 'OFF']];
    return [[1, '100'], [0.75, '75'], [0.5, '50'], [0.25, '25'], [0, '0']];
  }
  // Positions along the travel: the cap's centre runs from half a cap below the top to half a cap above the bottom.
  const at = (v) => `calc(var(--cap-h) / 2 + ${(1 - v).toFixed(4)} * (100% - var(--cap-h)))`;

  /**
   * A fader for one control. Drag it (or click the slot) to move the control in LUNA: it is
   * touched for the whole drag, so it's one undo step and Touch/Latch records; double-click puts
   * it back to its default. The two arrows set a range on `obj[lo]`..`obj[hi]`, shaded on the slot.
   */
  function fader(control, obj, lo, hi, readout, ch) {
    const scale = el('div', { className: 'scale' }, ...marksFor(control).map(([v, label]) => { const s = el('span', { textContent: label }); s.style.top = at(v); s.dataset.v = v; return s; }));
    const span = el('div', { className: 'span' });
    const cap = el('div', { className: 'cap' });
    const track = el('div', { className: 'track' }, el('div', { className: 'slot' }), span, cap);
    const markLo = el('div', { className: 'mark', title: 'Bottom of the range. Drag it; double-click to reset.' });
    const markHi = el('div', { className: 'mark', title: 'Top of the range. Drag it; double-click to reset.' });
    const marks = el('div', { className: 'marks' }, markHi, markLo);
    // An LED meter beside the fader, showing the level of the strip's own channel.
    const LEDS = [[0, 'OL', 'r'], [-3, '0', 'y'], [-6, '-3', 'y'], [-12, '-6', 'g'], [-18, '-12', 'g'], [-27, '-18', 'g'], [-36, '-27', 'g'], [-48, '-36', 'g']];
    const meter = el('div', { className: 'meter', title: 'Channel level' }, ...LEDS.map(([, label, c]) => el('i', { className: c, title: label })));
    const box = el('div', { className: 'fader' }, meter, scale, track, marks);
    if (ch?.meter) {
      const leds = [...meter.children];
      let lit = -1;
      viewOffs.push(ch.meter.onChange(() => {
        const peak = Math.max(0, ...(ch.meter.level.value ?? [0]));
        const db = peak > 0 ? 20 * Math.log10(peak) : -200;
        const n = LEDS.filter(([t]) => db >= t).length;
        if (n === lit) return;
        lit = n;
        leds.forEach((led, i) => led.classList.toggle('on', i >= LEDS.length - n));
      }));
    }

    const drawRange = () => {
      const a = toPos(control, obj[lo] ?? 0), b = toPos(control, obj[hi] ?? 1), bottom = Math.min(a, b), top = Math.max(a, b);
      span.style.top = at(top);
      span.style.height = `calc(${(top - bottom).toFixed(4)} * (100% - var(--cap-h)))`;
      markLo.style.top = at(a); markHi.style.top = at(b);
      span.style.display = bottom <= 0.001 && top >= 0.999 ? 'none' : ''; // the whole travel: nothing to mark
    };
    drawRange();
    const drawCap = () => { cap.style.top = `calc(${(1 - toPos(control, control?.normalized.value ?? 0)).toFixed(4)} * (100% - var(--cap-h)))`; };
    const valueAt = (e) => {
      const r = track.getBoundingClientRect(), ch = cap.offsetHeight || 30;
      return Math.min(1, Math.max(0, 1 - (e.clientY - r.top - ch / 2) / Math.max(1, r.height - ch)));
    };

    // Moving the control: latest position wins, one write in flight.
    let busy = false, pending, dragging = false, grab = 0;
    const send = async () => {
      if (busy || !control) return;
      busy = true;
      try { while (pending !== undefined) { const v = pending; pending = undefined; await control.normalized.set(v); } }
      catch (e) { status(`LUNA refused the move: ${e.message || e}`, true); }
      finally { busy = false; }
    };
    box.onpointerdown = (e) => {
      if (e.button !== 0 || !control || e.target.closest('.marks')) return; // the arrows' column is for the range
      e.preventDefault();
      // Grabbing the cap keeps it under the pointer; clicking the slot jumps there.
      grab = e.target === cap ? valueAt(e) - toPos(control, control.normalized.value ?? 0) : 0;
      dragging = true; drags++;
      box.setPointerCapture(e.pointerId);
      try { control.begin(); } catch { /* not touchable */ }
      pending = fromPos(control, Math.min(1, Math.max(0, valueAt(e) - grab))); send();
    };
    box.onpointermove = (e) => { if (dragging) { pending = fromPos(control, Math.min(1, Math.max(0, valueAt(e) - grab))); send(); } };
    const stop = async () => {
      if (!dragging) return;
      dragging = false;
      while (busy || pending !== undefined) { await send(); await new Promise((r) => setTimeout(r, 10)); }
      try { control.end(); } catch { /* released */ }
      dragEnded();
    };
    box.onpointerup = stop; box.onpointercancel = stop; box.onlostpointercapture = stop;
    box.ondblclick = (e) => { if (!e.target.closest('.marks')) control?.resetToDefault?.().catch(() => undefined); };

    // The range arrows. Anywhere in their column grabs the nearer arrow, so they're easy to hit;
    // double-click an arrow to type its value.
    const arrows = [{ mark: markLo, key: lo, name: 'from' }, { mark: markHi, key: hi, name: 'to' }];
    let moving;
    marks.onpointerdown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const v = valueAt(e);
      moving = arrows.reduce((a, b) => (Math.abs(toPos(control, obj[b.key] ?? 0) - v) < Math.abs(toPos(control, obj[a.key] ?? 0) - v) ? b : a));
      drags++;
      marks.setPointerCapture(e.pointerId);
    };
    marks.onpointermove = (e) => {
      if (!moving) return;
      obj[moving.key] = fromPos(control, valueAt(e));
      drawRange();
      readout.textContent = `${moving.name} ${fmt(control, obj[moving.key])}`;
    };
    // The targets move to the new range when you let go.
    const done = () => { if (!moving) return; moving = undefined; readout.textContent = showVal(control); changed(); engine?.nudge(selId); dragEnded(); };
    marks.onpointerup = done; marks.onpointercancel = done; marks.onlostpointercapture = done;
    marks.ondblclick = (e) => {
      e.stopPropagation();
      const v = valueAt(e);
      const which = arrows.reduce((a, b) => (Math.abs(toPos(control, obj[b.key] ?? 0) - v) < Math.abs(toPos(control, obj[a.key] ?? 0) - v) ? b : a));
      typeValue(readout, control, obj[which.key] ?? 0, `${which.name}`, (n) => { obj[which.key] = n; drawRange(); changed(); engine?.nudge(selId); });
    };
    // Click the display to type the control's value.
    readout.title = 'Click to type a value';
    readout.onclick = () => control && typeValue(readout, control, control.normalized.value ?? 0, '', (n) => {
      control.normalized.set(n).catch((err) => status(`LUNA refused the move: ${err.message || err}`, true));
    });

    follow(control, () => { drawCap(); readout.textContent = showVal(control); });
    if (!control) readout.textContent = '—';
    // Keep the scale readable at any height: skip a number that would sit on top of the one above,
    // always keeping the top mark and the bottom (−∞) one.
    const tidy = () => {
      const h = track.clientHeight, ch = cap.offsetHeight || 30;
      if (!h) return;
      const labels = [...scale.children];
      const y = (lab) => ch / 2 + (1 - Number(lab.dataset.v)) * (h - ch);
      let last = -1e9;
      labels.forEach((lab, i) => {
        const at = y(lab), isEnd = i === labels.length - 1;
        const room = isEnd || at - last >= 13;
        lab.style.visibility = room ? '' : 'hidden';
        if (room) {
          if (isEnd && at - last < 13 && i > 0) { const prev = labels.slice(0, i).reverse().find((x) => x.style.visibility !== 'hidden'); if (prev && prev !== labels[0]) prev.style.visibility = 'hidden'; }
          last = at;
        }
      });
    };
    new ResizeObserver(tidy).observe(track);
    return box;
  }

  /** The name tape. Click it to choose the track and control (or Learn one). */
  function scribble(ref, what) {
    const text = C.describe(luna, session, ref);
    const i = text.indexOf(': ');
    const tape = el('button', { className: 'scribble', title: `${text}\nClick to choose the track and control` },
      el('span', { textContent: i > 0 ? text.slice(0, i) : text }), el('small', { textContent: i > 0 ? text.slice(i + 2) : '' }));
    tape.onclick = () => openPicker(what);
    return tape;
  }

  // ---------- the picker: track, control and Learn, for the strip whose tape was clicked ----------
  let picking; // { kind: 'source' | 'target', id? }
  const refOf = (what) => { const link = selected(); return what.kind === 'source' ? link?.source : link?.targets.find((t) => t.id === what.id)?.ref; };
  function applyRef(what, ref) {
    const link = selected();
    if (!link) return;
    if (what.kind === 'source') link.source = ref;
    else {
      const t = link.targets.find((x) => x.id === what.id);
      if (!t) return;
      const fresh = C.newTarget(ref, C.resolve(session, ref));
      Object.assign(t, { ref, min: fresh.min, max: fresh.max });
    }
    changed({ editor: true });
  }
  function renderPicker() {
    if (!picking) { $('picker').hidden = true; return; }
    const ref = refOf(picking);
    if (!ref) { closePicker(); return; }
    $('picker').hidden = false;
    $('picker-title').textContent = picking.kind === 'source' ? 'Source: the control you move' : 'Target: a control that moves with it';
    const pick = (r) => { applyRef(picking, r); renderPicker(); };
    $('picker-body').replaceChildren(
      el('label', {}, el('span', { className: 'label', textContent: 'Track or bus' }), channelSelect(ref, pick)),
      el('label', {}, el('span', { className: 'label', textContent: 'Control' }), controlSelect(ref, pick)),
      learnButton(picking));
  }
  function openPicker(what) { picking = what; renderPicker(); }
  function closePicker() { picking = undefined; stopLearning(); $('picker').hidden = true; }
  $('picker-done').onclick = closePicker;
  $('picker').onclick = (e) => { if (e.target === $('picker')) closePicker(); };

  function led(on, title, onClick) {
    const b = el('button', { className: `led${on ? ' on' : ''}`, title });
    b.onclick = onClick;
    return b;
  }

  /** The fader section of a strip. */
  function faderPanel(caption, faderBox) {
    return el('div', { className: 'fader-panel', title: caption }, faderBox);
  }

  function sourceStrip(link) {
    const src = C.resolve(session, link.source);
    const strip = el('div', { className: `strip source${link.on === false ? ' off' : ''}` });
    const del = el('button', { className: 'x', textContent: 'Delete', title: 'Delete this link' });
    let armed;
    del.onclick = () => {
      if (!armed) { del.textContent = 'Sure?'; armed = setTimeout(() => { armed = undefined; del.textContent = 'Delete'; }, 3000); return; }
      clearTimeout(armed);
      links = links.filter((l) => l !== link);
      selId = links[0]?.id;
      changed({ editor: true });
    };
    strip.append(el('div', { className: 'strip-head' },
      el('span', { className: 'role', textContent: 'SOURCE' }),
      led(link.on !== false, 'This link on or off', () => { link.on = link.on === false; changed({ editor: true }); }), del));
    const n = (link.targets ?? []).length;
    strip.append(el('fieldset', { className: 'controls' }, el('legend', { textContent: 'LINK' }), el('div', { className: 'drives', textContent: n ? `drives ${n} target${n === 1 ? '' : 's'}` : 'add a target →' })));
    const readout = el('div', { className: 'readout' });
    strip.append(faderPanel('SOURCE', fader(src, link, 'sourceMin', 'sourceMax', readout, C.findChannel(session, link.source.channel))), readout, scribble(link.source, { kind: 'source' }));
    return strip;
  }

  function targetStrip(link, t, i) {
    const src = C.resolve(session, link.source);
    const c = C.resolve(session, t.ref);
    const strip = el('div', { className: `strip target${t.on === false ? ' off' : ''}` });
    const remove = el('button', { className: 'x', textContent: '✕', title: 'Remove this target' });
    remove.onclick = () => { link.targets = link.targets.filter((x) => x !== t); changed({ editor: true }); };
    strip.append(el('div', { className: 'strip-head' },
      el('span', { className: 'role', textContent: `TARGET ${i + 1}` }),
      led(t.on !== false, 'This target on or off', () => { t.on = t.on === false; changed({ editor: true }); }), remove));
    const mode = el('div', { className: 'seg' });
    for (const [k, label] of Object.entries(C.MODES)) {
      const b = el('button', { textContent: label, className: t.mode === k ? 'on' : '' });
      b.onclick = () => { t.mode = k; for (const x of mode.children) x.classList.toggle('on', x === b); changed(); engine?.nudge(link.id); };
      mode.append(b);
    }
    const curve = el('select', { title: 'How the target moves across its range' });
    curve.append(...Object.entries(C.CURVES).map(([k, v]) => new Option(v.label, k)));
    curve.value = t.curve ?? 'linear';
    curve.onchange = () => { t.curve = curve.value; changed(); engine?.nudge(link.id); };
    strip.append(el('fieldset', { className: 'controls' }, el('legend', { textContent: 'MODE' }), mode, curve));
    if (c && src && c === src) strip.append(el('div', { className: 'warn', textContent: 'This is the source: left alone.' }));
    const readout = el('div', { className: 'readout' });
    strip.append(faderPanel(`TARGET ${i + 1}`, fader(c, t, 'min', 'max', readout, C.findChannel(session, t.ref.channel))), readout, scribble(t.ref, { kind: 'target', id: t.id }));
    return strip;
  }

  function renderEditor() {
    for (const off of viewOffs.splice(0)) try { off?.(); } catch { /* gone */ }
    const link = selected();
    $('no-link').hidden = !!(link && session);
    $('strips').hidden = !(link && session);
    if (!link || !session) return;
    const add = el('button', { className: 'strip add', textContent: '+ Add target' });
    add.onclick = addTarget;
    $('strips').replaceChildren(sourceStrip(link), ...(link.targets ?? []).map((t, i) => targetStrip(link, t, i)), add);
  }

  // ---------- learn: move a control in LUNA to pick it ----------
  function learnButton(what) {
    const b = el('button', { className: 'learn', textContent: 'Learn', title: 'Move or touch a control in LUNA to pick it' });
    const mine = learning && learning.kind === what.kind && learning.id === what.id;
    if (mine) { b.classList.add('on'); b.textContent = 'Move one…'; }
    b.onclick = () => (mine ? stopLearning('Learn cancelled.') : startLearning(what));
    return b;
  }
  function stopLearning(message) {
    if (!learning) return;
    for (const off of learning.offs) try { off?.(); } catch { /* gone */ }
    clearTimeout(learning.timer);
    learning = undefined;
    if (message) status(message);
    renderEditor();
    if (picking) renderPicker();
  }
  function startLearning(what) {
    stopLearning();
    const offs = [];
    learning = { ...what, offs, timer: setTimeout(() => stopLearning('Nothing moved, so Learn stopped.'), 20000) };
    const picked = (ref) => {
      const link = selected();
      if (!link || !learning) return;
      if (what.kind === 'source') link.source = ref;
      else {
        const t = link.targets.find((x) => x.id === what.id);
        if (t) { const fresh = C.newTarget(ref, C.resolve(session, ref)); Object.assign(t, { ref, min: fresh.min, max: fresh.max }); }
      }
      stopLearning(`Learned ${C.describe(luna, session, ref)}.`);
      changed({ editor: true });
      renderPicker();
    };
    for (const ch of C.channelsOf(session)) {
      for (const { ref } of C.controlsOn(luna, ch)) {
        const control = C.resolve(session, ref);
        if (!control) continue;
        const start = control.normalized.value;
        offs.push(control.normalized.onChange(() => {
          const v = control.normalized.value;
          if (engine?.isEcho(control, v)) return; // Codependent moved it, not you
          if (Math.abs((v ?? 0) - (start ?? 0)) > 0.005) picked(ref);
        }));
        offs.push(control.touchCount?.onChange?.(() => { if ((control.touchCount.value ?? 0) > 0) picked(ref); }));
      }
    }
    status(`Move or touch the control you want in LUNA${what.kind === 'source' ? ' to make it the source' : ' to make it this target'}. Esc cancels.`);
    renderEditor();
    if (picking) renderPicker();
  }

  // ---------- splash ----------
  const SPLASH_MS = 6500; // how long the splash stays up if nobody clicks it
  let splashDecided = false;
  function hideSplash() {
    const sp = $('splash');
    if (sp.hidden || sp.classList.contains('out')) return;
    if (sp.classList.contains('pending')) { splashDecided = true; sp.classList.add('quick'); } // dismissed before it showed
    sp.classList.add('out');
    setTimeout(() => { sp.hidden = true; sp.classList.remove('quick'); }, sp.classList.contains('quick') ? 200 : 500);
  }
  $('splash-version').textContent = `Version ${V.version}${V.stage ? ` ${V.stage}` : ''}`;
  $('splash').onclick = hideSplash;
  // Once per session (or after 8 hours), not every time the window opens.
  function maybeSplash(sessionId) {
    if (splashDecided) return;
    splashDecided = true;
    let last;
    try { last = JSON.parse(localStorage.getItem('codependent.splash') ?? 'null'); } catch { last = null; }
    const fresh = !last || last.session !== sessionId || Date.now() - last.at > 8 * 3600e3;
    try { localStorage.setItem('codependent.splash', JSON.stringify({ session: sessionId, at: fresh ? Date.now() : last.at })); } catch { /* fine */ }
    const sp = $('splash');
    if (!fresh) { sp.classList.add('quick'); hideSplash(); return; }
    const show = () => { sp.classList.remove('pending', 'out'); sp.hidden = false; setTimeout(hideSplash, SPLASH_MS); };
    const imgs = [...sp.querySelectorAll('img')];
    Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; })))).then(show);
  }
  setTimeout(() => maybeSplash('none'), 1500); // no session to go by: decide anyway
  document.querySelector('.nameplate').onclick = () => { const sp = $('splash'); sp.classList.remove('out', 'quick', 'pending'); sp.hidden = false; setTimeout(hideSplash, SPLASH_MS); };

  // ---------- buttons ----------
  $('add-link').onclick = () => {
    const first = C.channelsOf(session)[0];
    if (!first) { status('Add a track to the session first.', true); return; }
    const link = C.newLink({ channel: C.channelUid(first), kind: 'gain' });
    links.push(link);
    selId = link.id;
    changed({ editor: true });
    openPicker({ kind: 'source' });
    startLearning({ kind: 'source' });
  };
  function addTarget() {
    const link = selected();
    if (!link) return;
    // Start with the next track after the source (not a bus), so a new pair is ready to try.
    const tracks = C.channelsOf(session).filter((ch) => ch.trackType);
    const chans = tracks.length > 1 ? tracks : C.channelsOf(session);
    const taken = new Set([link.source.channel, ...link.targets.map((t) => t.ref.channel)]);
    const i = chans.findIndex((ch) => C.channelUid(ch) === link.source.channel);
    const order = [...chans.slice(i + 1), ...chans.slice(0, i + 1)];
    const ch = order.find((c) => !taken.has(C.channelUid(c))) ?? order[0] ?? chans[0];
    const ref = { channel: C.channelUid(ch), kind: link.source.kind === 'param' ? 'gain' : link.source.kind, output: link.source.kind === 'send' ? link.source.output : undefined };
    const resolved = C.resolve(session, ref) ? ref : { channel: C.channelUid(ch), kind: 'gain' };
    link.targets.push(C.newTarget(resolved, C.resolve(session, resolved)));
    changed({ editor: true });
    const strips = $('strips'); strips.scrollLeft = strips.scrollWidth;
  }

  function setPower(on) {
    $('power').classList.toggle('on', on);
    $('power').textContent = on ? 'Links on' : 'Links off';
    engine?.setEnabled(on);
    status(on ? '' : 'All links are off: the targets stay where they are until you turn them back on.');
  }
  $('power').onclick = () => setPower(!$('power').classList.contains('on'));
  $('help-btn').onclick = () => { $('help').hidden = false; };
  $('help-close').onclick = () => { $('help').hidden = true; };
  $('help').onclick = (e) => { if (e.target === $('help')) $('help').hidden = true; };
  addEventListener('keydown', (e) => {
    if (!$('splash').hidden) { hideSplash(); if (e.key !== ' ') return; }
    if (e.key === 'Escape') { if (!$('help').hidden) $('help').hidden = true; else if (picking) closePicker(); else stopLearning('Learn cancelled.'); return; }
    if (e.target.closest?.('input, select') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '?') { $('help').hidden = !$('help').hidden; e.preventDefault(); }
    else if (e.key.toLowerCase() === 'o') { $('power').click(); e.preventDefault(); }
    // LUNA doesn't see Space while this window has focus, so pass it on.
    else if (e.key === ' ') { e.preventDefault(); session?.transport?.toggle?.().catch?.(() => undefined); }
  });

  // ---------- LUNA ----------
  // LUNA reports a change to the track list whenever anything about a track arrives, loading
  // included, so only reload when the tracks, their names, sends or plugins really changed.
  // (Reloading on every report redrew the editor non-stop, and swallowed every click.)
  let reloadTimer, lastShape = '';
  const shape = () => C.channelsOf(session).map((ch) => [C.channelUid(ch), C.channelName(ch),
    (ch.outputs?.items ?? []).filter((o) => o.isSend).map((o) => o.id).join(','),
    (ch.loadedEffects ?? []).map((x) => `${x.id}=${x.pluginId?.value ?? ''}`).join(',')].join('|')).join('\n');
  async function reloadChannels() {
    if (!session) return;
    const before = shape();
    if (before === lastShape) return;
    await Promise.all(C.channelsOf(session).map((ch) => C.loadChannel(ch)));
    lastShape = shape();
    engine?.rebind();
    renderList();
    if (!learning) renderEditorSoon();
  }

  async function bind() {
    const current = luna.sessions.current();
    if (current === session) return;
    stopLearning();
    for (const off of sessionOffs.splice(0)) try { off?.(); } catch { /* gone */ }
    engine?.stop(); engine = undefined;
    session = current; links = []; selId = undefined;
    if (session) maybeSplash(session.id ?? session.uid?.value ?? 'session');
    $('add-link').disabled = true;
    renderList(); renderEditor();
    if (!session) { status('Open a session in LUNA to link its controls.'); return; }
    status('Loading the session…');
    await session.ready().catch(() => undefined);
    await Promise.all([session.tracks?.load?.(), session.buses?.load?.()].map((p) => p?.catch?.(() => undefined)));
    await Promise.all(C.channelsOf(session).map((ch) => C.loadChannel(ch)));
    if (session !== current) return;
    lastShape = shape();
    links = await C.loadLinks(session);
    selId = links[0]?.id;
    engine = new C.Engine(luna, session, {
      onActivity: (id) => pulse(id),
      onError: (e) => status(`LUNA refused a move: ${e.message || e}`, true),
    });
    engine.setLinks(links);
    setPower(true);
    $('add-link').disabled = false;
    const soon = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(reloadChannels, 300); };
    sessionOffs.push(session.tracks?.onChange?.(soon), session.buses?.onChange?.(soon));
    renderList(); renderEditor();
    status(links.length ? `${links.length} link${links.length === 1 ? '' : 's'} active. They keep working with this window closed.` : '');
  }

  async function connect() {
    for (let i = 0; i < 40 && !luna; i++) {
      try { luna = await Luna.connect(); } catch { await new Promise((r) => setTimeout(r, 3000)); }
    }
    if (!luna) return status('Not connected to LUNA.', true);
    await luna.sessions.ready().catch(() => undefined);
    luna.sessions.focused.onChange(bind);
    luna.sessions.items.onChange(bind);
    await bind();
  }

  renderList(); renderEditor();
  connect();
})();
