-- reply reasons: accept every refusal a PC can report
--
-- The PC has two refusals the first migration's list left out: the phone showed a different request
-- than the PC holds ('display_mismatch'), and an allow for a request that was cut ('incomplete_request').
-- A sync carrying either was refused as a whole, so that PC could not sync until the reply aged out.
--
-- Forward only; see the first migration for the rules every file follows.

alter table public.pending_replies drop constraint pending_replies_reason_check;
alter table public.pending_replies add constraint pending_replies_reason_check check (reason is null or reason in (
  'malformed', 'unsupported_version', 'unknown_device', 'revoked_device', 'bad_signature',
  'replayed', 'not_yet_valid', 'expired', 'lifetime_too_long', 'wrong_pc', 'no_such_wait',
  'display_mismatch', 'action_not_allowed_for_wait', 'incomplete_request', 'payload_invalid'));
