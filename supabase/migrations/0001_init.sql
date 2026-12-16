-- mycode-stats schema. Tables are prefixed with mycode_ so they can live in a shared project.
-- Only usage counts are stored; no prompts or code.
-- Every row belongs to the signed-in user and RLS limits access to that user.
-- Safe to run more than once: the app runs it when it sets up a project (ADR 0016).

create or replace function public.mycode_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.mycode_usage_hourly (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  machine text not null,
  tool text not null check (tool in ('claude-code', 'codex')),
  account text not null,
  profile text not null default '',
  project text not null,
  model text not null,
  session_id text not null,
  subagent boolean not null default false,
  hour bigint not null,               -- unix seconds, start of the UTC hour
  input bigint not null default 0,
  output bigint not null default 0,
  cache_read bigint not null default 0,
  cache_write_5m bigint not null default 0,
  cache_write_1h bigint not null default 0,
  reasoning bigint not null default 0,
  requests bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, machine, tool, account, profile, session_id, project, model, subagent, hour)
);

create table if not exists public.mycode_sessions (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  machine text not null,
  tool text not null check (tool in ('claude-code', 'codex')),
  account text not null,
  profile text not null default '',
  session_id text not null,
  project text not null default '',
  started_at bigint not null,
  ended_at bigint not null,
  tool_calls jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, machine, tool, account, session_id)
);

create table if not exists public.mycode_machines (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  machine text not null,
  os text not null default '',
  last_sync bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, machine)
);

create index if not exists mycode_usage_hourly_user_updated on public.mycode_usage_hourly (user_id, updated_at);
create index if not exists mycode_sessions_user_updated on public.mycode_sessions (user_id, updated_at);

drop trigger if exists mycode_usage_hourly_updated on public.mycode_usage_hourly;
create trigger mycode_usage_hourly_updated before update on public.mycode_usage_hourly
  for each row execute function public.mycode_set_updated_at();
drop trigger if exists mycode_sessions_updated on public.mycode_sessions;
create trigger mycode_sessions_updated before update on public.mycode_sessions
  for each row execute function public.mycode_set_updated_at();
drop trigger if exists mycode_machines_updated on public.mycode_machines;
create trigger mycode_machines_updated before update on public.mycode_machines
  for each row execute function public.mycode_set_updated_at();

alter table public.mycode_usage_hourly enable row level security;
alter table public.mycode_sessions enable row level security;
alter table public.mycode_machines enable row level security;

do $$
declare t text;
begin
  foreach t in array array['mycode_usage_hourly', 'mycode_sessions', 'mycode_machines'] loop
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

-- Anonymous users get nothing.
revoke all on public.mycode_usage_hourly, public.mycode_sessions, public.mycode_machines from anon;

-- Signed-in users may use the tables; RLS above limits them to their own rows.
grant select, insert, update, delete on public.mycode_usage_hourly, public.mycode_sessions, public.mycode_machines to authenticated;
revoke execute on function public.mycode_set_updated_at() from public, anon, authenticated;
