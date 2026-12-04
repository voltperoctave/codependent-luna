// Codependent: the engine. Classic script: sets globalThis.Codependent.
// A link has one source control and any number of targets. When the source moves, each target
// moves too: following it or inverted, within its own range, along a curve. Like a Transformer
// in Logic's environment, for LUNA's faders, pans, mutes, sends and plugin parameters.
(() => {
  const ADD_ON_ID = 'com.eventfieldaudio.codependent.luna';
  const STORE = 'com.eventfieldaudio.codependent';
  const ECHO_TOLERANCE = 0.004; // normalized: a change this close to what we wrote is our own
  const ECHO_MS = 1500;
  const IDLE_MS = 400; // a source moving with nobody touching it (automation) counts as one gesture until it rests

  // ---------- mapping ----------
  const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const CURVES = {
    linear: { label: 'Linear', f: (p) => p },
    slow: { label: 'Slow start', f: (p) => p * p },
    fast: { label: 'Fast start', f: (p) => Math.sqrt(p) },
    s: { label: 'S-curve', f: (p) => p * p * (3 - 2 * p) },
  };
  const MODES = { follow: 'Follow', invert: 'Invert' };

  /**
   * Where a target goes for a source position, all normalized 0..1. The source's own range is
   * stretched to 0..1 (outside it the target holds at its end), shaped by the curve, inverted
   * if asked, then squeezed into the target's range. A switch target (mute) flips at halfway.
   */
  function mapValue(source, link, target, isSwitch = false) {
    const lo = link.sourceMin ?? 0, hi = link.sourceMax ?? 1;
    let p = hi === lo ? (source >= hi ? 1 : 0) : clamp01((source - lo) / (hi - lo));
    p = (CURVES[target.curve] ?? CURVES.linear).f(p);
    if (target.mode === 'invert') p = 1 - p;
    const out = (target.min ?? 0) + p * ((target.max ?? 1) - (target.min ?? 0));
    return isSwitch ? (out >= 0.5 ? 1 : 0) : clamp01(out);
  }

  // ---------- naming and finding controls ----------
  // A control is kept as a reference that survives reloads: { channel: uid, kind, output?, slot?, param? }.
  const channelsOf = (session) => [...(session.tracksInOrder ?? []), ...(session.buses?.items ?? [])]
    .filter((c) => !['click', 'count_in'].includes(c.trackType?.value ?? ''));
  const channelUid = (ch) => ch.uid?.value ?? ch.id;
  const channelName = (ch) => ch.name?.value || ch.id;
  const findChannel = (session, uid) => channelsOf(session).find((c) => channelUid(c) === uid);

  /** Load what a channel's control list needs: its strip, sends and plugin parameters. */
  async function loadChannel(ch) {
    await ch.loadStrip?.().catch(() => undefined);
    await ch.outputs?.load?.().catch(() => undefined);
    await ch.effects?.load?.().catch(() => undefined);
    for (const slot of ch.loadedEffects ?? []) await slot.controls?.load?.().catch(() => undefined);
  }

  function pluginLabel(luna, slot) {
    const id = slot.pluginId?.value;
    return slot.pluginName?.value || luna?.plugins?.byId?.(id)?.name?.value || (id ? id.split('.').pop() : slot.id);
  }

  /** Every control on a channel a link can use, as [{ ref, label, group }]. */
  function controlsOn(luna, ch) {
    const uid = channelUid(ch);
    const list = [{ ref: { channel: uid, kind: 'gain' }, label: 'Fader', group: 'Mixer' }];
    const pans = ['pan', 'pan_left', 'pan_right'].filter((n) => ch.main?.controls?.byId?.(n));
    for (const n of pans.length ? pans : ['pan']) list.push({ ref: { channel: uid, kind: n }, label: { pan: 'Pan', pan_left: 'Pan left', pan_right: 'Pan right' }[n], group: 'Mixer' });
    list.push({ ref: { channel: uid, kind: 'mute' }, label: 'Mute', group: 'Mixer' });
    const sends = (ch.outputs?.items ?? []).filter((o) => o.isSend).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    for (const s of sends) {
      const to = s.destinations?.value?.[0]?.name;
      list.push({ ref: { channel: uid, kind: 'send', output: s.id }, label: `Send ${(s.index ?? 0) + 1}${to ? ` (${to})` : ''}`, group: 'Sends' });
    }
    for (const slot of ch.loadedEffects ?? []) {
      if (Luna.isRecordFxSlot?.(slot.id)) continue;
      const name = pluginLabel(luna, slot);
      for (const c of slot.params ?? []) {
        if (c.automatable?.value === false) continue;
        list.push({ ref: { channel: uid, kind: 'param', slot: slot.id, param: c.id }, label: c.name?.value || c.id, group: name });
      }
    }
    return list;
  }

  /** The live Control for a reference, or undefined when it is gone. */
  function resolve(session, ref) {
    const ch = ref && findChannel(session, ref.channel);
    if (!ch) return undefined;
    switch (ref.kind) {
      case 'gain': return ch.gain;
      case 'pan': case 'pan_left': case 'pan_right': return ch.main?.controls?.get?.(ref.kind);
      case 'mute': return ch.mute;
      case 'send': return ch.outputs?.byId?.(ref.output)?.gain;
      case 'param': {
        const slot = ch.effects?.byId?.(ref.slot);
        return slot?.params?.find((c) => c.id === ref.param);
      }
      default: return undefined;
    }
  }

  /** "Vox: Fader", "Drums: Send 2 (Verb)", "Bass: 1176 Ratio". */
  function describe(luna, session, ref) {
    const ch = ref && findChannel(session, ref.channel);
    if (!ch) return 'Missing track';
    const found = controlsOn(luna, ch).find((c) => sameRef(c.ref, ref));
    if (!found) return `${channelName(ch)}: missing control`;
    return `${channelName(ch)}: ${found.group === 'Mixer' || found.group === 'Sends' ? '' : `${found.group} `}${found.label}`;
  }
  const sameRef = (a, b) => !!a && !!b && a.channel === b.channel && a.kind === b.kind && (a.output ?? '') === (b.output ?? '') && (a.slot ?? '') === (b.slot ?? '') && (a.param ?? '') === (b.param ?? '');

  /** A normalized value as the control's own unit: dB for faders and sends, L/R for pans, % otherwise. */
  function formatNormalized(control, n) {
    if (n === undefined || n === null || Number.isNaN(n)) return '';
    const taper = control?.taper?.value;
    if (taper) { const db = taper.toDb(n); return db <= -144 || !Number.isFinite(db) ? '−∞ dB' : `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`; }
    const id = control?.id ?? '';
    if (/pan/.test(id)) { const v = Math.round((n - 0.5) * 200); return v === 0 ? 'C' : v < 0 ? `L${-v}` : `R${v}`; }
    if (control?.isSwitch) return n >= 0.5 ? 'On' : 'Off';
    return `${Math.round(n * 100)}%`;
  }

  /**
   * Read a typed value for a control as a normalized 0..1, or undefined: dB for faders and sends
   * (-6, +3.5, -inf), L/C/R or -100..100 for pans, on/off for switches, a percentage otherwise.
   */
  function parseNormalized(control, text) {
    const t = String(text ?? '').trim().toLowerCase().replace(/db$/, '').replace(/\s+/g, '').replace('−', '-');
    if (!t) return undefined;
    const taper = control?.taper?.value;
    if (taper) {
      if (/^-?(inf|∞|-∞)$/.test(t) || t === '-∞') return 0;
      const db = Number(t.replace(/^\+/, ''));
      if (!Number.isFinite(db)) return undefined;
      return clamp01(taper.toNormalized(Math.min(taper.maxDb, Math.max(taper.minDb, db))));
    }
    if (/pan/.test(control?.id ?? '')) {
      if (t === 'c' || t === 'centre' || t === 'center') return 0.5;
      const m = /^([lr])(\d+(\.\d+)?)$/.exec(t);
      const v = m ? (m[1] === 'l' ? -1 : 1) * Number(m[2]) : Number(t);
      return Number.isFinite(v) ? clamp01(0.5 + Math.max(-100, Math.min(100, v)) / 200) : undefined;
    }
    if (control?.isSwitch) return ['on', '1', 'yes'].includes(t) ? 1 : ['off', '0', 'no'].includes(t) ? 0 : undefined;
    const pct = Number(t.replace(/%$/, ''));
    return Number.isFinite(pct) ? clamp01(pct / 100) : undefined;
  }

  // ---------- storage ----------
  async function loadLinks(session) {
    try {
      const store = session.storage.context(STORE);
      await store.load();
      const v = store.value('links', 'all').value;
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  }
  async function saveLinks(session, links) {
    const store = session.storage.context(STORE);
    await store.load().catch(() => undefined);
    if (store.value('links', 'all').value === undefined) await store.add('links', 'all', links);
    else await store.set('links', 'all', links);
  }

  // ---------- the engine ----------
  /**
   * Follows every enabled link's source and writes its targets. Moves are not passed on from a
   * target to its own links (no chains), which is also what stops two links that point at
   * each other from feeding back.
   */
  class Engine {
    constructor(luna, session, { onActivity, onError } = {}) {
      this.luna = luna; this.session = session;
      this.onActivity = onActivity; this.onError = onError;
      this.links = []; this.offs = []; this.enabled = true;
      this.expected = new Map(); // control uid -> { v, t }: what we last wrote
      this.writers = new Map();  // control uid -> { pending, busy, control }
      this.gestures = new Map(); // link id -> { touched, idleTimer, targets: Set<Control> }
    }

    setLinks(links) { this.links = links; this.rebind(); }
    setEnabled(on) { this.enabled = on; if (!on) this.releaseAll(); }

    stop() { for (const off of this.offs.splice(0)) try { off?.(); } catch { /* gone */ } this.releaseAll(); }

    rebind() {
      this.stop();
      for (const link of this.links) {
        if (link.on === false) continue;
        const src = resolve(this.session, link.source);
        if (!src) continue;
        const onMove = () => this.sourceMoved(link, src);
        this.offs.push(src.normalized.onChange(onMove));
        this.offs.push(src.touchCount?.onChange?.(() => this.touchChanged(link, src)));
      }
    }

    isEcho(control, v) {
      const key = control.uid?.value ?? control.id;
      const e = this.expected.get(key);
      if (!e) return false;
      if (Date.now() - e.t > ECHO_MS) { this.expected.delete(key); return false; }
      return Math.abs(e.v - v) <= ECHO_TOLERANCE;
    }

    sourceMoved(link, src) {
      const v = src.normalized.value;
      if (!this.enabled || v === undefined || v === null) return;
      if (this.isEcho(src, v)) return; // we moved it: don't pass it on
      const g = this.gesture(link);
      if (!g.touched) { clearTimeout(g.idleTimer); g.idleTimer = setTimeout(() => this.endGesture(link), IDLE_MS); }
      const outs = [];
      for (const t of link.targets ?? []) {
        if (t.on === false) continue;
        const c = resolve(this.session, t.ref);
        if (!c || c === src) continue;
        const out = mapValue(v, link, t, c.isSwitch);
        this.beginTarget(g, c);
        this.write(c, out);
        outs.push({ id: t.id, value: out });
      }
      this.onActivity?.(link.id, v, outs);
    }

    /** Re-apply a link at the source's current position: after its range or mode changes. */
    nudge(linkId) {
      const link = this.links.find((l) => l.id === linkId);
      const src = link && link.on !== false && resolve(this.session, link.source);
      if (src) this.sourceMoved(link, src);
    }

    touchChanged(link, src) {
      const g = this.gesture(link);
      const touched = (src.touchCount?.value ?? 0) > 0;
      if (touched === g.touched) return;
      g.touched = touched;
      clearTimeout(g.idleTimer);
      if (!touched) this.endGesture(link);
    }

    gesture(link) {
      let g = this.gestures.get(link.id);
      if (!g) this.gestures.set(link.id, (g = { touched: false, idleTimer: 0, targets: new Set() }));
      return g;
    }

    /** Hold a touch on the target for the whole move: one undo step, and Touch/Latch automation records. */
    beginTarget(g, c) {
      if (g.targets.has(c) || !c.touchable) return;
      g.targets.add(c);
      try { c.begin(); } catch { /* not touchable */ }
    }

    async endGesture(link) {
      const g = this.gestures.get(link.id);
      if (!g) return;
      clearTimeout(g.idleTimer);
      const held = [...g.targets];
      g.targets.clear();
      for (const c of held) {
        await this.drain(c);
        try { c.end(); } catch { /* already released */ }
      }
    }

    releaseAll() { for (const id of [...this.gestures.keys()]) this.endGesture({ id }); }

    /** Latest value wins: one write in flight per control, so a fast move never queues up. */
    write(control, value) {
      const key = control.uid?.value ?? control.id;
      let w = this.writers.get(key);
      if (!w) this.writers.set(key, (w = { pending: undefined, busy: undefined, control }));
      w.pending = value;
      if (w.busy) return;
      // Clear busy only once the flush has really finished, even when it finishes at once
      // (a value the control already has); and pick up anything that came in at the end.
      const run = this.flush(key, w);
      w.busy = run;
      run.then(() => {
        if (w.busy === run) w.busy = undefined;
        if (w.pending !== undefined) this.write(w.control, w.pending);
      });
    }
    async flush(key, w) {
      try {
        while (w.pending !== undefined) {
          const v = w.pending; w.pending = undefined;
          if (Math.abs((w.control.normalized.value ?? -1) - v) < 1e-6) continue;
          this.expected.set(key, { v, t: Date.now() });
          await w.control.normalized.set(v);
        }
      } catch (error) {
        w.pending = undefined;
        this.onError?.(error);
      }
    }
    async drain(control) {
      const w = this.writers.get(control.uid?.value ?? control.id);
      while (w?.busy) await w.busy;
    }
  }

  const newId = () => Math.random().toString(36).slice(2, 10);
  function newLink(source) {
    return { id: newId(), name: '', on: true, source, sourceMin: 0, sourceMax: 1, targets: [] };
  }
  function newTarget(ref, control) {
    // A fader or send inverted against another: full fader travel on the source takes the
    // target from 0 dB down to silence, so a crossfade never goes above unity.
    const unity = control?.taper?.value ? control.taper.value.toNormalized(0) : 1;
    return { id: newId(), ref, mode: 'invert', min: 0, max: unity, curve: 'linear', on: true };
  }

  globalThis.Codependent = {
    ADD_ON_ID, CURVES, MODES, mapValue, channelsOf, channelUid, channelName, findChannel, loadChannel,
    controlsOn, resolve, describe, sameRef, formatNormalized, parseNormalized, loadLinks, saveLinks, Engine, newLink, newTarget,
  };
})();
