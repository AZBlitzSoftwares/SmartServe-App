-- =====================================================================
-- Operating stations (Guest Self-Service and Captain Service events)
--
-- Control > KOT printing > Operating stations:
--   * 1 to 4 stations; each has one or more KOT printers;
--   * each printer prints everything, or only the courses / categories ticked
--     for it. Two (or more) printers with the same item share it one by one:
--     KOT 1 at station 1, KOT 2 at station 2, KOT 3 at station 1 ... Each KOT
--     prints once, on one printer;
--   * auto-print per station: its KOTs print as soon as the order comes in,
--     without a waiter; the desk only taps Delivered. Stations without it
--     print when the desk assigns the waiter, as today;
--   * a printer with an address prints through the Print Hub; one without an
--     address is the USB printer of the station's own laptop. A second (third) USB
--     printer on that laptop has a small browser window of its own (/printer);
--   * virtual printers (a switch per event, for tests): every KOT counts as printed
--     at once and shows on the screen /printers, nothing comes out on paper.
--
-- Events that do not turn this on (events.stations is null) work exactly as
-- before; Maestro and multi-kitchen events are not touched.
-- Additive and safe to run twice. Run it in the Supabase SQL Editor; the
-- Offline Kit applies the same file on the event laptop at Prepare Event.
-- To undo: db/tools/2026-12-24_operating_stations_REVERT.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. The functions this file replaces, kept once as they were
-- ---------------------------------------------------------------------
create table if not exists ss_fn_backup (
  tag      text not null,
  fn       text not null,
  def      text not null,
  saved_at timestamptz not null default now(),
  primary key (tag, fn)
);
alter table ss_fn_backup enable row level security;
insert into ss_fn_backup (tag, fn, def)
select 'before_stations', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('ss_cat_kots', 'ss_kot_assign', 'ss_kot_reprint', 'ss_order_lines', 'ss_cancel_items')
   and not exists (select 1 from ss_fn_backup where tag = 'before_stations')
on conflict (tag, fn) do nothing;

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
-- events.stations: null = off. Else
--   {"on": true, "share": "kot" | "order", "virtual": true (only while testing),
--    "list": [{"no": 1, "name": "Station 1", "auto": false, "paused": false}, ...]}
--   share kot:   items on several stations go KOT by KOT;
--         order: all KOTs of one order go to the same station, the next order to the next
alter table events   add column if not exists stations jsonb;
-- the KOT printers (kitchens) of a station, and what each prints:
--   prints null = everything; else [{"course": "Starters"}, {"course": "Mains", "cat": "Tandoor"}]
--   (names, not ids: they survive a new menu import and Duplicate)
alter table kitchens add column if not exists station_no int;
alter table kitchens add column if not exists prints jsonb;
-- kots.station_no: the station of the KOT; auto_at: printed by itself, without a waiter
-- print_status 'station': waits for the station's laptop to print it on its USB printer
alter table kots     add column if not exists station_no int;
alter table kots     add column if not exists auto_at timestamptz;
-- whose turn it is, per group of stations / printers that share items
alter table kot_series add column if not exists turns jsonb not null default '{}'::jsonb;

-- Which laptop prints a station's USB slips. Belongs to one server (the cloud
-- or the event laptop) and is never copied between them. Through functions only.
create table if not exists station_desks (
  event_id   uuid not null references events(id) on delete cascade,
  station_no int  not null,
  device     text not null,
  label      text,
  taken_at   timestamptz not null default now(),
  seen_at    timestamptz not null default now(),
  primary key (event_id, station_no)
);
alter table station_desks enable row level security;

-- A browser prints on one printer only, so the second (third) USB printer of a laptop
-- gets its own small window (/printer). It asks for the slips of that one printer.
-- Same rules as station_desks: one server's, never copied, through functions only.
create table if not exists printer_windows (
  kitchen_id uuid primary key references kitchens(id) on delete cascade,
  event_id   uuid not null references events(id) on delete cascade,
  device     text not null,
  label      text,          -- the laptop
  printer    text,          -- the printer's name on that laptop
  taken_at   timestamptz not null default now(),
  seen_at    timestamptz not null default now()
);
alter table printer_windows enable row level security;

-- ---------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------
create or replace function ss_stations_on(p_cfg jsonb)
returns boolean language sql immutable as $$
  select coalesce(jsonb_typeof(p_cfg) = 'object' and (p_cfg->>'on') = 'true'
                  and jsonb_typeof(p_cfg->'list') = 'array' and jsonb_array_length(p_cfg->'list') > 0, false)
$$;

create or replace function ss_station_cfg(p_cfg jsonb, p_no int)
returns jsonb language sql immutable as $$
  select x from jsonb_array_elements(case when jsonb_typeof(p_cfg->'list') = 'array' then p_cfg->'list' else '[]'::jsonb end) x
   where x->>'no' = p_no::text limit 1
$$;

-- Does a printer print this dish? (its course, and its category inside that course)
create or replace function ss_prints(p_prints jsonb, p_course text, p_cat text)
returns boolean language sql immutable as $$
  select p_prints is null or jsonb_typeof(p_prints) <> 'array' or exists (
    select 1 from jsonb_array_elements(p_prints) x
     where lower(btrim(coalesce(x->>'course', ''))) = lower(btrim(coalesce(p_course, '')))
       and (x->>'cat' is null or lower(btrim(x->>'cat')) = lower(btrim(coalesce(p_cat, '')))))
$$;

-- The printers (of the event's stations) that print this dish; '{}' = none was given it
create or replace function ss_station_printers(p_event uuid, p_cfg jsonb, p_course text, p_cat text)
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(k.id order by k.station_no, k.sort_order, k.created_at, k.id), '{}'::uuid[])
    from kitchens k
   where k.event_id = p_event and k.is_active
     and ss_station_cfg(p_cfg, k.station_no) is not null
     and ss_prints(k.prints, p_course, p_cat)
$$;

-- Virtual printers on (tests): nothing prints on paper
create or replace function ss_stations_virtual(p_cfg jsonb)
returns boolean language sql immutable as $$
  select coalesce(ss_stations_on(p_cfg) and (p_cfg->>'virtual') = 'true', false)
$$;

-- A printer with an address is printed by the network printing of the event (the desk laptop or a
-- Print Hub); one without is a laptop's USB printer. While testing every printer is a virtual one.
create or replace function ss_has_address(p_kitchen uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(btrim(coalesce(kt.printer_ip, '')), '') is not null
                       or nullif(btrim(coalesce(kt.cloud_print_id, '')), '') is not null
                       or (kt.station_no is not null and ss_stations_virtual(e.stations))
                     from kitchens kt join events e on e.id = kt.event_id
                    where kt.id = p_kitchen and kt.is_active), false)
$$;

-- Which browser prints a USB printer's slips: the printer's own window while it is open
-- (heard from in the last 20 seconds), else the station's laptop. So a closed window
-- never stops a KOT: it comes out on the laptop's main printer.
create or replace function ss_printer_window(p_kitchen uuid)
returns text language sql stable security definer set search_path = public as $$
  select w.device from printer_windows w where w.kitchen_id = p_kitchen and w.seen_at > now() - interval '20 seconds'
$$;

-- ---------------------------------------------------------------------
-- 3. The station and printer of a new KOT
--    p_cands: the printers that print its dishes. Several stations have it: one by
--    one. Several printers at that station have it: one by one there too.
--    A paused station gets nothing new; what only it prints, or what no printer was
--    given, prints at the first open station (Station 1).
--    Called after ss_kot_no, which holds the event's kot_series row: one KOT at a time.
-- ---------------------------------------------------------------------
create or replace function ss_station_pick(p_event uuid, p_order uuid, p_cands uuid[],
                                           out o_kitchen uuid, out o_station int)
language plpgsql security definer set search_path = public as $$
declare
  v_cfg   jsonb;
  v_order boolean;
  v_open  int[];
  v_elig  int[];
  v_ps    uuid[];
  v_turns jsonb;
  v_key   text;
  v_last  text;
  v_pos   int;
begin
  select stations into v_cfg from events where id = p_event;
  v_order := v_cfg->>'share' = 'order';
  select array_agg((x->>'no')::int order by (x->>'no')::int) into v_open
    from jsonb_array_elements(v_cfg->'list') x where coalesce(x->>'paused', 'false') <> 'true';
  if v_open is null then   -- every station paused: as if none were
    select array_agg((x->>'no')::int order by (x->>'no')::int) into v_open from jsonb_array_elements(v_cfg->'list') x;
  end if;

  select array_agg(distinct k.station_no order by k.station_no) into v_elig
    from kitchens k where k.id = any(p_cands) and k.station_no = any(v_open);

  if v_elig is null then
    -- given to nobody (or only to a paused station): the first open station that has a printer
    select k.id, k.station_no into o_kitchen, o_station from kitchens k
     where k.event_id = p_event and k.is_active and k.station_no = any(v_open)
     order by k.station_no, k.sort_order, k.created_at, k.id limit 1;
    o_station := coalesce(o_station, v_open[1]);
    return;
  end if;

  select coalesce(turns, '{}'::jsonb) into v_turns from kot_series where event_id = p_event;

  -- the station
  if cardinality(v_elig) = 1 then
    o_station := v_elig[1];
  else
    if v_order then
      select k.station_no into o_station from kots k
       where k.order_id = p_order and k.kind = 'order' and k.station_no = any(v_elig) order by k.created_at, k.kot_no limit 1;
    end if;
    if o_station is null then
      v_key := 's' || array_to_string(v_elig, ',');
      v_last := v_turns->>v_key;
      select min(s) into o_station from unnest(v_elig) s where s > coalesce(v_last::int, 0);
      o_station := coalesce(o_station, v_elig[1]);
      v_turns := v_turns || jsonb_build_object(v_key, o_station);
      update kot_series set turns = v_turns where event_id = p_event;
    end if;
  end if;

  -- the printer at that station
  select array_agg(k.id order by k.sort_order, k.created_at, k.id) into v_ps
    from kitchens k where k.id = any(p_cands) and k.station_no = o_station;
  if cardinality(v_ps) = 1 then
    o_kitchen := v_ps[1];
    return;
  end if;
  if v_order then
    select k.kitchen_id into o_kitchen from kots k
     where k.order_id = p_order and k.kind = 'order' and k.kitchen_id = any(v_ps) order by k.created_at, k.kot_no limit 1;
    if o_kitchen is not null then return; end if;
  end if;
  v_key := 'p' || o_station || ':' || md5(array_to_string(v_ps, ','));
  v_pos := coalesce(array_position(v_ps, nullif(v_turns->>v_key, '')::uuid), 0);
  o_kitchen := v_ps[v_pos % cardinality(v_ps) + 1];
  update kot_series set turns = v_turns || jsonb_build_object(v_key, o_kitchen) where event_id = p_event;
end $$;

-- ---------------------------------------------------------------------
-- 4. New dishes -> KOTs: the same function as 2026-11-30_upload_kots_and_kot_numbers.sql;
--    with stations on, the station and printer are picked as above
-- ---------------------------------------------------------------------
create or replace function ss_cat_kots() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r        record;
  v_id     uuid;
  v_kit    uuid;
  v_prefix text;
  v_no     text;
  v_tn     int;
  v_cap    text;
  v_upload text;
  v_st     int;          -- operating stations: the KOT's station
  v_auto   boolean;      -- its station prints by itself
  v_hub    boolean;
begin
  -- Upload to Cloud (Offline Kit): the laptop's own KOTs follow these dishes.
  begin
    v_upload := current_setting('request.headers', true)::json ->> 'x-ss-upload';
  exception when others then
    v_upload := null;
  end;
  if v_upload = '1' then return null; end if;

  for r in
    select g.order_id, g.event_id, g.grp_cat as category_id, g.grp_name as cat_name, g.cands,
           (array_agg(g.cat_kitchen order by g.cat_sort nulls last, g.dish))[1] as cat_kitchen,
           jsonb_agg(jsonb_build_object(
             'name', g.dish || case when g.live then ' [LIVE]' else '' end,
             'qty', g.quantity, 'note', g.note, 'veg', g.veg, 'cat', g.cat_label)
             order by g.cat_sort nulls last, g.dish) as items,
           min(g.course_pos) as cpos, min(g.cat_sort) as srt
      from (
        select ni.order_id, o.event_id, ni.quantity, ni.note,
               mi.name as dish, coalesce(mi.is_live_counter, false) as live, mi.is_veg as veg,
               c.kitchen_id as cat_kitchen, c.sort_order as cat_sort,
               coalesce(nullif(btrim(c.name), ''), 'Other') as cat_label,
               case when coalesce(e.kot_per_course, false) and nullif(btrim(mi.course), '') is not null
                    then null else mi.category_id end as grp_cat,
               case when coalesce(e.kot_per_course, false) and nullif(btrim(mi.course), '') is not null
                    then btrim(mi.course) else coalesce(nullif(btrim(c.name), ''), 'Other') end as grp_name,
               case when coalesce(e.kot_per_course, false)
                    then array_position(e.courses, btrim(mi.course)) end as course_pos,
               -- operating stations on: the printers that print this dish (null: stations off,
               -- everything below works as before)
               case when ss_stations_on(e.stations)
                    then ss_station_printers(e.id, e.stations, mi.course, c.name) end as cands
          from new_rows ni
          join orders o     on o.id = ni.order_id
          join events e     on e.id = o.event_id
          join menu_items mi on mi.id = ni.menu_item_id
          left join menu_categories c on c.id = mi.category_id
         where coalesce(e.kot_per_category, false) and not coalesce(e.multi_kitchen, false)
           and not coalesce(e.maestro, false)
           -- an order that is already served or cancelled never needs a new KOT
           and o.status not in ('cancelled', 'delivered')
      ) g
     group by g.order_id, g.event_id, g.grp_cat, g.grp_name, g.cands
     order by g.order_id, min(g.course_pos) nulls last, min(g.cat_sort) nulls last
  loop
    -- dishes added to an order whose KOT for this course / category has no waiter yet: same KOT
    v_id := null;
    update kots set items = items || r.items
     where order_id = r.order_id and kind = 'order' and status = 'open' and print_status = 'held'
       and category_id is not distinct from r.category_id
       and (r.category_id is not null or category_name = r.cat_name)
       and (r.cands is null or kitchen_id = any(r.cands))
     returning id into v_id;
    if v_id is not null then continue; end if;

    v_st := null; v_auto := false;
    if r.cands is null then
      -- the course's printer (Control > KOT printing > Courses: kitchens.courses); else the
      -- category's printer; else the event's default printer; else none (printed at the desk)
      v_kit := null; v_prefix := null;
      if r.category_id is null and r.cat_name is not null then
        select k.id, k.prefix into v_kit, v_prefix from kitchens k
         where k.event_id = r.event_id and k.is_active
           and exists (select 1 from unnest(coalesce(k.courses, '{}'::text[])) c where lower(btrim(c)) = lower(r.cat_name))
         order by k.sort_order nulls last, k.created_at limit 1;
      end if;
      if v_kit is null then
        select k.id, k.prefix into v_kit, v_prefix from kitchens k
         where k.id = r.cat_kitchen and k.event_id = r.event_id and k.is_active;
      end if;
      if v_kit is null then
        select k.id, k.prefix into v_kit, v_prefix from kitchens k
         where k.event_id = r.event_id and k.is_active
         order by k.is_default desc, k.sort_order, k.created_at limit 1;
      end if;

      -- IN-041: the course / category code and the event's running number
      v_no := ss_kot_no(r.event_id, r.cat_name);
    else
      -- Operating stations: the number first (it locks the event's number row until this order
      -- is saved), then the turn, so "one by one" follows the KOT numbers.
      v_no := ss_kot_no(r.event_id, r.cat_name);
      select p.o_kitchen, p.o_station into v_kit, v_st from ss_station_pick(r.event_id, r.order_id, r.cands) p;
      -- a station on auto-print: no waiter to assign. With "Assign waiters automatically" on,
      -- the KOT waits for its waiter as usual and prints at its station with the number.
      select coalesce((ss_station_cfg(e.stations, v_st)->>'auto')::boolean, false) and not coalesce(e.auto_assign_waiter, false)
        into v_auto from events e where e.id = r.event_id;
      v_auto := coalesce(v_auto, false);
      v_hub := ss_has_address(v_kit);
    end if;

    select t.table_number into v_tn from orders o join tables t on t.id = o.table_id where o.id = r.order_id;
    select cp.name into v_cap from orders o join captains cp on cp.id = o.captain_id where o.id = r.order_id;

    insert into kots (event_id, order_id, kitchen_id, kind, kot_no, table_number, captain_name, kitchen_name,
                      items, category_id, category_name, print_status, status, station_no, auto_at)
    values (r.event_id, r.order_id, v_kit, 'order', v_no, v_tn, v_cap, r.cat_name,
            r.items, r.category_id, r.cat_name,
            case when not v_auto then 'held' when v_hub then 'queued' else 'station' end, 'open',
            v_st, case when v_auto then now() end);
    if v_auto then
      -- printed without a waiter: the order is on its way (the tablet shows it, and the
      -- captain's "cancel until a waiter has it" rule ends here)
      update orders set status = 'in_progress', assigned_at = coalesce(assigned_at, now())
       where id = r.order_id and status in ('pending', 'placed');
    end if;
  end loop;
  return null;
end $$;

drop trigger if exists order_items_cat_kots on order_items;
create trigger order_items_cat_kots after insert on order_items
  referencing new table as new_rows
  for each statement execute function ss_cat_kots();

-- ---------------------------------------------------------------------
-- 5. The desk assigns a waiter. As before, plus:
--    * p_if_new: the card had no waiter. If another desk was quicker nothing is changed
--      and nothing prints twice: {"already": true, "waiter": "11"};
--    * a KOT of a station whose USB printer is on another laptop prints there
--      ({"print": "station"}), whichever desk or tablet assigned the waiter.
-- ---------------------------------------------------------------------
drop function if exists ss_kot_assign(uuid, uuid);
create or replace function ss_kot_assign(p_kot_id uuid, p_waiter_id uuid, p_device text default null, p_if_new boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  k       kots;
  v_label text;
  v_hub   boolean;
  v_desk  text;
  v_print text;
begin
  select * into k from kots where id = p_kot_id for update;
  if k.id is null then raise exception 'NO_KOT: this KOT is not there any more'; end if;
  if k.status <> 'open' then raise exception 'KOT_CLOSED: this KOT is already %', k.status; end if;
  if p_if_new and k.waiter_id is not null then
    return jsonb_build_object('already', true, 'kot_no', k.kot_no, 'waiter', k.waiter_label);
  end if;

  select coalesce(nullif(btrim(w.waiter_number), ''), substring(w.name from '\(([^)]+)\)\s*$'), w.name)
    into v_label from waiters w where w.id = p_waiter_id;

  v_hub := ss_has_address(k.kitchen_id);
  if not v_hub and k.station_no is not null then
    v_desk := ss_printer_window(k.kitchen_id);
    if v_desk is null then
      select d.device into v_desk from station_desks d where d.event_id = k.event_id and d.station_no = k.station_no;
    end if;
  end if;
  v_print := case when v_hub then 'hub' when v_desk is not null and v_desk is distinct from p_device then 'station' else 'desk' end;

  update kots set waiter_id = p_waiter_id, waiter_label = v_label,
                  assigned_at = case when waiter_id is distinct from p_waiter_id or assigned_at is null then now() else assigned_at end,
                  -- first assignment: print now; a change of waiter: print again with the new number
                  print_status = case v_print when 'hub' then 'queued' when 'station' then 'station' else 'desk' end,
                  print_attempts = 0, last_error = null
   where id = p_kot_id;

  -- the order: "waiter on the way" from its first assigned KOT
  update orders set status = 'in_progress', waiter_id = coalesce(waiter_id, p_waiter_id),
                    assigned_at = coalesce(assigned_at, now())
   where id = k.order_id
     and (status in ('pending', 'placed') or (k.station_no is not null and status = 'in_progress' and waiter_id is null));

  return jsonb_build_object('print', v_print, 'kot_no', k.kot_no, 'waiter', v_label);
end $$;

-- Print again: where the KOT belongs. 'desk' = the app prints it on this device.
drop function if exists ss_kot_reprint(uuid);
create or replace function ss_kot_reprint(p_kot_id uuid, p_device text default null)
returns text language plpgsql security definer set search_path = public as $$
declare k kots; v_desk text;
begin
  select * into k from kots where id = p_kot_id;
  if k.id is null then return 'none'; end if;
  if ss_has_address(k.kitchen_id) then
    update kots set print_status = 'queued', print_attempts = 0, last_error = null where id = p_kot_id;
    return 'hub';
  end if;
  if k.station_no is not null and p_device is not null then
    -- the printer's own window or the station's own laptop, if it is there; else on this device
    v_desk := ss_printer_window(k.kitchen_id);
    if v_desk is null then
      select d.device into v_desk from station_desks d
       where d.event_id = k.event_id and d.station_no = k.station_no and d.seen_at > now() - interval '90 seconds';
    end if;
    if v_desk is not null and v_desk <> p_device then
      update kots set print_status = 'station', last_error = null where id = p_kot_id;
      return 'station';
    end if;
    update kots set print_status = 'desk', printed_at = now(), last_error = null
     where id = p_kot_id and print_status in ('station', 'failed');
  end if;
  return 'desk';
end $$;

-- ---------------------------------------------------------------------
-- 6. Send a KOT to another station
--    Not printed yet: it waits there for its waiter (or prints, on auto-print).
--    Already printed: it prints again there; the old slip is thrown away by hand.
-- ---------------------------------------------------------------------
create or replace function ss_kot_move(p_kot_id uuid, p_station int, p_device text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  k        kots;
  v_cfg    jsonb;
  v_autoas boolean;
  v_course text;
  v_kit    uuid;
  v_hub    boolean;
  v_desk   text;
  v_auto   boolean;
  v_print  text;
begin
  select * into k from kots where id = p_kot_id for update;
  if k.id is null then raise exception 'NO_KOT: this KOT is not there any more'; end if;
  if k.status <> 'open' then raise exception 'KOT_CLOSED: this KOT is already %', k.status; end if;
  select stations, coalesce(auto_assign_waiter, false) into v_cfg, v_autoas from events where id = k.event_id;
  if not ss_stations_on(v_cfg) or ss_station_cfg(v_cfg, p_station) is null then
    raise exception 'NO_STATION: there is no station %', p_station;
  end if;

  if k.print_status = 'printing' and k.print_claimed_at > now() - interval '45 seconds' then
    raise exception 'PRINTING: KOT % is printing right now, try again in a few seconds', k.kot_no;
  end if;

  v_course := case when k.category_id is null then k.category_name
                   else (select max(mi.course) from menu_items mi where mi.category_id = k.category_id) end;
  -- the printer there that prints this course / category; else its first printer
  select kt.id into v_kit from kitchens kt
   where kt.event_id = k.event_id and kt.is_active and kt.station_no = p_station
   order by ss_prints(kt.prints, v_course, coalesce(k.items->0->>'cat', k.category_name)) desc, kt.sort_order, kt.created_at, kt.id limit 1;

  v_hub := ss_has_address(v_kit);
  v_desk := ss_printer_window(v_kit);
  if v_desk is null then
    select d.device into v_desk from station_desks d where d.event_id = k.event_id and d.station_no = p_station;
  end if;
  v_auto := coalesce((ss_station_cfg(v_cfg, p_station)->>'auto')::boolean, false) and not v_autoas;

  if k.waiter_id is null and k.auto_at is null and k.print_status = 'held' and not v_auto then
    v_print := 'held';
  elsif v_hub then v_print := 'hub';
  elsif v_desk is null and not v_auto then v_print := 'desk';
  elsif v_desk is not distinct from p_device and p_device is not null then v_print := 'desk';
  else v_print := 'station'; end if;

  update kots set kitchen_id = v_kit, station_no = p_station, print_attempts = 0, last_error = null,
                  auto_at = case when waiter_id is null and v_auto then coalesce(auto_at, now()) else auto_at end,
                  print_status = case v_print when 'held' then 'held' when 'hub' then 'queued' when 'station' then 'station' else 'desk' end
   where id = p_kot_id;
  if v_print <> 'held' then
    update orders set status = 'in_progress', assigned_at = coalesce(assigned_at, now())
     where id = k.order_id and status in ('pending', 'placed');
  end if;
  return jsonb_build_object('print', v_print, 'kot_no', k.kot_no, 'waiter', k.waiter_label);
end $$;

-- ---------------------------------------------------------------------
-- 7. The laptop that prints a station's USB slips
-- ---------------------------------------------------------------------
create or replace function ss_station_desks(p_event uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('station', station_no, 'device', device, 'label', label,
           'silent', greatest(0, extract(epoch from now() - seen_at))::int) order by station_no), '[]'::jsonb)
    from station_desks where event_id = p_event
$$;

-- "Print Station 2 on this laptop". Taking it from a laptop that is there (seen in the last
-- 90 seconds) needs the supervisor's or an admin PIN; from one that is silent it does not.
create or replace function ss_station_take(p_event uuid, p_station int, p_device text, p_label text default null, p_pin text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d station_desks;
begin
  if nullif(btrim(coalesce(p_device, '')), '') is null then return jsonb_build_object('ok', false, 'reason', 'BAD_REQUEST'); end if;
  select * into d from station_desks where event_id = p_event and station_no = p_station for update;
  if d.device is not null and d.device <> p_device and d.seen_at > now() - interval '90 seconds' then
    if nullif(btrim(coalesce(p_pin, '')), '') is null then
      return jsonb_build_object('ok', false, 'reason', 'PIN', 'label', d.label);
    end if;
    if not exists (select 1 from supervisors s where s.event_id = p_event and s.pin = btrim(p_pin) and s.is_active)
       and not exists (select 1 from admins a where a.pin = btrim(p_pin) and a.is_active) then
      return jsonb_build_object('ok', false, 'reason', 'BAD_PIN', 'label', d.label);
    end if;
  end if;
  insert into station_desks (event_id, station_no, device, label) values (p_event, p_station, p_device, left(p_label, 60))
  on conflict (event_id, station_no) do update
     set device = excluded.device, label = excluded.label, taken_at = now(), seen_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function ss_station_release(p_event uuid, p_station int, p_device text)
returns void language sql security definer set search_path = public as $$
  delete from station_desks where event_id = p_event and station_no = p_station and device = p_device
$$;

-- The station laptop asks for the slips waiting for it. Each is handed out once.
create or replace function ss_station_claim(p_event uuid, p_device text, p_limit int default 10)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  update station_desks set seen_at = now()
   where event_id = p_event and device = p_device and seen_at < now() - interval '5 seconds';
  with picked as (
    select k.id from kots k
     where k.event_id = p_event and k.print_status = 'station' and k.status = 'open' and k.kind in ('order', 'test')
       and exists (select 1 from station_desks d
                    where d.event_id = p_event and d.device = p_device and d.station_no = coalesce(k.station_no, 1))
       -- a printer with its own window open: that window prints it
       and coalesce(ss_printer_window(k.kitchen_id), p_device) = p_device
     order by k.created_at, k.kot_no
     limit greatest(1, least(coalesce(p_limit, 10), 30))
     for update skip locked
  ), upd as (
    update kots k set print_status = 'desk', printed_at = now(), print_claimed_by = p_device, print_claimed_at = now(), last_error = null
      from picked where k.id = picked.id
    returning k.*
  )
  select coalesce(jsonb_agg(to_jsonb(u) order by u.created_at, u.kot_no), '[]'::jsonb) into v from upd u;
  return v;
end $$;

-- The browser blocked the print window: the slips wait again
create or replace function ss_station_unclaim(p_event uuid, p_device text, p_ids uuid[])
returns void language sql security definer set search_path = public as $$
  update kots set print_status = 'station', printed_at = null
   where event_id = p_event and id = any(p_ids) and print_status = 'desk' and print_claimed_by = p_device and status = 'open'
$$;

-- ---------------------------------------------------------------------
-- 7b. The window of a second USB printer (/printer)
-- ---------------------------------------------------------------------
create or replace function ss_printer_windows(p_event uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('kitchen', w.kitchen_id, 'device', w.device, 'label', w.label, 'printer', w.printer,
           'silent', greatest(0, extract(epoch from now() - w.seen_at))::int) order by k.station_no, k.sort_order), '[]'::jsonb)
    from printer_windows w join kitchens k on k.id = w.kitchen_id where w.event_id = p_event
$$;

-- "This window prints Printer 2". From a window that is open elsewhere: with a PIN, as above.
create or replace function ss_printer_take(p_kitchen uuid, p_device text, p_label text default null, p_printer text default null, p_pin text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare w printer_windows; v_ev uuid;
begin
  select event_id into v_ev from kitchens where id = p_kitchen and is_active and station_no is not null;
  if v_ev is null or nullif(btrim(coalesce(p_device, '')), '') is null then return jsonb_build_object('ok', false, 'reason', 'BAD_REQUEST'); end if;
  select * into w from printer_windows where kitchen_id = p_kitchen for update;
  if w.device is not null and w.device <> p_device and w.seen_at > now() - interval '20 seconds' then
    if nullif(btrim(coalesce(p_pin, '')), '') is null then
      return jsonb_build_object('ok', false, 'reason', 'PIN', 'label', w.label);
    end if;
    if not exists (select 1 from supervisors s where s.event_id = v_ev and s.pin = btrim(p_pin) and s.is_active)
       and not exists (select 1 from admins a where a.pin = btrim(p_pin) and a.is_active) then
      return jsonb_build_object('ok', false, 'reason', 'BAD_PIN', 'label', w.label);
    end if;
  end if;
  -- one window prints on one printer: it lets go of any other
  delete from printer_windows where event_id = v_ev and device = p_device and kitchen_id <> p_kitchen;
  insert into printer_windows (kitchen_id, event_id, device, label, printer) values (p_kitchen, v_ev, p_device, left(p_label, 60), left(p_printer, 80))
  on conflict (kitchen_id) do update
     set device = excluded.device, label = excluded.label, printer = excluded.printer, taken_at = now(), seen_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function ss_printer_release(p_kitchen uuid, p_device text)
returns void language sql security definer set search_path = public as $$
  delete from printer_windows where kitchen_id = p_kitchen and device = p_device
$$;

-- The window asks for its printer's slips; each is handed out once.
-- {"mine": false} = another window has this printer now, or it was removed.
create or replace function ss_printer_claim(p_kitchen uuid, p_device text, p_limit int default 5)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  update printer_windows set seen_at = now() where kitchen_id = p_kitchen and device = p_device and seen_at < now() - interval '3 seconds';
  if not exists (select 1 from printer_windows where kitchen_id = p_kitchen and device = p_device) then
    return jsonb_build_object('mine', false, 'kots', '[]'::jsonb);
  end if;
  with picked as (
    select k.id from kots k
     where k.kitchen_id = p_kitchen and k.print_status = 'station' and k.status = 'open' and k.kind in ('order', 'test')
     order by k.created_at, k.kot_no
     limit greatest(1, least(coalesce(p_limit, 5), 30))
     for update skip locked
  ), upd as (
    update kots k set print_status = 'desk', printed_at = now(), print_claimed_by = p_device, print_claimed_at = now(), last_error = null
      from picked where k.id = picked.id
    returning k.*
  )
  select coalesce(jsonb_agg(to_jsonb(u) order by u.created_at, u.kot_no), '[]'::jsonb) into v from upd u;
  return jsonb_build_object('mine', true, 'kots', v);
end $$;

-- ---------------------------------------------------------------------
-- 7c. Virtual printers (tests, training): like Maestro's, for all printers of the event at once
-- ---------------------------------------------------------------------
create or replace function kots_station_virtual() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kitchen_id is null or new.print_status not in ('queued', 'failed', 'station') then return new; end if;
  if tg_op = 'UPDATE' and new.print_status is not distinct from old.print_status then return new; end if;
  if not exists (select 1 from events e where e.id = new.event_id and ss_stations_virtual(e.stations)) then return new; end if;
  new.print_status := 'printed';
  new.printed_at := now();
  new.print_claimed_by := 'virtual';
  new.print_claimed_at := now();
  new.last_error := null;
  return new;
end $$;
drop trigger if exists kots_station_virtual on kots;
create trigger kots_station_virtual before insert or update of print_status on kots
  for each row execute function kots_station_virtual();

-- Switch the event to virtual printers and back. On: what was still waiting to print comes out there too.
create or replace function ss_virtual_printers(p_event uuid, p_on boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  update events set stations = case when p_on then stations || '{"virtual": true}'::jsonb else stations - 'virtual' end
   where id = p_event and ss_stations_on(stations)
  returning stations into v;
  if v is null then return null; end if;
  if p_on then
    update kots set print_status = 'printed', printed_at = now(), print_claimed_by = 'virtual', print_claimed_at = now(), last_error = null
     where event_id = p_event and kitchen_id is not null and status = 'open' and print_status in ('queued', 'failed', 'station');
  end if;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- 8. Cancel some dishes: the same functions as 2026-12-01_item_cancel.sql; a KOT that
--    printed by itself counts as "a waiter has it" (captains ask the desk; guests can still cancel)
-- ---------------------------------------------------------------------
create or replace function ss_order_lines(p_order_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  o       orders;
  v_multi boolean;
  v_lines jsonb;
begin
  select * into o from orders where id = p_order_id;
  if o.id is null then return jsonb_build_object('ok', false, 'reason', 'NO_ORDER'); end if;
  select coalesce(ev.multi_kitchen, false) or coalesce(ev.maestro, false) into v_multi
    from events ev where ev.id = o.event_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'name', x.name, 'veg', x.is_veg, 'note', x.note,
           'qty', coalesce(x.quantity, 0), 'cancelled', coalesce(x.cancelled_qty, 0),
           'kot_id', k.id, 'kot_no', k.kot_no, 'kot_status', k.status,
           'kot_waiter', k.waiter_label, 'kot_has_waiter', k.waiter_id is not null or k.auto_at is not null)
           order by x.created_at, x.name, x.id), '[]'::jsonb)
    into v_lines
    from (select oi.*, coalesce(mi.name, 'Item') as name, mi.is_veg, ss_item_kot(oi.id) as kid
            from order_items oi left join menu_items mi on mi.id = oi.menu_item_id
           where oi.order_id = p_order_id) x
    left join kots k on k.id = x.kid;

  return jsonb_build_object('ok', true, 'status', o.status, 'captain_id', o.captain_id,
    'has_waiter', o.waiter_id is not null, 'not_here', coalesce(v_multi, false), 'lines', v_lines);
end $$;

create or replace function ss_cancel_items(p_order_id uuid, p_lines jsonb, p_by text default 'guest', p_captain_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o        orders;
  it       order_items;
  k        kots;
  v_by     text := case when lower(btrim(coalesce(p_by, ''))) = 'captain' then 'captain' else 'guest' end;
  v_who    text;
  v_cap    text;
  v_off    boolean;
  r        record;
  e        record;
  p        jsonb;
  v_n      int;
  v_kot    uuid;
  v_name   text;
  v_label  text;
  v_plan   jsonb := '[]'::jsonb;
  v_block  jsonb := '[]'::jsonb;
  v_total  int := 0;
  v_live   int;
  v_items  jsonb;
  v_new    jsonb;
  v_gone   jsonb;
  v_rec    jsonb;
  v_need   int;
  v_q      int;
  v_take   int;
  v_pass   int;
  v_slips  int := 0;
begin
  if p_order_id is null or p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    return jsonb_build_object('ok', false, 'reason', 'BAD_REQUEST');
  end if;

  -- one change at a time on this order (two tablets, the desk)
  select * into o from orders where id = p_order_id for update;
  if o.id is null then return jsonb_build_object('ok', false, 'reason', 'NO_ORDER'); end if;
  if o.status = 'cancelled' then return jsonb_build_object('ok', false, 'reason', 'CANCELLED'); end if;
  if o.status = 'delivered' then return jsonb_build_object('ok', false, 'reason', 'DELIVERED'); end if;
  select coalesce(ev.multi_kitchen, false) or coalesce(ev.maestro, false) into v_off from events ev where ev.id = o.event_id;
  if coalesce(v_off, false) then return jsonb_build_object('ok', false, 'reason', 'NOT_HERE'); end if;

  select cp.name into v_cap from captains cp where cp.id = o.captain_id;
  if v_by = 'captain' then
    if o.captain_id is distinct from p_captain_id then
      return jsonb_build_object('ok', false, 'reason', 'NOT_YOURS', 'captain', v_cap);
    end if;
    v_who := btrim('Captain ' || coalesce(v_cap, ''));
  else
    v_who := 'Guest';
  end if;

  -- the dishes asked for (the same dish twice in the list counts once, added up)
  for r in
    select x->>'id' as id, sum(case when x->>'qty' ~ '^\s*\d+\s*$' then (x->>'qty')::int else 0 end)::int as qty,
           max(case when x->>'have' ~ '^\s*\d+\s*$' then (x->>'have')::int end) as have
      from jsonb_array_elements(p_lines) x
     where coalesce(x->>'id', '') ~* '^[0-9a-f-]{36}$'
     group by x->>'id'
  loop
    select * into it from order_items where id = r.id::uuid and order_id = o.id for update;
    if it.id is null then return jsonb_build_object('ok', false, 'reason', 'BAD_REQUEST'); end if;
    -- "have": what the tablet showed. Changed since (another tablet, the desk, or this
    -- same request sent again after a lost answer): nothing is done, the tablet looks again.
    if r.have is not null and r.have <> coalesce(it.quantity, 0) then
      select coalesce(mi.name, 'Item') into v_name from menu_items mi where mi.id = it.menu_item_id;
      v_block := v_block || jsonb_build_array(jsonb_build_object('name', coalesce(v_name, 'Item'), 'why', 'CHANGED'));
      continue;
    end if;
    v_n := least(r.qty, coalesce(it.quantity, 0));
    if v_n <= 0 then continue; end if;

    select coalesce(mi.name, 'Item'),
           coalesce(mi.name, '') || case when coalesce(mi.is_live_counter, false) then ' [LIVE]' else '' end
      into v_name, v_label
      from menu_items mi where mi.id = it.menu_item_id;
    v_name := coalesce(v_name, 'Item');

    v_kot := ss_item_kot(it.id);
    k := null;
    if v_kot is not null then select * into k from kots where id = v_kot for update; end if;

    if k.id is not null then
      if k.status = 'delivered' then
        v_block := v_block || jsonb_build_array(jsonb_build_object('name', v_name, 'why', 'SERVED'));
      elsif k.status <> 'open' then
        v_block := v_block || jsonb_build_array(jsonb_build_object('name', v_name, 'why', 'GONE'));
      elsif v_by = 'captain' and (k.waiter_id is not null or k.auto_at is not null) then
        v_block := v_block || jsonb_build_array(jsonb_build_object('name', v_name, 'why', 'WAITER', 'waiter', k.waiter_label));
      end if;
    elsif v_by = 'captain' and (o.waiter_id is not null or o.status not in ('pending', 'placed')) then
      v_block := v_block || jsonb_build_array(jsonb_build_object('name', v_name, 'why', 'WAITER'));
    end if;

    v_plan := v_plan || jsonb_build_array(jsonb_build_object(
      'item', it.id, 'n', v_n, 'kot', k.id, 'name', v_name, 'label', v_label, 'note', it.note));
    v_total := v_total + v_n;
  end loop;

  if jsonb_array_length(v_block) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'BLOCKED', 'items', v_block);
  end if;
  if v_total = 0 then return jsonb_build_object('ok', false, 'reason', 'NOTHING'); end if;

  -- the dishes
  for p in select value from jsonb_array_elements(v_plan) loop
    update order_items
       set quantity = quantity - (p->>'n')::int,
           cancelled_qty = coalesce(cancelled_qty, 0) + (p->>'n')::int,
           cancelled_at = now(), cancelled_by = v_who
     where id = (p->>'item')::uuid;
  end loop;

  -- nothing left: the whole order is cancelled, exactly as "Cancel Order"
  -- (its open KOTs are cancelled and kitchens that printed one get a CANCEL slip)
  select coalesce(sum(quantity), 0) into v_live from order_items where order_id = o.id;
  if v_live = 0 then
    update orders
       set status = 'cancelled',
           cancel_reason = case
             when v_by = 'captain' then 'Cancelled by captain ' || coalesce(v_cap, '')
             when o.waiter_id is not null or o.status = 'in_progress' then 'Cancelled by guest (waiter was on the way)'
             else 'Cancelled by guest' end
     where id = o.id;
    return jsonb_build_object('ok', true, 'cancelled', v_total, 'order_cancelled', true, 'slips', 0);
  end if;

  -- each KOT keeps only what is still coming
  for v_kot in
    select distinct (x->>'kot')::uuid from jsonb_array_elements(v_plan) x where nullif(x->>'kot', '') is not null
  loop
    select * into k from kots where id = v_kot;
    v_items := coalesce(k.items, '[]'::jsonb);
    v_gone  := '[]'::jsonb;
    for p in select x from jsonb_array_elements(v_plan) x where x->>'kot' = v_kot::text loop
      v_need := (p->>'n')::int;
      -- the KOT's line for this dish: same name and note first, then same name
      for v_pass in 1 .. 2 loop
        exit when v_need <= 0;
        v_new := '[]'::jsonb;
        for e in select t.value as v from jsonb_array_elements(v_items) with ordinality as t(value, i) order by t.i loop
          v_q := case when (e.v->>'qty') ~ '^\s*\d+\s*$' then (e.v->>'qty')::int else 1 end;
          if v_need > 0 and e.v->>'name' = p->>'label'
             and (v_pass = 2 or (e.v->>'note') is not distinct from (p->>'note')) then
            v_take := least(v_need, v_q);
            v_need := v_need - v_take;
            v_gone := v_gone || jsonb_build_array(e.v || jsonb_build_object('qty', v_take));
            if v_q - v_take > 0 then
              v_new := v_new || jsonb_build_array(e.v || jsonb_build_object('qty', v_q - v_take));
            end if;
          else
            v_new := v_new || jsonb_build_array(e.v);
          end if;
        end loop;
        v_items := v_new;
      end loop;
      -- not on the KOT under this name (renamed since): still on the CANCEL slip
      if v_need > 0 then
        v_gone := v_gone || jsonb_build_array(jsonb_build_object('name', p->>'label', 'qty', v_need, 'note', p->'note'));
      end if;
    end loop;

    select coalesce(jsonb_agg(g || jsonb_build_object('by', v_who, 'at', now())), '[]'::jsonb) into v_rec
      from jsonb_array_elements(v_gone) g;

    if jsonb_array_length(v_items) = 0 then
      -- every dish of this KOT: the KOT is cancelled (as "Cancel this KOT")
      update kots set cancelled_items = coalesce(cancelled_items, '[]'::jsonb) || v_rec where id = v_kot;
      perform ss_kot_cancel(v_kot);
      if k.print_status in ('printing', 'printed') and k.kitchen_id is not null then v_slips := v_slips + 1; end if;
    else
      -- already printed in a kitchen: a CANCEL slip there for just these dishes
      if k.print_status in ('printing', 'printed') and k.kitchen_id is not null then
        insert into kots (event_id, order_id, kitchen_id, kind, kot_no, table_number, captain_name, kitchen_name,
                          items, category_id, category_name, waiter_label, status, is_partial)
        values (k.event_id, k.order_id, k.kitchen_id, 'cancel', k.kot_no, k.table_number, k.captain_name, k.kitchen_name,
                v_gone, k.category_id, k.category_name, k.waiter_label, 'cancelled', true);
        v_slips := v_slips + 1;
      end if;
      -- not printed yet: it prints without them; printed: a reprint is right
      update kots set items = v_items, cancelled_items = coalesce(cancelled_items, '[]'::jsonb) || v_rec
       where id = v_kot;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'cancelled', v_total, 'order_cancelled', false, 'slips', v_slips);
end $$;

grant execute on function ss_stations_on(jsonb)                               to anon, authenticated;
grant execute on function ss_station_cfg(jsonb, int)                          to anon, authenticated;
grant execute on function ss_prints(jsonb, text, text)                        to anon, authenticated;
grant execute on function ss_kot_assign(uuid, uuid, text, boolean)            to anon, authenticated;
grant execute on function ss_kot_reprint(uuid, text)                          to anon, authenticated;
grant execute on function ss_kot_move(uuid, int, text)                        to anon, authenticated;
grant execute on function ss_station_desks(uuid)                              to anon, authenticated;
grant execute on function ss_station_take(uuid, int, text, text, text)        to anon, authenticated;
grant execute on function ss_station_release(uuid, int, text)                 to anon, authenticated;
grant execute on function ss_station_claim(uuid, text, int)                   to anon, authenticated;
grant execute on function ss_station_unclaim(uuid, text, uuid[])              to anon, authenticated;
grant execute on function ss_stations_virtual(jsonb)                          to anon, authenticated;
grant execute on function ss_virtual_printers(uuid, boolean)                  to anon, authenticated;
grant execute on function ss_printer_windows(uuid)                            to anon, authenticated;
grant execute on function ss_printer_take(uuid, text, text, text, text)       to anon, authenticated;
grant execute on function ss_printer_release(uuid, text)                      to anon, authenticated;
grant execute on function ss_printer_claim(uuid, text, int)                   to anon, authenticated;
grant execute on function ss_order_lines(uuid)                                to anon, authenticated;
grant execute on function ss_cancel_items(uuid, jsonb, text, uuid)            to anon, authenticated;

notify pgrst, 'reload schema';

-- Check (the result the SQL Editor shows)
select 'Operating stations' as change,
       case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'events' and column_name = 'stations')
             and position('ss_station_pick' in pg_get_functiondef('ss_cat_kots'::regproc)) > 0
             and to_regprocedure('ss_kot_assign(uuid, uuid, text, boolean)') is not null
             and to_regprocedure('ss_kot_assign(uuid, uuid)') is null
             and to_regprocedure('ss_station_claim(uuid, text, int)') is not null
             and to_regprocedure('ss_printer_claim(uuid, text, int)') is not null
             and to_regprocedure('ss_virtual_printers(uuid, boolean)') is not null
            then 'OK' else 'NOT APPLIED' end as status;
