'use client';

/**
 * The public demonstration's app screen: the signed-in app's own shell and screens (Queue, New
 * session, session page, made-file cards, viewer, composer), fed by the pretend account in
 * account.ts, with one ringed thing to tap at each moment. It runs inside the frame on /demo
 * (DemoShell), which tells it which step to be at and is told which step it reached.
 *
 * It calls no account API, keeps nothing on the visitor's device and never asks for a passkey.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppDataContext, type AppData } from '@/components/app/AppData';
import { AppShell } from '@/components/app/AppShell';
import { LogoMark } from '@/components/app/Logo';
import { QueueScreen } from '@/components/screens/queue/QueueScreen';
import { SessionScreen, type SessionPretend } from '@/components/screens/session/SessionScreen';
import type { Delivery } from '@/components/screens/session/SentMessage';
import type { ConversationHook } from '@/components/screens/session/use-conversation';
import { NewSessionScreen, type StartPretend } from '@/components/screens/start/NewSessionScreen';
import { Icon } from '@/components/ui/icons';
import { LinkPrefetch } from '@/components/ui/link-prefetch';
import { ToastProvider } from '@/components/ui/Toast';
import type { ReplyStatusView, StartView } from '@/data/types';
import type { MadeFile, ReplyAction } from '@/lib/core';
import { attentionOf, groupQueue } from '@/lib/queue-groups';
import { useMounted } from '@/lib/use-now';
import { agent, DECK_FILES, detailView, IDS, queueView, story, thisDevice, updatedDeck, worldAt, type Deck, type World } from './account';
import { TapGuide, type Find, type TapTarget } from './Pointer';
import { CONTROLS, DEVICE_OF, FILES, NOTIFICATION, SESSION, SHARE, TYPED, type Device, type Step } from './strings';

const nowS = () => Math.floor(Date.now() / 1000);

/** What passes between this screen and the page that frames it. */
export type DemoMessage =
  | { demo: 'step'; step: Step }
  | { demo: 'goto'; step: Step }
  | { demo: 'ready' }
  /** Something other than the ringed thing was tapped while the ring is outside the frame. */
  | { demo: 'nudge' }
  | { demo: 'done' };

function tell(message: DemoMessage): void {
  if (window.parent !== window) window.parent.postMessage(message, window.location.origin);
}

interface Options {
  play: boolean;
  clean: boolean;
  /** For footage: only the steps this device is used in. */
  only: Device | null;
}

function readOptions(): Options {
  const q = new URLSearchParams(window.location.search);
  const only = q.get('device');
  return { play: q.get('play') === '1', clean: q.get('clean') === '1', only: only === 'phone' || only === 'laptop' || only === 'desktop' ? only : null };
}

type Decks = Record<Deck, Uint8Array<ArrayBuffer>>;

async function loadDecks(): Promise<Decks> {
  const get = async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const [first, company] = await Promise.all([get(DECK_FILES.first), get(DECK_FILES.company)]);
  return { first, updated: updatedDeck(first), company };
}

export function DemoApp() {
  const mounted = useMounted();
  const [decks, setDecks] = useState<Decks | null>(null);
  /** Back and Skip start the story again from a step, on a fresh screen. */
  const [run, setRun] = useState<{ from: Step; n: number }>({ from: 1, n: 0 });

  useEffect(() => void loadDecks().then(setDecks), []);
  useEffect(() => {
    const onMessage = (e: MessageEvent<DemoMessage>) => {
      if (e.origin === window.location.origin && e.data?.demo === 'goto') setRun((r) => ({ from: e.data.demo === 'goto' ? e.data.step : r.from, n: r.n + 1 }));
    };
    window.addEventListener('message', onMessage);
    tell({ demo: 'ready' });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  if (!mounted || !decks) return <p className="p-6 text-center text-ink-2">{CONTROLS.loading}</p>;
  return (
    <LinkPrefetch.Provider value={false}>
      <ToastProvider>
        <Run key={run.n} from={run.from} decks={decks} options={readOptions()} />
      </ToastProvider>
    </LinkPrefetch.Provider>
  );
}

type View = 'queue' | 'new' | 'session';

/** A promise the screens settle: "the files arrived", "the session started". */
function signal() {
  let settle!: () => void;
  const promise = new Promise<void>((r) => (settle = r));
  return { promise, settle };
}

function Run({ from, decks, options }: { from: Step; decks: Decks; options: Options }) {
  const { play, clean, only } = options;
  const [opened] = useState(nowS);
  const steps = useMemo(() => ([1, 2, 3, 4, 5] as Step[]).filter((s) => !only || DEVICE_OF[s] === only), [only]);
  const firstStep = steps.find((s) => s >= from) ?? steps[0]!;
  const [step, setStep] = useState<Step>(firstStep);
  const [world, setWorld] = useState<World>(() => worldAt(firstStep, opened));
  const [now, setNow] = useState(opened);
  const [view, setView] = useState<View>(firstStep === 1 ? 'queue' : 'session');
  const [started, setStarted] = useState<{ text: string; pcName: string } | null>(null);
  const [words, setWords] = useState('');
  const [draft, setDraft] = useState('');
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [banner, setBanner] = useState(firstStep === 2);
  const [sheet, setSheet] = useState<{ name: string; sent: boolean } | null>(null);
  const [target, setTarget] = useState<TapTarget | null>(null);
  const waits = useRef({ started: signal(), added: signal() });

  const change = useCallback((next: (w: World) => World) => {
    setWorld(next);
    setNow(nowS());
  }, []);

  useEffect(() => tell({ demo: 'step', step }), [step]);

  // The story, one step after another. A new run (Back, Skip) mounts this afresh.
  useEffect(() => {
    let alive = true;
    const pause = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(() => alive && resolve(), ms));
    /** A pause only the self-playing footage needs: a visitor takes their own time. */
    const beat = (ms: number) => (play ? pause(ms * 0.65) : Promise.resolve());
    const tap = async (find: Find) => {
      await new Promise<void>((done) => setTarget({ find, done: () => alive && done() }));
      setTarget(null);
    };
    const type = async (text: string, set: (v: string) => void) => {
      if (!play) return set(text);
      for (let i = 1; i <= text.length; i++) {
        set(text.slice(0, i));
        await pause(34);
      }
    };
    const say = (turns: World['turns'], more: Partial<World> = {}) => change((w) => ({ ...w, ...more, turns: [...w.turns, ...turns.map((t) => ({ ...t, at: nowS() }))] }));
    const s = story(opened);

    const script: Record<Step, () => Promise<void>> = {
      1: async () => {
        await beat(2200);
        await tap(() => one('a[href="/app/new"]'));
        setView('new');
        await beat(600);
        await type(TYPED.ask, setWords);
        await beat(400);
        await tap(() => one('main form button[type="submit"]'));
        await waits.current.started.promise;
        await pause(900);
        say([s.ask], { phase: 'working', task: SESSION.building });
        await pause(900);
        say([s.onIt]);
        await pause(3200);
        setWorld((w) => ({ ...w, deckTurn: w.turns.length }));
        say([agent(s.done.text, 0, s.done.did)], { phase: 'finished', deck: 'first', task: '' });
        setBanner(true);
      },
      2: async () => {
        await beat(1600);
        await tap(() => one('[data-demo-notification]'));
        setBanner(false);
        await beat(1200);
        await tap(card);
        await beat(2200);
        await tap(() => (drawn(1) ? one('[data-file-viewer] button') : null));
        await pause(500);
      },
      3: async () => {
        setView('session');
        await beat(2000);
        await tap(() => one('button[aria-label="Add files"]'));
        await pause(500);
        await type(TYPED.note, setDraft);
        await beat(500);
        await tap(() => labelled('[data-add-files] button', 'Sign and send'));
        await waits.current.added.promise;
        setDraft('');
        say([s.note], { phase: 'working', task: SESSION.updating });
        await pause(2600);
        say([s.changed], { phase: 'replace', task: '' });
        await beat(2400);
        await tap(() => labelled('section[aria-labelledby="answer-h"] button', 'Allow'));
        const reply = sending('permission_allow');
        setDelivery({ phase: 'status', status: reply });
        await pause(900);
        setDelivery({ phase: 'status', status: { ...reply, state: 'delivered', updated_at: nowS() } });
        change((w) => ({ ...w, phase: 'working', task: SESSION.updating }));
        await pause(2000);
        setDelivery(null);
        setWorld((w) => ({ ...w, deckTurn: w.turns.length }));
        say([s.replaced], { phase: 'listening', deck: 'updated', task: '' });
        await pause(2600);
      },
      4: async () => {
        setView('session');
        await beat(1600);
        await tap(card);
        await beat(1800);
        await tap(() => (drawn(1) ? labelled('[data-file-viewer] button', 'Next') : null));
        await beat(1500);
        await tap(() => (drawn(2) ? labelled('[data-file-viewer] button', 'Next') : null));
        await beat(1500);
        await tap(() => (drawn(3) ? one('[data-file-viewer] button') : null));
        await type(TYPED.colors, setDraft);
        await beat(500);
        await tap(() => one('[data-composer] button[type="submit"]'));
        // What was sent leaves the box, so it is not put back on the next screen.
        setDraft('');
        const reply = sending('reply', TYPED.colors);
        setDelivery({ phase: 'status', status: reply });
        await pause(800);
        setDelivery({ phase: 'status', status: { ...reply, state: 'delivered', updated_at: nowS() } });
        say([s.colors], { phase: 'working', task: SESSION.recoloring });
        await pause(2800);
        setDelivery(null);
        setWorld((w) => ({ ...w, deckTurn: w.turns.length }));
        say([s.recolored], { phase: 'listening', deck: 'company', task: '' });
        await beat(1200);
        await tap(card);
        await beat(2200);
        await tap(() => (drawn(1) ? one('[data-share]') : null));
        await beat(900);
        await tap(() => one('[data-share-mail]'));
        setSheet((v) => (v ? { ...v, sent: true } : v));
        await pause(1800);
      },
      5: async () => {
        setView('session');
        await beat(4000);
      },
    };

    /** True while the screen still shows what the step before left, so nothing needs to be put back. */
    let previous: Step | null = null;
    void (async () => {
      for (const at of steps.filter((x) => x >= firstStep)) {
        if (at !== firstStep && previous !== at - 1) {
          setWorld(worldAt(at, opened));
          setNow(nowS());
          setBanner(false);
        }
        setStep(at);
        setSheet(null);
        setDelivery(null);
        await script[at]();
        previous = at;
      }
      setTarget(null);
      document.body.dataset['demoDone'] = 'true';
      tell({ demo: 'done' });
    })();
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const device = DEVICE_OF[step];

  const startView = useMemo<StartView>(
    () => ({
      paired: true,
      computers: [
        { device_id: IDS.desktop, name: SESSION.computer, folders: [{ id: IDS.folder, label: SESSION.folder }, { id: IDS.otherFolder, label: SESSION.otherFolder }] },
        { device_id: IDS.laptop, name: SESSION.otherComputer, folders: [{ id: IDS.otherFolder, label: SESSION.otherFolder }] },
      ],
    }),
    [],
  );
  const start: StartPretend = {
    words,
    send: async () => ({ request_id: IDS.request, pc_device_id: IDS.desktop, status: 'queued', reason: null, session_id: null }),
    get: async () => ({ request_id: IDS.request, pc_device_id: IDS.desktop, status: 'started', reason: null, session_id: IDS.session }),
    withdraw: async () => ({ request_id: IDS.request, pc_device_id: IDS.desktop, status: 'withdrawn', reason: null, session_id: null }),
    started: (_id, sent) => {
      setStarted(sent);
      change((w) => ({ ...w, phase: 'working', task: SESSION.building }));
      setView('session');
      waits.current.started.settle();
    },
  };

  const deckFile: MadeFile | null = world.deck
    ? { id: `0d3a1c5e-7b42-4f1a-9c0e-${world.deck}`, name: SESSION.deckName, size: decks[world.deck].length, type: 'pdf', pages: 6, at: world.turns[world.deckTurn]?.at ?? now }
    : null;

  const pretend: SessionPretend = {
    draft,
    files: {
      pick: () => FILES.map((f) => ({ name: f.name, size: f.size, read: async () => new Uint8Array(0) })),
      send: async (files, _note, report) => {
        const whole = files.map((f) => f.size);
        report({ kind: 'sending', sent: whole.map((n) => Math.round(n / 3)) });
        await new Promise((r) => setTimeout(r, 600));
        report({ kind: 'sending', sent: whole });
        await new Promise((r) => setTimeout(r, 600));
        report({ kind: 'waiting', sent: whole, taken: true });
        await new Promise((r) => setTimeout(r, 700));
        report({ kind: 'added', held: false });
        waits.current.added.settle();
      },
    },
    load: async () => ({ type: 'pdf', bytes: decks[world.deck ?? 'first'].slice() }),
    share: (file) => setSheet({ name: file.name, sent: false }),
  };

  const turns = world.turns;
  const conversation: ConversationHook = {
    state: turns.length ? 'ready' : world.phase === 'working' ? 'loading' : 'off',
    merged: { turns: turns.map((turn, index) => ({ index, turn })), lowest: turns.length ? 0 : null, total: turns.length, hasEarlier: false },
    askedAt: null,
    loadingEarlier: false,
    earlierFailed: false,
    showEarlier: () => {},
    retry: () => {},
    made: deckFile ? { session_id: IDS.session, files: [deckFile], more: 0 } : null,
  };

  const queue = queueView(world, now);
  const attention = attentionOf(groupQueue(queue.items));
  const appData: AppData = {
    queue,
    error: null,
    loading: false,
    updatedAt: now,
    staleSince: null,
    refresh: async () => {},
    needsYouCount: attention.needs,
    attention,
    marks: {},
    mark: async () => true,
    markAll: async () => true,
  };
  const pathname = view === 'queue' ? '/app' : view === 'new' ? '/app/new' : `/app/session/${IDS.session}`;

  return (
    <div data-demo-screen data-demo-step={step} data-demo-device={device}>
      <AppDataContext.Provider value={appData}>
        {/* A new device is a new screen: its own scroll, its own open viewer, its own box. */}
        <AppShell key={device} pretend={{ pathname }}>
          {view === 'queue' ? (
            <QueueScreen queue={queue} loading={false} error={null} updatedAt={now} onRefresh={() => {}} newSessionHref="/app/new" />
          ) : view === 'new' ? (
            <NewSessionScreen view={startView} loading={false} error={null} onReload={() => {}} pretend={start} />
          ) : (
            <SessionScreen
              detail={detailView(world, now)}
              conversation={conversation}
              pretend={pretend}
              started={started}
              loading={false}
              error={null}
              thisDevice={thisDevice(step)}
              canSign
              delivery={delivery}
              onSend={() => {}}
              onDismissDelivery={() => setDelivery(null)}
              onReload={() => {}}
            />
          )}
        </AppShell>
      </AppDataContext.Provider>

      {banner ? <Notification /> : null}
      {sheet ? <ShareSheet name={sheet.name} sent={sheet.sent} /> : null}
      <TapGuide target={target} ring={!clean} play={play} finger={device === 'phone'} />
      {target ? null : <span data-demo-busy hidden />}
    </div>
  );
}

function sending(action: ReplyAction, text?: string): ReplyStatusView {
  const at = nowS();
  return {
    reply_id: IDS.request,
    session_id: IDS.session,
    wait_event_id: 'answered',
    action,
    ...(text ? { text } : {}),
    state: 'queued',
    sent_at: at,
    updated_at: at,
  };
}

const one = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);

const labelled = (selector: string, words: string): HTMLElement | null =>
  Array.from(document.querySelectorAll<HTMLElement>(selector)).find((el) => el.textContent?.trim() === words) ?? null;

/** True once the full-screen viewer has drawn that page. */
const drawn = (page: number): boolean => !!document.querySelector(`[data-file-viewer] canvas[data-drawn="${page}"]`);

/** The deck's card, once its first page is drawn. */
const card = (): HTMLElement | null => {
  const cards = document.querySelectorAll<HTMLElement>('[data-made-card]');
  const last = cards[cards.length - 1];
  return last?.querySelector('canvas[data-drawn]') ? last.querySelector('button') : null;
};

/** The phone's notification, as it drops in at the top of the screen. */
function Notification() {
  return (
    <button
      type="button"
      data-demo-notification
      className="fixed inset-x-2 top-2 z-[90] mx-auto flex max-w-md animate-toast-in items-start gap-3 rounded-3xl border border-line bg-surface px-4 py-3 text-left shadow-raised"
    >
      <LogoMark size={36} />
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-ink-2">
          {NOTIFICATION.app} · {NOTIFICATION.when}
        </span>
        <span className="block font-semibold text-ink">{NOTIFICATION.title}</span>
        <span className="block text-sm text-ink-2">{NOTIFICATION.body}</span>
      </span>
    </button>
  );
}

/** Stands for the device's share sheet. The real one is never opened here. */
function ShareSheet({ name, sent }: { name: string; sent: boolean }) {
  return (
    <div data-demo-share className="fixed inset-x-0 bottom-0 z-[150] mx-auto max-w-md rounded-t-3xl border border-line bg-surface p-5 pb-8 text-ink shadow-sheet">
      <p className="mb-3 truncate text-sm text-ink-2">
        {SHARE.title} {name}
      </p>
      {sent ? (
        <p role="status" className="flex items-center gap-2 font-semibold">
          <Icon name="checkCircle" size={22} className="shrink-0 text-green-strong" />
          {SHARE.sent}
        </p>
      ) : (
        <button type="button" data-share-mail className="flex w-full items-center gap-3 rounded-2xl border border-line-strong/60 px-4 py-3 text-left hover:bg-surface-2">
          <span className="flex size-11 items-center justify-center rounded-xl bg-accent text-accent-ink">
            <Icon name="send" size={22} />
          </span>
          <span>
            <span className="block font-semibold">{SHARE.mail}</span>
            <span className="block text-sm text-ink-2">{SHARE.to}</span>
          </span>
        </button>
      )}
    </div>
  );
}
