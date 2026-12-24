/** The computer and folder last chosen on this device, so that starting again is two taps. */
const KEY = 'dashlamp.start.last';

export interface Choice {
  pc: string;
  folder: string;
}

export interface Choosable {
  device_id: string;
  folders: { id: string }[] | null;
}

/** The choice to show: the remembered one where it still exists, else the first there is. '' for none. */
export function pickChoice(computers: readonly Choosable[], want: Partial<Choice>): Choice {
  const pc = computers.find((c) => c.device_id === want.pc) ?? computers.find((c) => (c.folders?.length ?? 0) > 0) ?? computers[0];
  const folder = pc?.folders?.find((f) => f.id === want.folder) ?? pc?.folders?.[0];
  return { pc: pc?.device_id ?? '', folder: folder?.id ?? '' };
}

export function readChoice(): Partial<Choice> {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
    if (typeof v !== 'object' || v === null) return {};
    const o = v as Record<string, unknown>;
    return { ...(typeof o.pc === 'string' ? { pc: o.pc } : {}), ...(typeof o.folder === 'string' ? { folder: o.folder } : {}) };
  } catch {
    return {};
  }
}

export function saveChoice(choice: Choice): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(choice));
  } catch {
    // No storage: the first folder is offered next time.
  }
}
