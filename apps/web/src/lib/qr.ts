/**
 * QR codes, drawn here in the browser by a small bundled library. No outside service is asked, and
 * the only thing ever encoded is an address of this site.
 */
import qrcode from 'qrcode-generator';

/** The blank margin a scanner needs around the code, in modules. */
export const QR_MARGIN = 4;

/** True where a module is dark, margin included. */
export function qrModules(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const size = n + QR_MARGIN * 2;
  return Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const r = y - QR_MARGIN;
      const c = x - QR_MARGIN;
      return r >= 0 && r < n && c >= 0 && c < n && qr.isDark(r, c);
    }),
  );
}

/** The dark modules as one SVG path, a square per module. */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  return modules.map((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('');
}

/** The sign-in page of this site: where the "Add a phone" code points. */
export const signInAddress = (origin: string): string => `${origin}/sign-in`;
/** The public demonstration: where the front page's code points. */
export const demoAddress = (origin: string): string => `${origin}/demo`;
