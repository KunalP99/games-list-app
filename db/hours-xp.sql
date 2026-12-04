-- XP from play time: 3 XP for every tracked hour, paid as it's played.
--
-- Run on BOTH projects (friends and public), in the SQL editor, before the
-- code that uses it is deployed. Safe to run more than once. Then, once per
-- project, in a separate run:
--   db/hours-xp-backfill.sql  (pays the tracked hours on unfinished games)
--
-- What it adds:
--   * profiles.hours_xp_minutes: the running counter towards the next XP
--     (1 XP per 20 minutes; the rest carries over); hours_xp_day /
--     hours_xp_day_minutes for the public edition's daily cap. Not in any
--     column grant (db/privileges.sql), so only the server writes them.
--   * tracked_xp: the XP each game has earned from tracked play (shown on the
--     game's page). Never taken back; goes with the game if it's deleted.
--   * add_hours_xp(): adds tracked minutes to the counter, the XP to the
--     profile and the game's tracked_xp, in one step (service role only).
--
-- The rules are lib/hours-xp.ts (unit tested); completion XP for tracked
-- games is lib/completion-rewards.ts.

-- ── Columns ─────────────────────────────────────────────────────────────────
alter table public.profiles add column if not exists hours_xp_minutes integer not null default 0;
alter table public.profiles add column if not exists hours_xp_day date;
alter table public.profiles add column if not exists hours_xp_day_minutes integer not null default 0;

-- ── XP per game from tracked play ───────────────────────────────────────────
create table if not exists public.tracked_xp (
  game_id uuid primary key references public.games(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  xp integer not null default 0
);
create index if not exists tracked_xp_user_idx on public.tracked_xp (user_id);
alter table public.tracked_xp enable row level security;
drop policy if exists "Users read own tracked xp" on public.tracked_xp;
create policy "Users read own tracked xp" on public.tracked_xp
  for select using (auth.uid() = user_id);
revoke insert, update, delete on public.tracked_xp from anon, authenticated;

-- ── Hours towards XP ────────────────────────────────────────────────────────
-- Adds tracked minutes to the player's counter and pays 1 XP per 20 minutes
-- (3 an hour), credited to the game; the rest carries over. With a daily cap
-- (the public edition), only that many minutes count per UK day (`p_day`).
-- Locks the profile, so two checkpoints at once can't both pay the same XP.
-- Returns the XP paid.
create or replace function public.add_hours_xp(
  p_user_id uuid,
  p_game_id uuid,
  p_minutes integer,
  p_daily_cap_minutes integer default null,
  p_day date default null
)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_counter integer;
  v_day date;
  v_day_minutes integer;
  v_add integer := greatest(coalesce(p_minutes, 0), 0);
  v_total integer;
  v_xp integer;
begin
  select hours_xp_minutes, hours_xp_day, hours_xp_day_minutes
    into v_counter, v_day, v_day_minutes
    from public.profiles
   where id = p_user_id
   for update;
  if not found then
    return 0;
  end if;

  if p_daily_cap_minutes is not null then
    if v_day is distinct from p_day then
      v_day := p_day;
      v_day_minutes := 0;
    end if;
    v_add := least(v_add, greatest(p_daily_cap_minutes - v_day_minutes, 0));
    v_day_minutes := v_day_minutes + v_add;
  end if;

  v_total := greatest(v_counter, 0) + v_add;
  v_xp := v_total / 20;

  update public.profiles
     set hours_xp_minutes = v_total % 20,
         hours_xp_day = v_day,
         hours_xp_day_minutes = v_day_minutes,
         xp = xp + v_xp
   where id = p_user_id;

  if v_xp > 0 and p_game_id is not null
     and exists (select 1 from public.games where id = p_game_id and user_id = p_user_id) then
    insert into public.tracked_xp (game_id, user_id, xp)
    values (p_game_id, p_user_id, v_xp)
    on conflict (game_id) do update set xp = public.tracked_xp.xp + excluded.xp;
  end if;
  return v_xp;
end;
$$;

revoke execute on function public.add_hours_xp(uuid, uuid, integer, integer, date) from public, anon, authenticated;
grant execute on function public.add_hours_xp(uuid, uuid, integer, integer, date) to service_role;
