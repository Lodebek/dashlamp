-- which request a conversation page answers
--
-- A page already stored could pass for the answer to a newer request, so a device stopped looking
-- and missed the new turns. Each request now has a number that only goes up; the PC sends it back
-- with the page it uploads, and the device counts a page as current only from its own number on.
-- A PC program from before this sends none, and the device compares times on this server's clock.
--
-- Forward only; see the first migration for the rules every file follows.

create sequence public.conversation_request_seq;

alter table public.conversation_requests
  add column seq bigint not null default nextval('public.conversation_request_seq');

alter table public.conversation_pages
  add column answers bigint;
