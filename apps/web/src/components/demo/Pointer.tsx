'use client';

/**
 * Where to tap. A pulsing ring around the one thing to do, a guard that keeps every other tap from
 * doing anything (the ring is nudged instead), and, when the demo plays by itself, a drawn fingertip
 * or pointer that goes there and taps.
 */
import { useEffect, useRef, useState } from 'react';

export type Find = () => HTMLElement | null;

export interface TapTarget {
  find: Find;
  /** Called once, just after the target was tapped. */
  done: () => void;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How long the pointer takes to get there, and rests before pressing, when playing. */
const TRAVEL_MS = 560;
const REST_MS = 300;
/** A target must have stood still this long before the player goes to it. */
const SETTLE_MS = 450;

const BLOCKED = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'dragover', 'drop'] as const;
const KEYS = new Set(['Enter', ' ', 'Escape', 'ArrowLeft', 'ArrowRight']);

function usable(el: HTMLElement | null): el is HTMLElement {
  if (!el || (el as HTMLButtonElement).disabled) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** Numbers the targets, so a test can tell the next thing to tap from the one just tapped. */
const serials = new WeakMap<TapTarget, number>();
let serial = 0;
function numberOf(t: TapTarget): number {
  if (!serials.has(t)) serials.set(t, ++serial);
  return serials.get(t)!;
}

/**
 * Scrolls the screen's own scrolling boxes (and its page) to bring the target to the middle. Not
 * scrollIntoView, which would also scroll the page that frames this one.
 */
function centre(el: HTMLElement): void {
  for (let box = el.parentElement; box; box = box.parentElement) {
    const page = box === document.documentElement;
    if (!page && (box.scrollHeight <= box.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(box).overflowY))) continue;
    const r = el.getBoundingClientRect();
    const top = page ? 0 : box.getBoundingClientRect().top;
    box.scrollTop += r.top + r.height / 2 - (top + box.clientHeight / 2);
  }
}

export function TapGuide({ target, ring, play, finger }: { target: TapTarget | null; ring: boolean; play: boolean; finger: boolean }) {
  const [box, setBox] = useState<Box | null>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [pressing, setPressing] = useState(false);
  const [nudge, setNudge] = useState(0);
  const current = useRef(target);
  current.current = target;

  // Nothing but the ringed thing answers. Scrolling and the Tab key are left alone.
  useEffect(() => {
    const guard = (e: Event) => {
      if (e.type === 'keydown' && !KEYS.has((e as KeyboardEvent).key)) return;
      const el = current.current?.find() ?? null;
      const hit = !!el && e.target instanceof Node && el.contains(e.target) && (e as KeyboardEvent).key !== 'Escape';
      if (hit) {
        // The real screens link into the signed-in app; here the story moves instead.
        if (e.type === 'click') {
          if (el.closest('a[href]')) e.preventDefault();
          const done = current.current!.done;
          setTimeout(done, 0);
        }
        return;
      }
      e.stopPropagation();
      if (e.cancelable) e.preventDefault();
      if (e.type === 'click' || e.type === 'keydown') setNudge((n) => n + 1);
    };
    for (const type of [...BLOCKED, 'keydown'] as const) window.addEventListener(type, guard, { capture: true });
    return () => {
      for (const type of [...BLOCKED, 'keydown'] as const) window.removeEventListener(type, guard, { capture: true });
    };
  }, []);

  // The ring follows its target, scrolling it into view when something covers it.
  useEffect(() => {
    if (!target) {
      setBox(null);
      return;
    }
    let frame = 0;
    let scrolled = 0;
    let since = 0;
    let last = '';
    let timers: ReturnType<typeof setTimeout>[] = [];
    let started = false;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const el = target.find();
      if (!usable(el)) {
        setBox(null);
        since = 0;
        return;
      }
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!(top && el.contains(top)) && now - scrolled > 400) {
        scrolled = now;
        centre(el);
      }
      const next = { x: r.left, y: r.top, w: r.width, h: r.height };
      const key = `${Math.round(next.x)},${Math.round(next.y)},${Math.round(next.w)},${Math.round(next.h)}`;
      if (key !== last) {
        last = key;
        since = now;
        setBox(next);
      } else {
        setBox((b) => b ?? next);
        since ||= now;
      }
      if (!play || started || now - since < SETTLE_MS) return;
      started = true;
      setAt({ x: next.x + Math.min(next.w / 2, next.w - 8), y: next.y + next.h / 2 });
      timers = [
        setTimeout(() => setPressing(true), TRAVEL_MS + REST_MS),
        setTimeout(() => {
          setPressing(false);
          target.find()?.click();
        }, TRAVEL_MS + REST_MS + 220),
      ];
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      for (const t of timers) clearTimeout(t);
      setPressing(false);
      setBox(null);
    };
  }, [target, play]);

  // A full-screen viewer or sheet is drawn over the page, so the ring goes above everything.
  return (
    <>
      {ring && box ? (
        <div
          key={nudge}
          data-demo-ring={target ? numberOf(target) : ''}
          aria-hidden="true"
          className={`pointer-events-none fixed z-[300] rounded-2xl ${nudge ? 'demo-nudge' : ''}`}
          style={{ left: box.x - 5, top: box.y - 5, width: box.w + 10, height: box.h + 10 }}
        >
          <span className="demo-ring absolute inset-0 rounded-2xl" />
        </div>
      ) : null}
      {play ? (
        <div
          aria-hidden="true"
          data-demo-pointer
          className="pointer-events-none fixed top-0 left-0 z-[310]"
          style={{
            transform: `translate(${at?.x ?? 40}px, ${at?.y ?? 40}px)`,
            transition: `transform ${TRAVEL_MS}ms cubic-bezier(0.3, 0.7, 0.2, 1)`,
          }}
        >
          {finger ? (
            <span
              className="absolute -top-5 -left-5 block size-10 rounded-full border-2 border-white bg-black/35 shadow-raised transition-transform"
              style={{ transform: pressing ? 'scale(0.72)' : 'scale(1)' }}
            />
          ) : (
            <svg width="26" height="30" viewBox="0 0 26 30" className="drop-shadow-md transition-transform" style={{ transform: pressing ? 'scale(0.82)' : 'scale(1)' }}>
              <path d="M2 2v22l6-5 4 9 5-2-4-9h8z" fill="#fff" stroke="#111" strokeWidth="2" strokeLinejoin="round" />
            </svg>
          )}
        </div>
      ) : null}
    </>
  );
}
