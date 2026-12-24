'use client';

/**
 * The page around the demo's app screen: one instruction above it, the device it is on (a frame the
 * step chooses, not the visitor), Skip and Back under it, and one line saying it is a demo. The app
 * screen is a page of its own in a frame of the device's real size, scaled to fit, so it lays
 * itself out exactly as it would on that device. With ?clean=1 only the screen is shown, for video.
 */
import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Logo } from '@/components/app/Logo';
import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';
import type { DemoMessage } from './DemoApp';
import { CONTROLS, DEVICE_OF, INSTRUCTIONS, type Device, type Step } from './strings';

/** Each device's screen, in the sizes a browser on it reports. */
const SIZES: Record<Device, { w: number; h: number }> = { phone: { w: 390, h: 780 }, laptop: { w: 1152, h: 720 }, desktop: { w: 1440, h: 810 } };
/** For footage: scaled up to 1080x1920, 1920x1080 and 2560x1440. */
const FOOTAGE: Record<Device, { w: number; h: number }> = { phone: { w: 360, h: 640 }, laptop: { w: 1280, h: 720 }, desktop: { w: 1600, h: 900 } };
/** Below this the visitor is taken to be on a phone, and the demo fills the screen. */
const SMALL = 640;

export function DemoShell() {
  const [query, setQuery] = useState<{ search: string; clean: boolean; only: Device | null } | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [small, setSmall] = useState(false);
  const [nudge, setNudge] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const only = q.get('device');
    setQuery({
      search: window.location.search,
      clean: q.get('clean') === '1',
      only: only === 'phone' || only === 'laptop' || only === 'desktop' ? only : null,
    });
    const read = () => setSmall(window.innerWidth < SMALL);
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent<DemoMessage>) => {
      if (e.origin !== window.location.origin || !e.data?.demo) return;
      if (e.data.demo === 'step') setStep(e.data.step);
      else if (e.data.demo === 'nudge') setNudge((n) => n + 1);
      else if (e.data.demo === 'done') document.body.dataset['demoDone'] = 'true';
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const go = useCallback((to: Step) => {
    setStep(to);
    frame.current?.contentWindow?.postMessage({ demo: 'goto', step: to } satisfies DemoMessage, window.location.origin);
  }, []);

  if (!query) return <p className="p-10 text-center text-ink-2">{CONTROLS.loading}</p>;

  const { clean, only } = query;
  const device = clean && only ? only : DEVICE_OF[step];
  const screen = <Screen frame={frame} src={`/demo/screen${query.search}`} />;

  if (clean) {
    return (
      <Fit size={FOOTAGE[device]} grow className="fixed inset-0 bg-canvas">
        {screen}
      </Fit>
    );
  }

  const end = step === 5;
  return (
    <div className="flex h-dvh flex-col overflow-clip bg-canvas" onClick={() => end && setNudge((n) => n + 1)}>
      <header className="flex items-center justify-between px-gutter pt-2">
        <Link href="/" prefetch={false} className="-m-1 rounded-xl p-1" aria-label={`${BRAND.name}, home`}>
          <Logo size={22} />
        </Link>
        {small ? <p data-demo-holding className="text-xs font-semibold text-ink-2">{CONTROLS.holding[device]}</p> : null}
      </header>
      <h1 data-demo-instruction className="mx-auto max-w-3xl px-gutter pt-1 pb-2 text-center text-lg leading-snug font-semibold text-balance text-ink sm:text-2xl">
        {INSTRUCTIONS[step]}
      </h1>

      <div className="flex min-h-0 flex-1 flex-col px-1 sm:px-4">
        {small ? (
          <div className="min-h-0 flex-1 overflow-clip rounded-2xl border border-line-strong/60">{screen}</div>
        ) : (
          <Fit size={SIZES[device]} className="min-h-0 flex-1" device={device}>
            {screen}
          </Fit>
        )}
      </div>

      {end ? (
        <div className="flex flex-col items-center gap-2 px-gutter pt-2">
          <div className="flex flex-wrap items-center justify-center gap-3">
            <span key={nudge} data-demo-ring className={cn('relative rounded-xl', nudge ? 'demo-nudge' : '')}>
              <span aria-hidden="true" className="demo-ring pointer-events-none absolute -inset-1.5 rounded-2xl" />
              <a href="/app/setup" className="inline-flex h-12 items-center rounded-xl bg-accent px-5 font-semibold text-accent-ink hover:bg-accent-hover">
                {CONTROLS.setUp}
              </a>
            </span>
            <a href={BRAND.repoUrl!} className="inline-flex h-12 items-center rounded-xl border border-line-strong/60 bg-surface px-5 font-medium text-ink hover:bg-surface-2">
              {CONTROLS.code}
            </a>
          </div>
          <Link href="/demo/proof" prefetch={false} className="py-1 text-sm text-ink-2 underline underline-offset-4 hover:text-ink">
            {CONTROLS.proof}
          </Link>
        </div>
      ) : null}

      <div className="flex items-center justify-center gap-6 pt-1">
        <button type="button" onClick={() => go(Math.max(1, step - 1) as Step)} className="h-9 px-3 text-sm font-medium text-ink-2 hover:text-ink">
          {CONTROLS.back}
        </button>
        <button type="button" onClick={() => go(Math.min(5, step + 1) as Step)} disabled={end} className="h-9 px-3 text-sm font-medium text-ink-2 hover:text-ink disabled:opacity-40">
          {CONTROLS.skip}
        </button>
      </div>
      <p className="px-gutter pb-[max(0.375rem,env(safe-area-inset-bottom))] text-center text-xs text-ink-2">{CONTROLS.marker}</p>
    </div>
  );
}

/** The one frame, kept while the device around it changes, so the story carries on in it. */
function Screen({ frame, src }: { frame: React.RefObject<HTMLIFrameElement | null>; src: string }) {
  return <iframe ref={frame} src={src} title={`${BRAND.name} on a pretend device`} data-demo-frame className="block h-full w-full border-0 bg-canvas" />;
}

/** Lays its child out at `size` and scales it to fit the room, never larger unless `grow`. */
function Fit({ size, grow, device, className, children }: { size: { w: number; h: number }; grow?: boolean; device?: Device; className?: string; children: React.ReactNode }) {
  const room = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = room.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Room for the drawn edge of the device around the screen.
  const edge = device ? { w: device === 'phone' ? 20 : 24, h: device === 'phone' ? 20 : 34 } : { w: 0, h: 0 };
  const fit = box ? Math.min((box.w - edge.w) / size.w, (box.h - edge.h) / size.h) : 0;
  const scale = grow ? fit : Math.min(1, fit);
  return (
    <div ref={room} className={cn('flex items-center justify-center overflow-clip', className)}>
      <div className="flex flex-col items-center">
        <div
          data-demo-device-frame={device}
          className={cn(device && 'border-[#22262c] bg-[#22262c] shadow-raised', device === 'phone' && 'rounded-[2.25rem] border-[10px]', (device === 'laptop' || device === 'desktop') && 'rounded-xl border-[12px]')}
        >
          <div className={cn('overflow-clip', device === 'phone' && 'rounded-[1.6rem]')} style={{ width: size.w * scale, height: size.h * scale }}>
            <div style={{ width: size.w, height: size.h, transform: `scale(${scale})`, transformOrigin: '0 0' }}>{children}</div>
          </div>
        </div>
        {device === 'laptop' ? <div aria-hidden="true" className="h-2.5 rounded-b-xl bg-[#3a4049]" style={{ width: size.w * scale + 24 + 0 }} /> : null}
        {device === 'desktop' ? <div aria-hidden="true" className="h-2.5 w-32 rounded-b-lg bg-[#3a4049]" /> : null}
      </div>
    </div>
  );
}
