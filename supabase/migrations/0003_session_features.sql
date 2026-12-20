-- What each session used: skills, typed commands, subagents, MCP servers, hooks, effort, speed,
-- and the git branch most of its requests ran on (ADR 0023). Names and counts only, never
-- arguments, inputs or paths. Safe to run more than once. RLS and grants on the table already
-- cover the new columns.

alter table public.mycode_sessions
  add column if not exists git_branch text not null default '',
  add column if not exists features jsonb not null default '{}'::jsonb;

-- Let PostgREST see the new columns right away.
notify pgrst, 'reload schema';
