'use client';

import { useEffect, useRef, useState } from 'react';
import type { DevicesView, PcView, PhoneView, SignerKind, ThisDevice } from '@/data/types';
import { BRAND, PLATFORM_LABEL, setupCommandFor } from '@/lib/brand';
import { checkPcName, deviceIconFor, PC_NAME_MAX, shownDeviceName } from '@/lib/device-name';
import { useOrigin } from '@/lib/use-origin';
import { useWide } from '@/lib/use-wide';
import { signInAddress } from '@/lib/qr';
import { QrCode } from '@/components/ui/QrCode';
import { formatAgo, formatDate } from '@/lib/time';
import { useNow } from '@/lib/use-now';
import { PageBody, PageHeader } from '@/components/app/Page';
import { Badge } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card, SectionHeading } from '@/components/ui/Card';
import { DeviceChip } from '@/components/ui/DeviceChip';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Field';
import { Fingerprint } from '@/components/ui/Fingerprint';
import { Icon } from '@/components/ui/icons';
import { Sheet } from '@/components/ui/Sheet';
import { SkeletonCards } from '@/components/ui/Skeleton';
import { PairPcSheet, PairThisDeviceSheet } from './PairSheets';
import { PcCodePanel } from './PcCodePanel';

export interface DevicesScreenProps {
  data: DevicesView | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onRevoke: (deviceId: string) => Promise<void>;
  /** PCs only. Throws with a message for the person when the server refuses. */
  onRename: (deviceId: string, name: string) => Promise<void>;
  onDevicePaired: (d: ThisDevice) => void;
}

/** On a computer's screen: get a phone onto this account with its camera. The code holds only this site's sign-in address. */
function AddDeviceCard({ origin }: { origin: string }) {
  return (
    <section aria-labelledby="add-h" className="mt-8">
      <SectionHeading id="add-h">Add a phone or tablet</SectionHeading>
      <Card>
        <div className="flex items-start gap-6">
          <QrCode address={signInAddress(origin)} label="QR code that opens the sign-in page on a phone" className="w-44 shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold text-ink">Point your phone&apos;s camera here</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-ink-2">
              <li>Sign in on the phone.</li>
              <li>Tap Install, then press &ldquo;Pair this device&rdquo; on the Devices page.</li>
              <li>On your computer, press Yes when it asks &ldquo;Is this device yours?&rdquo;</li>
            </ol>
          </div>
        </div>
      </Card>
    </section>
  );
}

type RevokeTarget = { id: string; name: string; kind: 'pc' | 'phone' | 'tablet'; self?: boolean };
type RenameTarget = { id: string; name: string };

/** The server records only phone or tablet. The icon also looks at the name, so a desktop browser gets the PC icon. */
const signerIcon = (kind: SignerKind, name: string) => deviceIconFor(kind, name);

export function DevicesScreen({ data, loading, error, onReload, onRevoke, onRename, onDevicePaired }: DevicesScreenProps) {
  const origin = useOrigin();
  const wide = useWide();
  const [pairPc, setPairPc] = useState(false);
  const [pairMe, setPairMe] = useState(false);
  const [rename, setRename] = useState<RenameTarget | null>(null);
  const [revoke, setRevoke] = useState<RevokeTarget | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const pcs = data?.pcs ?? [];
  const me = data?.this_device ?? null;
  // The device in use has its own card at the top; the list is for the others.
  const phones = (data?.phones ?? []).filter((p) => p.device_id !== me?.device_id);
  const pcName = (id: string) => pcs.find((p) => p.device_id === id)?.name ?? 'a PC';

  return (
    <>
      <PageHeader title="Devices" subtitle="Your PCs, and the phones that answer for them" />
      <PageBody>
        {error && !data ? (
          <Banner tone="error" title="Couldn't load your devices" live action={<Button size="sm" icon="refresh" onClick={onReload}>Try again</Button>}>
            {error}
          </Banner>
        ) : null}
        {loading && !data ? <SkeletonCards count={2} label="Loading your devices" /> : null}

        {data ? (
          <>
            <section aria-labelledby="me-h">
              <SectionHeading id="me-h">This device</SectionHeading>
              <ThisDeviceCard
                me={me}
                canSign={data.can_sign}
                onPair={() => setPairMe(true)}
                onRevoke={() => me && setRevoke({ id: me.device_id, name: me.name, kind: signerIcon(me.kind, me.name), self: true })}
              />
            </section>

            {wide && origin ? <AddDeviceCard origin={origin} /> : null}

            <section aria-labelledby="pcs-h" className="mt-8">
              <SectionHeading
                id="pcs-h"
                count={pcs.filter((p) => !p.revoked).length}
                action={
                  <Button size="sm" icon="plus" onClick={() => setPairPc(true)}>
                    Pair a PC
                  </Button>
                }
              >
                PCs
              </SectionHeading>
              {pcs.length ? (
                <Card padded={false}>
                  <ul>
                    {pcs.map((pc) => (
                      <PcItem
                        key={pc.device_id}
                        pc={pc}
                        paired={!!me && !me.revoked && data.can_sign}
                        onRename={() => setRename({ id: pc.device_id, name: pc.name })}
                        onRevoke={() => setRevoke({ id: pc.device_id, name: pc.name, kind: 'pc' })}
                      />
                    ))}
                  </ul>
                </Card>
              ) : (
                <EmptyState
                  compact
                  icon="pc"
                  title="No PC yet"
                  action={<Button variant="primary" icon="plus" onClick={() => setPairPc(true)}>Pair a PC</Button>}
                >
                  Install the program on your PC with <code className="font-mono wrap-anywhere text-ink">{setupCommandFor(origin)}</code>, then enter the code it
                  shows.
                </EmptyState>
              )}
            </section>

            <section aria-labelledby="phones-h" className="mt-8">
              {phones.length ? (
                <>
                  <SectionHeading id="phones-h" count={phones.filter((p) => !p.revoked).length}>
                    Phones and browsers
                  </SectionHeading>
                  <Card padded={false}>
                    <ul>
                      {phones.map((ph) => (
                        <PhoneItem
                          key={ph.device_id}
                          phone={ph}
                          trustedBy={ph.trusted_by.map(pcName)}
                          untrustedBy={ph.untrusted_by.map(pcName)}
                          onRevoke={() =>
                            setRevoke({ id: ph.device_id, name: shownDeviceName(ph.name, false), kind: signerIcon(ph.kind, ph.name) })
                          }
                        />
                      ))}
                    </ul>
                  </Card>
                </>
              ) : null}
              <p className="mt-3 flex items-start gap-2 text-sm text-ink-2">
                <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                <span>
                  A paired device stays paired until you revoke it. Nothing here expires by itself. You sign in again after 7 days
                  without using {BRAND.name}, and you pair a phone again only if its browser data is cleared.
                </span>
              </p>
              <p className="mt-2 flex items-start gap-2 text-sm text-ink-2">
                <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                <span>
                  Lost a phone? Revoke it here from any signed-in browser, or on the PC run{' '}
                  <code className="font-mono text-ink">{BRAND.cli} untrust</code>. Its replies are refused from then on.
                </span>
              </p>
            </section>
          </>
        ) : null}
      </PageBody>

      <PairPcSheet open={pairPc} onClose={() => setPairPc(false)} onPaired={onReload} />
      <PairThisDeviceSheet open={pairMe} onClose={() => setPairMe(false)} onPaired={onDevicePaired} />

      <RenamePcSheet pc={rename} onClose={() => setRename(null)} onRename={onRename} />

      <Sheet
        open={!!revoke}
        onClose={() => {
          setRevoke(null);
          setRevokeError(null);
        }}
        dismissible={!revoking}
        title={revoke ? `Revoke ${revoke.name}?` : ''}
        footer={
          <>
            <Button
              onClick={() => {
                setRevoke(null);
                setRevokeError(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              icon="trash"
              loading={revoking}
              onClick={async () => {
                if (!revoke) return;
                setRevoking(true);
                setRevokeError(null);
                try {
                  await onRevoke(revoke.id);
                  setRevoke(null);
                } catch (e) {
                  setRevokeError(e instanceof Error ? e.message : 'Could not revoke it. Try again.');
                } finally {
                  setRevoking(false);
                }
              }}
            >
              Revoke access
            </Button>
          </>
        }
      >
        {revoke?.kind === 'pc' ? (
          <p className="text-ink">
            {revoke.name} stops syncing, and its sessions disappear from here. Its saved token stops working at once. To use it again,
            pair it with a new code.
          </p>
        ) : (
          <p className="text-ink">
            Replies signed on {revoke?.self ? 'this device' : revoke?.name} will be refused. Your PCs learn this the next time they
            connect, before they accept any other reply.{' '}
            {revoke?.self ? 'Its signing key is deleted from this browser too; you can pair this device again later.' : ''}
          </p>
        )}
        {revokeError ? (
          <Banner tone="error" title="Not revoked" live className="mt-4">
            {revokeError}
          </Banner>
        ) : null}
      </Sheet>

    </>
  );
}

function ThisDeviceCard({
  me,
  canSign,
  onPair,
  onRevoke,
}: {
  me: ThisDevice | null;
  canSign: boolean;
  onPair: () => void;
  onRevoke: () => void;
}) {
  if (!canSign) {
    return (
      <Banner tone="error" title="This browser can't sign replies">
        It is missing secure key storage. Use a current Chrome, Safari, Edge or Firefox, and not a private window.
      </Banner>
    );
  }
  if (!me) {
    return (
      <Card className="flex flex-col gap-4">
        <DeviceChip kind="phone" name="Not paired" meta="This browser has no signing key yet" />
        <p className="text-sm text-ink-2">
          Pairing makes a signing key that stays on this device. You then confirm it once on your PC. After that, this device can answer
          your sessions.
        </p>
        <Button variant="primary" icon="key" onClick={onPair} className="self-start">
          Pair this device
        </Button>
      </Card>
    );
  }
  const trusted = me.trusted_by.length > 0;
  const refused = me.untrusted_by.length > 0;
  return (
    <Card edgeTone={me.revoked ? 'red' : trusted ? 'green' : 'amber'} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <DeviceChip kind={signerIcon(me.kind, me.name)} name={me.name} thisDevice meta="Signs your replies" />
        {me.revoked ? (
          <Badge tone="red" icon="xCircle">Revoked</Badge>
        ) : trusted ? (
          <Badge tone="green" icon="shieldCheck">Trusted</Badge>
        ) : refused ? (
          <Badge tone="amber" icon="alert">Not trusted yet</Badge>
        ) : (
          <Badge tone="amber" icon="alert">Not confirmed yet</Badge>
        )}
      </div>
      <div>
        <p className="mb-2 text-sm text-ink-2">Fingerprint. Your PC shows the same code for this device:</p>
        <Fingerprint value={me.fingerprint} size="lg" label="This device's fingerprint" />
      </div>
      {me.revoked ? (
        <Banner tone="error" title="This device was revoked" action={<Button size="sm" variant="primary" icon="key" onClick={onPair}>Pair it again</Button>}>
          Its replies are refused. Pairing again makes a new key, which you confirm on your PC once more.
        </Banner>
      ) : trusted ? (
        <p className="flex items-start gap-2 text-sm text-ink">
          <Icon name="checkCircle" size={18} className="mt-0.5 shrink-0 text-green-strong" />
          <span>
            {me.trusted_by.join(' and ')} accepted a reply signed here, so it trusts this device. Trust is kept on the PC; untrusting it there
            takes effect at once.
          </span>
        </p>
      ) : (
        <Banner tone="warn" title={refused ? `${me.untrusted_by.join(' and ')} refused a reply: not trusted yet` : 'Untrusted until you confirm it on your PC'}>
          A box opens on your PC asking &ldquo;Is this device yours?&rdquo; and shows a code. If it matches the code here, press Yes. No box? On
          the PC, run{' '}
          <span className="font-mono wrap-anywhere text-ink">
            {BRAND.cli} trust {me.fingerprint}
          </span>
          . Your PC keeps its trust list to itself, so this page shows &ldquo;Trusted&rdquo; only after the PC accepts a reply signed here.
        </Banner>
      )}
      {!me.revoked ? (
        <Button variant="danger-soft" size="sm" icon="trash" onClick={onRevoke} className="self-start">
          Revoke this device
        </Button>
      ) : null}
    </Card>
  );
}

function PcItem({ pc, paired, onRename, onRevoke }: { pc: PcView; paired: boolean; onRename: () => void; onRevoke: () => void }) {
  const now = useNow();
  const status = pc.revoked
    ? 'Revoked'
    : pc.connection === 'online'
      ? `Online · ${pc.away ? 'you are away' : 'you are at your desk'}`
      : pc.connection === 'checking'
        ? 'Checking that it is on…'
        : pc.connection === 'never_synced'
        ? 'Paired, not connected yet'
        : pc.last_sync_at && now
          ? `Not reachable · last seen ${formatAgo(pc.last_sync_at, now)}`
          : 'Not reachable';
  return (
    <li className="border-b border-line p-4 last:border-b-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <DeviceChip
        kind="pc"
        name={pc.name}
        muted={pc.revoked}
        statusTone={pc.revoked ? 'red' : pc.connection === 'online' ? 'green' : pc.connection === 'never_synced' ? 'amber' : 'neutral'}
        meta={
          <>
            {status}
            <span className="block text-xs">
              {PLATFORM_LABEL[pc.platform]} · paired {formatDate(pc.paired_at)}
            </span>
          </>
        }
      />
      {!pc.revoked ? (
        <div className="flex shrink-0 gap-2 self-start sm:self-center">
          <Button size="sm" icon="edit" onClick={onRename}>
            Rename<span className="sr-only"> {pc.name}</span>
          </Button>
          <Button variant="danger-soft" size="sm" onClick={onRevoke}>
            Revoke<span className="sr-only"> {pc.name}</span>
          </Button>
        </div>
      ) : (
        <Badge tone="red" icon="xCircle">Revoked</Badge>
      )}
      </div>
      {paired && !pc.revoked ? <PcCodePanel pc={pc} /> : null}
    </li>
  );
}

function PhoneItem({
  phone,
  trustedBy,
  untrustedBy,
  onRevoke,
}: {
  phone: PhoneView;
  trustedBy: string[];
  untrustedBy: string[];
  onRevoke: () => void;
}) {
  const now = useNow();
  const name = shownDeviceName(phone.name, false);
  return (
    <li className="flex flex-col gap-3 border-b border-line p-4 last:border-b-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <DeviceChip
          kind={signerIcon(phone.kind, phone.name)}
          name={name}
          muted={phone.revoked}
          meta={
            phone.revoked
              ? 'Revoked: its replies are refused'
              : trustedBy.length
                ? `Trusted by ${trustedBy.join(', ')}`
                : untrustedBy.length
                  ? `Refused by ${untrustedBy.join(', ')}: not trusted there yet`
                  : 'No PC has accepted a reply from it yet'
          }
          statusTone={phone.revoked ? 'red' : trustedBy.length ? 'green' : 'amber'}
        />
        {!phone.revoked ? (
          <Button variant="danger-soft" size="sm" onClick={onRevoke} className="self-start">
            Revoke<span className="sr-only"> {name}</span>
          </Button>
        ) : (
          <Badge tone="red" icon="xCircle" className="self-start">Revoked</Badge>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pl-14">
        <Fingerprint value={phone.fingerprint} size="sm" label={`${name} fingerprint`} />
        <span className="text-xs text-ink-2">
          Paired {formatDate(phone.created_at)}
          {phone.last_used_at && now ? ` · last reply ${formatAgo(phone.last_used_at, now)}` : ''}
        </span>
      </div>
    </li>
  );
}

/**
 * Rename a PC. The name is the one shown in this app (here, the Queue and its sessions); the PC
 * keeps calling itself what it did, since nothing here is sent to it. Enter saves, Escape cancels.
 */
function RenamePcSheet({
  pc,
  onClose,
  onRename,
}: {
  pc: RenameTarget | null;
  onClose: () => void;
  onRename: (deviceId: string, name: string) => Promise<void>;
}) {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState<RenameTarget | null>(null);
  const field = useRef<HTMLInputElement>(null);

  // Start from the current name each time it opens. Reset while rendering, not in an effect, so the
  // dialog never shows what was typed the last time it was open, not even for one frame.
  if (pc !== openedFor) {
    setOpenedFor(pc);
    if (pc) {
      setValue(pc.name);
      setError(null);
      setSaving(false);
    }
  }

  // Select the name so typing replaces it. Waits a frame, so it lands after the dialog has opened
  // (which moves focus to its first button).
  useEffect(() => {
    if (!pc) return;
    const frame = requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [pc]);

  const check = checkPcName(value, pc?.name ?? '');

  async function save() {
    if (!pc || !check.ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onRename(pc.id, check.name);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not rename it. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={!!pc}
      onClose={onClose}
      dismissible={!saving}
      title={pc ? `Rename ${pc.name}` : ''}
      description="Shown here, in the Queue and on its sessions. Nothing changes on the PC itself."
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" icon="check" loading={saving} disabled={!check.ready} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input
          ref={field}
          label="Name"
          value={value}
          onChange={(e) => {
            setError(null);
            setValue(e.target.value);
          }}
          maxLength={PC_NAME_MAX}
          autoComplete="off"
          enterKeyHint="done"
          error={error ?? check.problem}
          hint={`Up to ${PC_NAME_MAX} characters.`}
        />
      </form>
    </Sheet>
  );
}
