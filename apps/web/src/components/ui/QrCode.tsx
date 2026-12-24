import { qrModules, qrPath } from '@/lib/qr';

/** A QR code, always dark on white so that a camera reads it in either theme, with its address written under it. */
export function QrCode({ address, label, className, aside }: { address: string; label: string; className?: string; aside?: string }) {
  const modules = qrModules(address);
  if (aside) {
    return (
      <figure className={`flex items-center gap-3 ${className ?? ''}`}>
        <svg viewBox={`0 0 ${modules.length} ${modules.length}`} role="img" aria-label={label} shapeRendering="crispEdges" className="w-16 shrink-0 rounded-lg bg-white">
          <path d={qrPath(modules)} fill="#000000" />
        </svg>
        <figcaption className="min-w-0 text-left">
          <span className="block text-xs font-semibold text-ink">{aside}</span>
          <span className="mt-0.5 block text-[11px] wrap-anywhere text-ink-2" data-qr-address>
            {address.slice(0, address.lastIndexOf('/'))}
            <wbr />
            {address.slice(address.lastIndexOf('/'))}
          </span>
        </figcaption>
      </figure>
    );
  }
  return (
    <figure className={className}>
      <svg viewBox={`0 0 ${modules.length} ${modules.length}`} role="img" aria-label={label} shapeRendering="crispEdges" className="w-full rounded-lg bg-white">
        <path d={qrPath(modules)} fill="#000000" />
      </svg>
      <figcaption className="mt-1.5 text-center text-xs wrap-anywhere text-ink-2" data-qr-address>
        {address.slice(0, address.lastIndexOf('/'))}
        {/* A long address breaks before its last part, not in the middle of a word. */}
        <wbr />
        {address.slice(address.lastIndexOf('/'))}
      </figcaption>
    </figure>
  );
}
