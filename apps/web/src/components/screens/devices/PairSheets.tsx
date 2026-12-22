'use client';

import { useEffect, useState } from 'react';
import { ApiError, approvePairCode, lookupPairCode, normalisePairCode, pairThisDevice } from '@/data/api';
import type { PairLookup, ThisDevice } from '@/data/types';
import { BRAND, PLATFORM_LABEL } from '@/lib/brand';
import { checkPcName, guessDeviceFromAgent, PC_NAME_MAX } from '@/lib/device-name';
import { formatDuration } from '@/lib/time';
import { useNow } from '@/lib/use-now';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { DeviceChip } from '@/components/ui/DeviceChip';
import { Input } from '@/components/ui/Field';
import { Fingerprint } from '@/components/ui/Fingerprint';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Sheet } from '@/components/ui/Sheet';

const LOOKUP_ERRORS: Record<'wrong' | 'expired' | 'used', string> = {
  wrong: 'No PC is waiting with that code. Check the code on your PC and try again.',
  expired: `That code has expired (codes last 10 minutes). On your PC, run ${BRAND.cli} pair for a new one.`,
  used: `That code was already used. On your PC, run ${BRAND.cli} pair for a new one.`,
};

/** Server refusals that are about the chosen name, so the sheet can say so beside the field. */
const NAME_ERRORS = new Set(['invalid_field', 'field_too_long', 'invalid_characters']);

/**
 * Approve a PC by the code it shows: enter, confirm which PC it is (and what to call it), done.
 * The name starts as the one the PC sent; the person may change it before approving.
 */
export function PairPcSheet({ open, onClose, onPaired }: { open: boolean; onClose: () => void; onPaired: () => void }) {
  const now = useNow();
  const [raw, setRaw] = useState('');
  const [step, setStep] = useState<'enter' | 'confirm' | 'done'>('enter');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<Extract<PairLookup, { ok: true }>['pc'] | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [pairedName, setPairedName] = useState('');

  useEffect(() => {
    if (!open) {
      setRaw('');
      setStep('enter');
      setError(null);
      setFound(null);
      setName('');
      setNameError(null);
      setBusy(false);
    }
  }, [open]);

  // Unchanged is fine here: it just means "keep the PC's own name".
  const nameCheck = checkPcName(name, found?.name ?? '');
  const nameOk = nameCheck.name.length > 0 && nameCheck.problem === null;

  const { code, complete, badChars } = normalisePairCode(raw);
  const inputError =
    error ??
    (badChars.length ? `Codes never use ${badChars.join(', ')}. They only use letters and the digits 2 to 9.` : null);

  async function lookup() {
    setBusy(true);
    setError(null);
    try {
      const r = await lookupPairCode(code);
      if (r.ok) {
        setFound(r.pc);
        setName(r.pc.name);
        setNameError(null);
        setStep('confirm');
      } else setError(LOOKUP_ERRORS[r.reason]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not check the code. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!nameOk) return;
    setBusy(true);
    try {
      // Only a changed name is sent; without one the server keeps the name the PC sent.
      const pc = await approvePairCode(code, found && nameCheck.name !== found.name ? nameCheck.name : undefined);
      setPairedName(pc.name);
      setStep('done');
      onPaired();
    } catch (e) {
      if (e instanceof ApiError && NAME_ERRORS.has(e.errorCode)) {
        // Nothing was created and the code is still good: fix the name and press the button again.
        setNameError(e.message);
        return;
      }
      setError(e instanceof ApiError ? `Not paired. ${e.message}` : 'Pairing failed. Nothing was changed. Try again.');
      setStep('enter');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title={step === 'done' ? 'PC paired' : step === 'confirm' ? 'Is this your PC?' : 'Pair a PC'}
      description={
        step === 'enter' ? (
          <>
            On the PC, run <code className="font-mono text-ink">{BRAND.cli} pair</code>. It shows a code like{' '}
            <span className="font-mono text-ink">K7QM-4TZP</span>.
          </>
        ) : undefined
      }
      footer={
        step === 'enter' ? (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" iconRight="arrowRight" disabled={!complete || !!badChars.length} loading={busy} onClick={lookup}>
              Continue
            </Button>
          </>
        ) : step === 'confirm' ? (
          <>
            <Button onClick={onClose}>No, cancel</Button>
            <Button variant="primary" icon="check" loading={busy} disabled={!nameOk} onClick={approve}>
              Yes, pair it
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        )
      }
    >
      {step === 'enter' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (complete && !badChars.length) void lookup();
          }}
        >
          <Input
            label="Code shown on your PC"
            value={code}
            onChange={(e) => {
              setError(null);
              setRaw(e.target.value);
            }}
            placeholder="XXXX-XXXX"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            inputMode="text"
            maxLength={12}
            autoFocus
            error={inputError}
            hint="Letters and numbers only; the dash is added for you."
            className="h-14 text-center font-mono text-2xl tracking-[0.2em] uppercase"
          />
        </form>
      ) : null}

      {step === 'confirm' && found ? (
        <div className="flex flex-col gap-4">
          <div className="rounded-2xl border border-line bg-surface-2 p-4">
            <DeviceChip kind="pc" name={found.name} meta={PLATFORM_LABEL[found.platform]} />
            <p className="mt-3 text-sm text-ink-2">
              Code <span className="font-mono font-semibold text-ink">{code}</span>
              {now ? ` · expires in ${formatDuration(found.expires_at - now)}` : ''}
            </p>
          </div>
          <Input
            label="Name"
            value={name}
            onChange={(e) => {
              setNameError(null);
              setName(e.target.value);
            }}
            maxLength={PC_NAME_MAX}
            autoComplete="off"
            enterKeyHint="done"
            error={nameError ?? nameCheck.problem}
            hint="What this app calls the PC. You can rename it later on the Devices page."
          />
          <Banner tone="warn" title="Only pair a PC you are using right now">
            If you didn&apos;t just run {BRAND.cli} pair on {found.name}, cancel. Someone may be trying to link their PC to your account.
          </Banner>
        </div>
      ) : null}

      {step === 'done' ? (
        <Banner tone="success" title={`${pairedName} is paired`}>
          It shows &ldquo;Paired&rdquo; in a few seconds. No key was shown or copied: the PC got its own, and the cloud keeps only a hash of
          it.
        </Banner>
      ) : null}
    </Sheet>
  );
}

function guessDevice(): { name: string; kind: 'phone' | 'tablet' } {
  if (typeof navigator === 'undefined') return { name: 'My phone', kind: 'phone' };
  return guessDeviceFromAgent(navigator.userAgent, navigator.maxTouchPoints);
}

/** Make this browser's signing key, then show the fingerprint to compare on the PC. */
export function PairThisDeviceSheet({
  open,
  onClose,
  onPaired,
}: {
  open: boolean;
  onClose: () => void;
  onPaired: (d: ThisDevice) => void;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'phone' | 'tablet'>('phone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [device, setDevice] = useState<ThisDevice | null>(null);

  useEffect(() => {
    if (open) {
      const g = guessDevice();
      setName(g.name);
      setKind(g.kind);
      setDevice(null);
      setError(null);
    }
  }, [open]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const d = await pairThisDevice(name.trim() || 'My phone', kind);
      setDevice(d);
      onPaired(d);
    } catch (e) {
      setError(
        e instanceof ApiError
          ? `This device was not paired. ${e.message}`
          : 'Could not create the key. This device was not paired. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title={device ? 'Now confirm it on your PC' : 'Pair this device'}
      description={device ? undefined : 'This browser makes its own signing key. The key never leaves this device.'}
      footer={
        device ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" icon="key" loading={busy} loadingLabel="Creating key" disabled={!name.trim()} onClick={create}>
              Create signing key
            </Button>
          </>
        )
      }
    >
      {!device ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void create();
          }}
        >
          <Input label="Name for this device" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} hint="Shown on your PC when it asks you to confirm." />
          <SegmentedControl<'phone' | 'tablet'>
            label="Kind of device"
            hideLabel={false}
            value={kind}
            onChange={setKind}
            options={[
              { value: 'phone', label: 'Phone', icon: 'phone' },
              { value: 'tablet', label: 'Tablet or computer', icon: 'tablet' },
            ]}
            fullWidth
          />
          {error ? (
            <Banner tone="error" title="Something went wrong" live>
              {error}
            </Banner>
          ) : null}
        </form>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-ink">Your PC will ask &ldquo;Is this device yours?&rdquo; and show a code. Check it matches this one exactly:</p>
          <div className="rounded-2xl border border-line bg-surface-2 p-4">
            <Fingerprint value={device.fingerprint} size="lg" label={`${device.name} fingerprint`} />
          </div>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-2">
            <li>A box titled &ldquo;{BRAND.name}: is this device yours?&rdquo; opens on the PC, usually within 10 seconds. If the codes match, press Yes there.</li>
            <li>If they don&apos;t match, press No. Nothing is trusted until you say so on the PC.</li>
            <li>
              No box after a minute? Check that {BRAND.name} is running on the PC, or run{' '}
              <span className="font-mono wrap-anywhere text-ink">{BRAND.cli} trust {device.fingerprint}</span> there.
            </li>
          </ol>
          <Banner tone="warn" title="Untrusted until you confirm it on your PC">
            Until then, your PC refuses replies from this device.
          </Banner>
        </div>
      )}
    </Sheet>
  );
}
