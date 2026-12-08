# Codependent changelog

## 0.2.0 beta

- Fader strips are now a fixed width; long track names no longer stretch a column. The name tape truncates with an ellipsis, with the full name on hover.

## 0.1.0 beta

First beta.

- Links: one source control drives any number of targets: faders, pans, mutes, sends and plugin parameters on tracks and buses.
- Follow or Invert, a range for each target, a source range, and Linear, Slow start, Fast start or S-curve.
- A console: the source and each target are channel strips with long faders on an evenly spaced desk scale (10, 5, 0, 5, 10, 20, 30, 40, ∞), LED meters showing each track's level, displays and name tapes, in the splash screen's colours.
- Drag any fader to move it in LUNA, or click its display to type a value; double-click a fader for its default. Drag beside a fader's arrows to set its range, or double-click an arrow to type it.
- Learn: move a control in LUNA to pick it. Click a strip's name tape to change its track or control.
- Touch, Latch and Write automation on a target records while you move the source; each move is one undo step.
- Links are saved in the session and keep working with the window closed. Links on (O) turns them all off and on.
- Links don't chain, so two links pointing at each other can't feed back.
- Splash screen once per session; click the logo to see it again.
