/**
 * Whether the latest pointer press came from a finger on a Mac touch screen.
 *
 * macOS 27 hands WebKit a finger as an emulated mouse: `pointerType` is
 * "mouse", `buttons` is 1, and nothing in the event tells it apart. When a
 * finger lands on the web view, before AppKit sends WebKit the press it makes
 * from it, the native shell (`main_window_touch.rs`) bumps
 * `window.__oinkTouchPress` and stamps `window.__oinkTouchAt`. The script and
 * the press reach the web process over the same IPC connection, so the bump has
 * run by the time that press's pointerdown is dispatched. A mouse press leaves
 * both alone.
 *
 * A finger that never turns into a press must not mark a later mouse press, so
 * a mark only counts while it is fresh.
 *
 * Read it from pointerdown, mousedown or the click a press ends in; it stays
 * valid until the next press. Keyboard activations (click `detail` 0) are not
 * presses and must not consult it.
 */
declare global {
  interface Window {
    __oinkTouchPress?: number;
    __oinkTouchAt?: number;
  }
}

/** How long after a finger lands its press may still arrive (a long press comes late). */
export const TOUCH_MARK_FRESH_MS = 1500;

let seen = 0;
let touch = false;

function onPress() {
  const count = window.__oinkTouchPress ?? 0;
  const at = window.__oinkTouchAt ?? Number.NEGATIVE_INFINITY;
  touch = count !== seen && performance.now() - at < TOUCH_MARK_FRESH_MS;
  seen = count;
}

if (typeof window !== 'undefined') {
  seen = window.__oinkTouchPress ?? 0;
  // Capture on window runs before any element's (and React's root) listener.
  window.addEventListener('pointerdown', onPress, { capture: true });
}

export function pressIsTouch(): boolean {
  return touch;
}
