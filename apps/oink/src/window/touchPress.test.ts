// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pressIsTouch, TOUCH_MARK_FRESH_MS } from './touchPress';

// What the native shell runs when a finger lands.
const finger = () => {
  window.__oinkTouchPress = (window.__oinkTouchPress ?? 0) + 1;
  window.__oinkTouchAt = performance.now();
};
const press = () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));

describe('touch presses', () => {
  afterEach(() => vi.useRealTimers());

  it('counts a press as a finger only when the shell marked it first', () => {
    press();
    expect(pressIsTouch()).toBe(false);
    finger();
    press();
    expect(pressIsTouch()).toBe(true);
    // The mark holds until the next press, so the press's click still sees it.
    expect(pressIsTouch()).toBe(true);
    press();
    expect(pressIsTouch()).toBe(false);
    finger();
    finger();
    press();
    expect(pressIsTouch()).toBe(true);
  });

  it('ignores a stale mark from a finger that never pressed', () => {
    vi.useFakeTimers();
    finger();
    vi.advanceTimersByTime(TOUCH_MARK_FRESH_MS + 1);
    press();
    expect(pressIsTouch()).toBe(false);
    // A long press still arrives in time.
    finger();
    vi.advanceTimersByTime(TOUCH_MARK_FRESH_MS - 200);
    press();
    expect(pressIsTouch()).toBe(true);
  });
});
