-- The app is now called Token Usage (ADR 0025): its tables move from mycode_ to tokenusage_.
-- The old names stay as views, so a machine still running an older version keeps syncing.
-- The views run with the caller's rights (security_invoker), so the tables' row-level security
-- still limits every user to their own rows. Views don't inherit column defaults, so each view gets
-- its table's defaults (user_id = auth.uid() above all, which older versions rely on).
-- No data changes: only names. Safe to run more than once.

do $$
declare
  t text;
  old_name text;
  new_name text;
  col record;
begin
  foreach t in array array['usage_hourly', 'sessions', 'machines', 'limits', 'settings'] loop
    old_name := 'mycode_' || t;
    new_name := 'tokenusage_' || t;

    -- The table itself: renamed once, if this project has it under the old name.
    if to_regclass('public.' || new_name) is null and exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = old_name and c.relkind = 'r'
    ) then
      execute format('alter table public.%I rename to %I', old_name, new_name);
    end if;

    -- The old name as a view for older versions of the app.
    if to_regclass('public.' || old_name) is null and to_regclass('public.' || new_name) is not null then
      execute format(
        'create view public.%I with (security_invoker = true) as select * from public.%I',
        old_name, new_name);
      for col in
        select column_name, column_default from information_schema.columns
        where table_schema = 'public' and table_name = new_name and column_default is not null
      loop
        execute format('alter view public.%I alter column %I set default %s',
          old_name, col.column_name, col.column_default);
      end loop;
      execute format('revoke all on public.%I from anon', old_name);
      execute format('grant select, insert, update, delete on public.%I to authenticated', old_name);
    end if;
  end loop;
end $$;

-- Let PostgREST see the new names right away.
notify pgrst, 'reload schema';
