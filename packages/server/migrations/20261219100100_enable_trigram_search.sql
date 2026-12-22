-- enable trigram search
--
-- pg_trgm is on the platform's allowed list and gives typo-tolerant search over decisions and
-- parked ideas. The local embedded database may not ship it, so the extension is created only when
-- it is available; the app checks for it at run time and falls back to plain ILIKE matching.
-- The platform documents the extension living in the "extensions" schema, which is on every
-- login's search path there; the app always calls extensions.similarity(...) explicitly.
do $$
begin
  if exists (select 1 from pg_catalog.pg_available_extensions where name = 'pg_trgm') then
    create extension if not exists pg_trgm with schema extensions cascade;
  end if;
end
$$;
