/**
 * Notifications for the signed-in person's phones and tablets (Web Push; src/push).
 *
 * GET    /api/v1/me/notifications       whether this server sends them, its public key, and which
 *                                       devices have them on (the address only as a hash, so a
 *                                       device can tell whether the server holds its current one)
 * POST   /api/v1/me/notifications       turn them on for one device, or give it a new address
 * POST   /api/v1/me/notifications/:id/test  one visible push to that phone (a test)
 * DELETE /api/v1/me/notifications/:id   turn them off for that device. Idempotent.
 *
 * Turning them on is signed with the device's own key (core notifyRegistrationText), the same rule
 * as for replies: a signed-in browser session alone cannot send a device's notifications to an
 * address of its choosing. Turning them off only removes something, so it needs no signature.
 */
import { notifyRegistrationText, NOTIFY_STATEMENT_MAX_SKEW_SECONDS, sha256Hex, verifyCanonical } from '@dashlamp/core';
import type { NotificationTestResponse, NotifyPrefsResponse, NotificationsResponse, NotificationSubscriptionInfo, NotificationSubscribeResponse, NotificationUnsubscribeResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { getDevice } from '../data/devices.js';
import { checkPrefs, readPrefs } from '../push/prefs.js';
import { sendTestPush } from '../push/notify.js';
import { listPushTargets, deletePushSubscription, getNotifyPrefs, saveNotifyPrefs, listPushSubscriptions, savePushSubscription, type PushSubscriptionRow } from '../data/push.js';
import { DataConflict } from '../data/shared.js';
import { readJsonBody } from '../http/body.js';
import { ApiFailure, badRequest, conflict, forbidden, notFound, unprocessable } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid, reqInt, reqString, reqUuid } from '../http/validate.js';
import { fromB64url, isUsableP256dh, MAX_ENDPOINT_CHARS, pushEndpointProblem } from '../push/webpush.js';

const unavailable = () =>
  new ApiFailure(409, 'notifications_unavailable', 'Notifications are not set up on this server, so they cannot be turned on.');

async function toInfo(r: PushSubscriptionRow): Promise<NotificationSubscriptionInfo> {
  return { device_id: r.device_id, endpoint_hash: await sha256Hex(r.endpoint), created_at: r.created_at };
}

/** GET /api/v1/me/notifications */
export async function meNotifications(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  if (!svc.push) {
    const res: NotificationsResponse = { available: false, public_key: null, subscriptions: [] };
    return ok(res);
  }
  const rows = await listPushSubscriptions(user.userId, svc.db);
  const res: NotificationsResponse = { available: true, public_key: svc.push.sender.publicKey, subscriptions: await Promise.all(rows.map(toInfo)) };
  return ok(res);
}

/** POST /api/v1/me/notifications */
export async function meNotificationsSubscribe(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  if (!svc.push) throw unavailable();
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['device_id', 'endpoint', 'p256dh', 'auth', 'issued_at', 'signature']);
  const deviceId = reqUuid(body, 'device_id');
  const endpoint = reqString(body, 'endpoint', { max: MAX_ENDPOINT_CHARS, trim: false });
  const p256dh = reqString(body, 'p256dh', { max: 87, trim: false });
  const auth = reqString(body, 'auth', { max: 22, trim: false });
  const issuedAt = reqInt(body, 'issued_at', 0, Number.MAX_SAFE_INTEGER);
  const signature = reqString(body, 'signature', { max: 200, trim: false });

  // The address is called by this server later: only https on a known push service.
  if (pushEndpointProblem(endpoint, svc.push.devOrigin) !== null) {
    throw badRequest(
      'push_service_not_allowed',
      'This browser uses a notification service this app does not send to. Notifications work in current Chrome, Edge, Firefox and Safari.',
    );
  }
  if (!isUsableP256dh(p256dh) || !fromB64url(auth, 16)) {
    throw badRequest('invalid_push_keys', 'The browser sent notification keys in an unexpected form. Reload the page and try again.');
  }
  const now = ctx.now();
  if (Math.abs(now - issuedAt) > NOTIFY_STATEMENT_MAX_SKEW_SECONDS) {
    throw unprocessable('clock_skew', 'This device\'s clock looks wrong, so notifications were not turned on. Fix the clock and try again.');
  }

  const device = await getDevice(user.userId, svc.db, deviceId);
  if (!device || device.kind !== 'phone' || !device.public_key_jwk) {
    throw notFound('unknown_device', 'This device is not paired with your account. Pair it first, on the Devices page.');
  }
  if (device.revoked) throw forbidden('revoked_device', 'This device was revoked. Pair it again first, on the Devices page.');
  const text = notifyRegistrationText({ device_id: deviceId, endpoint, p256dh, auth, issued_at: issuedAt });
  if (!(await verifyCanonical(text, signature, device.public_key_jwk))) {
    throw unprocessable('bad_signature', 'The signature does not match this device\'s key, so notifications were not turned on. If this keeps happening, pair the device again.');
  }

  try {
    const row = await savePushSubscription(user.userId, svc.db, { deviceId, endpoint, p256dh, auth, now });
    const res: NotificationSubscribeResponse = { subscription: await toInfo(row) };
    return ok(res, 201);
  } catch (err) {
    if (err instanceof DataConflict && err.kind === 'push_endpoint_taken') {
      throw conflict('notifications_address_taken', 'This browser already gets notifications for another account. Turn them off there first.');
    }
    throw err;
  }
}

/** POST /api/v1/me/notifications/:id/test (a device id): one visible push to that phone, if it has notifications on. */
export async function meNotificationsTest(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  if (!svc.push) throw unavailable();
  const id = pathUuid(ctx.params['id']);
  const target = id ? (await listPushTargets(user.userId, svc.db)).find((t) => t.device_id === id) : undefined;
  if (!id || !target) throw notFound('notifications_not_on', 'This phone has notifications turned off, so there is nothing to test.');
  const result = await sendTestPush(svc, target);
  const res: NotificationTestResponse = { device_id: id, sent: result.sent, reason: result.reason };
  return ok(res);
}

/** DELETE /api/v1/me/notifications/:id (a device id). Works whether or not notifications are set up here. */
export async function meNotificationsUnsubscribe(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  // Answered even when locked: it is part of signing out, and only ever takes something away.
  const user = await requireUser(ctx, { whileLocked: true });
  const id = pathUuid(ctx.params['id']);
  if (!id) throw notFound('device_not_found', 'No such device on your account.');
  await deletePushSubscription(user.userId, svc.db, id);
  const res: NotificationUnsubscribeResponse = { device_id: id, notifications: false };
  return ok(res);
}

/** GET /api/v1/me/notify-prefs/:device_id: what this phone wants pushed (defaults if never saved). Works without push keys. */
export async function meNotifyPrefs(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['device_id']);
  const stored = id ? await getNotifyPrefs(user.userId, svc.db, id) : undefined;
  if (!id || stored === undefined) throw notFound('device_not_found', 'That is not a live phone on your account.');
  const res: NotifyPrefsResponse = { device_id: id, prefs: readPrefs(stored) };
  return ok(res);
}

/** PUT /api/v1/me/notify-prefs/:device_id: replaces them. */
export async function meNotifyPrefsPut(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['device_id']);
  if (!id) throw notFound('device_not_found', 'That is not a live phone on your account.');
  const checked = checkPrefs(await readJsonBody(ctx.request, svc.config.maxBodyBytes));
  if (!checked.ok) throw badRequest('invalid_prefs', checked.problem);
  if (!(await saveNotifyPrefs(user.userId, svc.db, id, checked.prefs))) throw notFound('device_not_found', 'That is not a live phone on your account.');
  const res: NotifyPrefsResponse = { device_id: id, prefs: checked.prefs };
  return ok(res);
}
