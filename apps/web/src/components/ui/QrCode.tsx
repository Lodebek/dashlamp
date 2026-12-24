import { qrModules, qrPath } from '@/lib/qr';

/** A QR code, always dark on white so that a camera reads it in either theme, with its address written under it. */
export function QrCode({ address, label, className }: { address: string; label: string; className?: string }) {
  const modules = qrModules(address);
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
