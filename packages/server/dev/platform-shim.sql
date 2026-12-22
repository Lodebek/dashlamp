-- DEV AND TEST ONLY. NOT A MIGRATION. NEVER RUN THIS AGAINST THE HOSTED DATABASE.
--
-- The hosted platform (Amplify Gen 3) provides the roles anon, authenticated and service_role, the
-- "auth" schema with auth.uid() and auth."user", and the "extensions" schema. Plain PostgreSQL
-- (and the embedded PGlite used for local work and tests) has none of them, so the migrations in
-- ../migrations would not apply. This file creates look-alikes so that the very same migration files
-- run unchanged in both places. It is idempotent and runs before the migrations, from
-- src/db/migrate.ts, only when the caller asks for the shim.
--
-- auth.uid() here reads the session setting request.jwt.claim.sub. Tests act as a signed-in person
-- with:   set local role authenticated;  select set_config('request.jwt.claim.sub', '<user id>', true);

do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end
$$;

create schema if not exists auth;
create schema if not exists extensions;

-- The platform's user table, reduced to the columns its admin login may read.
create table if not exists auth."user" (
  id               text primary key,
  name             text,
  email            text,
  "emailVerified"  boolean not null default false,
  "createdAt"      timestamptz not null default now()
);

create or replace function auth.uid() returns text
  language sql stable
as $$ select nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), '') $$;

create or replace function auth.role() returns text
  language sql stable
as $$ select coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), current_user::text) $$;

grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema extensions to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant execute on function auth.role() to anon, authenticated, service_role;
