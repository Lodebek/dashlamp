-- wait incomplete
--
-- A wait whose text was cut to fit, or partly hidden by the scrubber, before upload is marked
-- incomplete (by the PC, and again by the server's own validator). The phone hides Allow for such
-- a permission wait and the PC refuses permission_allow for it; deny and release still work.
-- Forward only; see the first migration for the rules every file follows. The table-level SELECT
-- grant to "authenticated" covers the new column, and the existing policies apply to it unchanged.
alter table public.waits add column incomplete boolean not null default false;
