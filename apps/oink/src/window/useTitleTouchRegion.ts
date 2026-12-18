import { useEffect, type RefObject } from 'react';
import { shell } from '../api/client';

/** `[x, y, width, height]` in CSS pixels from the page's top left. */
export type PageRect = [number, number, number, number];

const pageRect = (r: DOMRect): PageRect => [r.left, r.top, r.width, r.height];

/**
 * Where a finger may move the window: the bar, minus every element in it that
 * takes presses of its own. It matches the mouse, which moves the window only
 * when a press lands on the bar itself (`target === currentTarget`).
 */
export function titleTouchRegion(bar: HTMLElement): { areas: PageRect[]; holes: PageRect[] } {
  const holes: PageRect[] = [];
  for (const element of bar.querySelectorAll('*')) {
    const style = getComputedStyle(element);
    if (style.pointerEvents === 'none' || style.visibility === 'hidden' || style.display === 'none') continue;
    const r = element.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) holes.push(pageRect(r));
  }
  const r = bar.getBoundingClientRect();
  return { areas: r.width > 0 && r.height > 0 ? [pageRect(r)] : [], holes };
}

/**
 * Keeps the native shell told where a finger may move the window. On a Mac touch
 * screen the move starts in AppKit when a touch begins, before the page hears of
 * it, so the shell must already know the bar's empty area.
 */
export function useTitleTouchRegion(bar: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const element = bar.current;
    if (!enabled || !element) return;
    let frame = 0;
    let sent = '';
    const report = () => {
      frame = 0;
      const { areas, holes } = titleTouchRegion(element);
      const key = JSON.stringify([areas, holes]);
      if (key === sent) return;
      sent = key;
      void shell.titleTouchRegion(areas, holes).catch(() => { sent = ''; });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(report); };
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    const mutation = new MutationObserver(schedule);
    mutation.observe(element, { subtree: true, childList: true, attributes: true, characterData: true });
    // The window's own state (covered, platform, active) restyles the bar's children.
    const root = element.parentElement;
    if (root) mutation.observe(root, { attributes: true });
    window.addEventListener('resize', schedule);
    element.addEventListener('transitionend', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener('resize', schedule);
      element.removeEventListener('transitionend', schedule);
      void shell.titleTouchRegion([], []).catch(() => {});
    };
  }, [bar, enabled]);
}
