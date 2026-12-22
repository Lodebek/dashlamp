/**
 * A PC's name as the person types it, checked by the same rule the server applies (packages/server
 * src/http/validate.ts, reqString): spaces at either end are dropped, and what is left must be 1 to
 * CAPS.deviceName characters on one line, with no control or text-direction characters. Checking
 * here first lets a dialog say what is wrong before anything is sent; the server checks again.
 */
import { CAPS } from '@/lib/core';

/** The longest name the server accepts, in UTF-16 code units (what an input's maxLength counts). */
export const PC_NAME_MAX = CAPS.deviceName;

/** The server's list: C0 and C1 controls (line breaks and tabs included), DEL, and bidi formatting marks. */
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

export interface PcNameCheck {
  /** What would be saved: the text without spaces at either end. */
  name: string;
  /** Why it cannot be saved, in words for the person. Null when it can, and also when it is just empty. */
  problem: string | null;
  /** True when saving makes sense: not empty, no problem, and different from the current name. */
  ready: boolean;
}

export function checkPcName(raw: string, current: string): PcNameCheck {
  const name = raw.trim();
  let problem: string | null = null;
  if (name.length > PC_NAME_MAX) problem = `A name can be at most ${PC_NAME_MAX} characters.`;
  else if (CONTROL_OR_BIDI.test(name)) problem = 'This name has a hidden character, such as a line break or a text-direction mark. Type it in again.';
  return { name, problem, ready: name.length > 0 && problem === null && name !== current };
}

/** What a browser calls itself, as far as naming it goes. Only the parts of the user agent that matter. */
export interface GuessedDevice {
  name: string;
  /** The server stores only phone or tablet. A desktop browser is kept as "tablet"; its icon comes from the name. */
  kind: 'phone' | 'tablet';
}

/**
 * Name a device for what it is, from its user agent, with no version numbers: "Chrome on Windows",
 * "Safari on Mac", "iPhone", "Android phone". Anything not recognised is just "Browser".
 */
export function guessDeviceFromAgent(ua: string, maxTouchPoints = 0): GuessedDevice {
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return { name: 'iPad', kind: 'tablet' };
  if (/iPhone/.test(ua)) return { name: 'iPhone', kind: 'phone' };
  const pixel = ua.match(/Pixel \d+[a-zA-Z ]*/);
  if (pixel) return { name: pixel[0].trim(), kind: 'phone' };
  if (/Android/.test(ua)) {
    const mobile = /Mobile/.test(ua);
    return { name: mobile ? 'Android phone' : 'Android tablet', kind: mobile ? 'phone' : 'tablet' };
  }
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\/|Chromium\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  const system = /Windows/.test(ua) ? 'Windows' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux|X11/.test(ua) ? 'Linux' : null;
  if (browser && system) return { name: `${browser} on ${system}`, kind: 'tablet' };
  return { name: 'Browser', kind: 'tablet' };
}

/** Names this app gave a desktop browser: the current ones, and "This browser", which older pairings were stored under. */
const BROWSER_NAME = /^(Chrome|Edge|Firefox|Safari|Opera|Browser|Another browser|This browser)\b/;

/**
 * What to show for a stored phone or browser. Older pairings of a desktop browser were all stored as
 * "This browser"; when that is not the device in use, "This browser" would be wrong, so it reads "Another browser".
 */
export function shownDeviceName(name: string, isThisDevice: boolean): string {
  return name === 'This browser' && !isThisDevice ? 'Another browser' : name;
}

/** The icon for a stored phone or browser: a desktop browser gets the PC icon, whatever kind the server holds. */
export function deviceIconFor(kind: 'phone' | 'tablet' | null, name: string): 'pc' | 'phone' | 'tablet' {
  if (BROWSER_NAME.test(name)) return 'pc';
  return kind ?? 'phone';
}
