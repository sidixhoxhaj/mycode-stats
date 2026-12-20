-- When a plan limit window started, if not its end minus its length: the two parts of a window
-- that the provider reset early (the part before ends at the reset, the part after starts there).
-- 0 for an ordinary window. A time only, no content. Safe to run more than once. RLS and grants
-- on the table already cover the new column.

alter table public.mycode_limits
  add column if not exists started_at bigint not null default 0;

-- Let PostgREST see the new column right away.
notify pgrst, 'reload schema';
