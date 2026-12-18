// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { titleTouchRegion } from './useTitleTouchRegion';

const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('title bar touch region', () => {
  it('is the bar minus the controls that take presses of their own', () => {
    document.body.innerHTML = `<div id="bar">
      <div id="lights" style="visibility:hidden;pointer-events:none"><button id="close"></button></div>
      <button id="toggle"></button>
      <div id="center" style="pointer-events:none"><span id="label">Paused</span></div>
      <div id="end"><button id="action"></button></div>
    </div>`;
    const rects: Record<string, DOMRect> = {
      bar: box(24, 24, 1040, 44), lights: box(42, 30, 60, 32), close: box(42, 30, 14, 14),
      toggle: box(110, 30, 32, 32), center: box(500, 30, 80, 32), label: box(500, 30, 80, 32),
      end: box(980, 30, 70, 32), action: box(1010, 30, 32, 32),
    };
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return rects[this.id] ?? box(0, 0, 0, 0);
    });
    const region = titleTouchRegion(document.getElementById('bar')!);
    expect(region.areas).toEqual([[24, 24, 1040, 44]]);
    // Hidden traffic lights and the pointer-transparent centre do not block the move.
    expect(region.holes).toEqual([[110, 30, 32, 32], [980, 30, 70, 32], [1010, 30, 32, 32]]);
  });
});
