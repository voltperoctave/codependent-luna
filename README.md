# Codependent for LUNA

A LUNA Add On by EventField Audio that links LUNA's controls, like a Transformer in Logic's
environment. Move one control and others move with it: following it, or the opposite way, each
within its own range and along its own curve.

- **Any control:** faders, pans, mutes, sends and plugin parameters, on tracks and buses.
- **One to many:** one source can drive as many targets as you like.
- **Follow or Invert:** move a fader up and another goes down, for crossfades and ducking moves.
- **Ranges:** limit where each target can go, and which part of the source's travel does anything.
- **Curves:** Linear, Slow start, Fast start or S-curve.
- **Learn:** move a control in LUNA to pick it.
- **A console:** the source and its targets are channel strips with long faders and LED meters, laid out like a classic British desk, in the splash screen's colours. Drag any fader to move it in LUNA; the arrows beside it set its range.
- A splash screen and banner with the Codependent artwork.
- **Automation:** put a target track in Touch, Latch or Write and its moves are recorded while you
  move the source.
- Links are saved in the session and keep working with the window closed.

## Using it

1. Open a session, then **Add Ons > Windows > Codependent**.
2. Press **+ New link** and move the control you want to drive. To change it later, click the strip's
   name tape at the bottom.
3. Press **+ Add target** for each control that should move with it (click its name tape to choose
   the track and control), then choose **Follow** or **Invert**, its curve, and its range with the
   arrows beside its fader (double-click an arrow, or click a display, to type a value).
4. Move the source. **Links on** (O) turns every link off and on; **?** opens the help.

A new fader or send target starts inverted between silence and 0 dB, so a crossfade never goes
above unity. Links don't chain: a target that is also another link's source doesn't pass the move
on, which also stops two links that point at each other from fighting.

## Install

Download **Codependent.lunaaddon** from the releases and double-click it. LUNA adds it under
**Add Ons > Windows**. Needs LUNA 3.1.1 or later.

## Developing

`npx ua-builder install` links this folder into LUNA's Add Ons folder; `npm test` runs the tests
against the SDK's simulated LUNA.

| File | What it does |
|---|---|
| `logic.js` | The engine: mapping, finding controls, following sources, writing targets, saving links. |
| `main.js` | The window. |
| `tests/add-on.test.js` | Tests. |

## Licence

Copyright (c) 2026 James Richmond (EventField Audio). All rights reserved. See LICENSE.
