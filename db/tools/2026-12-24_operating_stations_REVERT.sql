-- Undo db/2026-12-24_operating_stations.sql: puts the five functions back exactly as
-- they were before it ran, and turns stations off in every event. Columns and the
-- station_desks / printer_windows tables stay (unused). KOTs waiting for a station laptop go back to
-- "assign a waiter". Safe to run twice.
do $$
declare r record;
begin
  if not exists (select 1 from ss_fn_backup where tag = 'before_stations') then
    raise exception 'Nothing to undo: no saved functions (tag before_stations)';
  end if;
  drop function if exists ss_kot_assign(uuid, uuid, text, boolean);
  drop function if exists ss_kot_reprint(uuid, text);
  for r in select def from ss_fn_backup where tag = 'before_stations' loop execute r.def; end loop;
end $$;
drop trigger if exists kots_station_virtual on kots;
update events set stations = null where stations is not null;
update kots set print_status = 'held' where print_status = 'station' and status = 'open' and waiter_id is null;
grant execute on function ss_kot_assign(uuid, uuid) to anon, authenticated;
grant execute on function ss_kot_reprint(uuid)      to anon, authenticated;
notify pgrst, 'reload schema';
select 'Operating stations undone' as change,
       case when to_regprocedure('ss_kot_assign(uuid, uuid)') is not null
             and position('ss_station_pick' in pg_get_functiondef('ss_cat_kots'::regproc)) = 0 then 'OK' else 'CHECK' end as status;
