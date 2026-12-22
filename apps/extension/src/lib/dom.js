/**
 * Building the popup and settings page. Text always goes in as text, never as HTML.
 */

/**
 * @param {string} tag
 * @param {Record<string, unknown>} [props]  "class", "on<event>", or attributes
 * @param {...(Node | string | null | undefined | false | Array<Node | string | null | undefined | false>)} children
 * @returns {HTMLElement}
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), /** @type {EventListener} */ (v));
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

/** The web app's icons (apps/web src/components/ui/icons.tsx), on a 24 px grid. */
const PATHS = {
  checkCircle: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z M8.2 12.3l2.6 2.6 5-5.4',
  alert: 'M10.3 4.2a2 2 0 0 1 3.4 0l7.6 13.3a2 2 0 0 1-1.7 3H4.4a2 2 0 0 1-1.7-3z M12 9.5v4.5 M12 17.2v.05',
  signalOff: 'M3 3l18 18 M12 19v.05 M8.8 15.6a4.6 4.6 0 0 1 4.6-1 M5.6 12.4a9 9 0 0 1 3-1.9 M15.8 11.2a9 9 0 0 1 2.6 1.6 M2.5 9.1a13.6 13.6 0 0 1 3.1-2 M11 5.6A13.6 13.6 0 0 1 21.5 9',
  lock: 'M6.5 11h11a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-7A1.5 1.5 0 0 1 6.5 11z M8 11V7.5a4 4 0 0 1 8 0V11',
  link: 'M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1-1',
  clock: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z M12 7.5V12l3 2',
  chevronRight: 'M9.5 6l6 6-6 6',
  refresh: 'M20 11.5A8 8 0 1 0 17.7 17 M20 5v6.5h-6.5',
  reply: 'M5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 4v-4A1.5 1.5 0 0 1 4 14.5v-9A1.5 1.5 0 0 1 5.5 4z M8 8.5h8 M8 11.5h5',
  shield: 'M12 3l7.5 3v5.6c0 4.3-3.1 8-7.5 9.4-4.4-1.4-7.5-5.1-7.5-9.4V6z',
  help: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .9-1 1.5v.4 M12 16.9v.05',
  pc: 'M4.5 4h15A1.5 1.5 0 0 1 21 5.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 14.5v-9A1.5 1.5 0 0 1 4.5 4z M8 20h8 M12 16v4',
};

/** @typedef {keyof typeof PATHS} IconName */

const SVG = 'http://www.w3.org/2000/svg';

/** A decorative icon (hidden from screen readers; its button or text names it). */
export function icon(/** @type {IconName} */ name, size = 18) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

/** The app mark: a desk screen with the amber "needs you" light (apps/web src/app/icon.svg). */
export function mark(size = 22) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'mark');
  const parts = [
    ['rect', { width: '32', height: '32', rx: '9', class: 'mark-bg' }],
    ['rect', { x: '7.5', y: '9.5', width: '15', height: '10.5', rx: '2.2', fill: 'none', class: 'mark-fg', 'stroke-width': '2' }],
    ['path', { d: 'M12 24h6.5M15.25 20v4', class: 'mark-fg', 'stroke-width': '2', 'stroke-linecap': 'round' }],
    ['circle', { cx: '22.5', cy: '9.5', r: '4.6', class: 'mark-lamp', 'stroke-width': '2.2' }],
  ];
  for (const [tag, attrs] of /** @type {Array<[string, Record<string, string>]>} */ (parts)) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}
