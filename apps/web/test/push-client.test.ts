/**
 * Which browsers are offered notifications, and which are told what to do first. iPhones get
 * notifications only in an app added to the Home Screen, and only from Safari.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isIos, pushEnvironment } from '../src/lib/push-client';

const UA = {
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1',
  iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/141.0 Mobile/15E148 Safari/605.1.15',
  ipadDesktopMode: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  androidChrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
};

function browser(opts: { ua: string; touch?: number; standalone?: boolean; displayStandalone?: boolean; push?: boolean; secure?: boolean }) {
  const nav: Record<string, unknown> = { userAgent: opts.ua, maxTouchPoints: opts.touch ?? 0 };
  if (opts.standalone !== undefined) nav['standalone'] = opts.standalone;
  if (opts.push !== false) nav['serviceWorker'] = {};
  const win: Record<string, unknown> = {
    isSecureContext: opts.secure ?? true,
    matchMedia: (q: string) => ({ matches: q === '(display-mode: standalone)' && !!opts.displayStandalone }),
  };
  if (opts.push !== false) {
    win['PushManager'] = function PushManager() {};
    win['Notification'] = function Notification() {};
  }
  vi.stubGlobal('navigator', nav);
  vi.stubGlobal('window', win);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('who is offered notifications', () => {
  it('Chrome on Android and desktop browsers: offered', () => {
    browser({ ua: UA.androidChrome, touch: 5 });
    expect(pushEnvironment()).toBe('supported');
    browser({ ua: UA.macSafari });
    expect(isIos()).toBe(false);
    expect(pushEnvironment()).toBe('supported');
  });

  it('iPhone Safari in a tab: add to the Home Screen first', () => {
    browser({ ua: UA.iphoneSafari, touch: 5, standalone: false });
    expect(pushEnvironment()).toBe('ios_install');
  });

  it('iPhone app opened from the Home Screen: offered (either way of telling)', () => {
    browser({ ua: UA.iphoneSafari, touch: 5, standalone: true });
    expect(pushEnvironment()).toBe('supported');
    browser({ ua: UA.iphoneSafari, touch: 5, standalone: false, displayStandalone: true });
    expect(pushEnvironment()).toBe('supported');
  });

  it('an iPad that asks for desktop pages still counts as an iPad', () => {
    browser({ ua: UA.ipadDesktopMode, touch: 5, standalone: false });
    expect(isIos()).toBe(true);
    expect(pushEnvironment()).toBe('ios_install');
  });

  it('Chrome or Firefox on an iPhone: open the page in Safari first', () => {
    browser({ ua: UA.iphoneChrome, touch: 5, standalone: false });
    expect(pushEnvironment()).toBe('ios_other_browser');
    browser({ ua: UA.iphoneFirefox, touch: 5, standalone: false });
    expect(pushEnvironment()).toBe('ios_other_browser');
  });

  it('no Push API, or a page that is not secure: not supported here', () => {
    browser({ ua: UA.androidChrome, push: false });
    expect(pushEnvironment()).toBe('unsupported');
    browser({ ua: UA.androidChrome, secure: false });
    expect(pushEnvironment()).toBe('unsupported');
  });
});
