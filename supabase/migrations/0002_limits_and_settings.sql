-- Plan limits and shared settings sync between devices (ADR 0014).
-- Limits: percentages and reset times only. Settings: profile names and rules, and config folders
-- inside the home folder written as `~/name`. Same RLS as the other tables.

create table if not exists public.mycode_limits (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  machine text not null,
  tool text not null check (tool in ('claude-code', 'codex')),
  account text not null,
  kind text not null check (kind in ('session', 'week')),
  resets_at bigint not null,          -- unix seconds, end of the window
  used_percent double precision not null default 0 check (used_percent between 0 and 100),
  seen_at bigint not null default 0,  -- unix seconds of the latest reading
  updated_at timestamptz not null default now(),
  primary key (user_id, machine, tool, account, kind, resets_at)
);

-- One row per user and kind of setting. `changed_at` is when a device last edited it (unix
-- seconds); the newest edit wins.
create table if not exists public.mycode_settings (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  key text not null check (key in ('profiles', 'folders')),
  value jsonb not null default '{}'::jsonb,
  changed_at bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create index if not exists mycode_limits_user_updated on public.mycode_limits (user_id, updated_at);

drop trigger if exists mycode_limits_updated on public.mycode_limits;
create trigger mycode_limits_updated before update on public.mycode_limits
  for each row execute function public.mycode_set_updated_at();
drop trigger if exists mycode_settings_updated on public.mycode_settings;
create trigger mycode_settings_updated before update on public.mycode_settings
  for each row execute function public.mycode_set_updated_at();

alter table public.mycode_limits enable row level security;
alter table public.mycode_settings enable row level security;

do $$
declare t text;
begin
  foreach t in array array['mycode_limits', 'mycode_settings'] loop
    execute format('drop policy if exists "own rows: select" on public.%I', t);
    execute format('create policy "own rows: select" on public.%I for select to authenticated using ((select auth.uid()) = user_id)', t);
    execute format('drop policy if exists "own rows: insert" on public.%I', t);
    execute format('create policy "own rows: insert" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', t);
    execute format('drop policy if exists "own rows: update" on public.%I', t);
    execute format('create policy "own rows: update" on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
    execute format('drop policy if exists "own rows: delete" on public.%I', t);
    execute format('create policy "own rows: delete" on public.%I for delete to authenticated using ((select auth.uid()) = user_id)', t);
  end loop;
end $$;

revoke all on public.mycode_limits, public.mycode_settings from anon;
grant select, insert, update, delete on public.mycode_limits, public.mycode_settings to authenticated;
