-- Pays XP for the tracked hours played so far: 3 an hour (run ONCE per
-- project, after db/hours-xp.sql, in its own run).
--
-- Only games that aren't completed: a completed game already earned its
-- completion XP under the old rules, and paying its hours too would count
-- them twice. For each player who has no tracked_xp rows yet, their tracked
-- sessions on those games are fed through add_hours_xp oldest first, exactly
-- as the tracker would have, so part-hours carry from session to session.
-- Sessions on deleted games don't count.
--
-- The daily cap is the public edition's (8 hours a UK day); the friends
-- edition has none. Running it again does nothing for anyone already paid.

do $$
declare
  v_cap integer := case when public.edition_is_public() then 8 * 60 else null end;
  p record;
  s record;
begin
  for p in
    select pr.id
      from public.profiles pr
     where not exists (select 1 from public.tracked_xp t where t.user_id = pr.id)
  loop
    for s in
      select ps.game_id, ps.started_at, ps.applied_hours
        from public.play_sessions ps
        join public.games g on g.id = ps.game_id
       where ps.user_id = p.id
         and g.status <> 'completed'
         and ps.applied_hours > 0
       order by ps.started_at, ps.id
    loop
      perform public.add_hours_xp(
        p.id, s.game_id, round(s.applied_hours * 60)::integer,
        v_cap, (s.started_at at time zone 'Europe/London')::date
      );
    end loop;
  end loop;
end $$;
