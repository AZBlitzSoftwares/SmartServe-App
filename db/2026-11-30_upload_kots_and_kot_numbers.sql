-- =====================================================================
-- Two fixes found after the laptop events of 26, 27 and 29 Nov 2026.
--
-- 1. Upload to Cloud made extra "New · to assign" KOTs in the cloud.
--    The laptop uploads an order's dishes and then its own KOTs. The cloud's
--    KOT trigger (ss_cat_kots) fired on those dishes and made one more KOT per
--    order and course / category, although the laptop had already served the
--    order (29 Nov: 764 extra KOTs, 27 Nov: 654, 26 Nov: 228).
--    Now ss_cat_kots makes no KOT
--      * when the dishes come from Upload to Cloud (the Offline Kit sends the
--        header x-ss-upload: 1 from this release on), and
--      * for an order that is already delivered or cancelled (this also covers
--        an upload from an older kit at the end of the event).
--    Guest, captain and desk orders are not affected.
--
-- 2. KOT numbers from 1000 on lost their last digit: lpad(1023, 3) = '102'.
--    On 29 Nov, CH-1010 to CH-1019 all printed as CH-101. Numbers now keep
--    every digit: CH-999, CH-1000 ... CH-10000 ... CH-99999 and beyond
--    (001 to 999 look the same as before). Same fix for multi-kitchen
--    (mk_place_order) and Smart Serve Maestro (ms_fire) KOT numbers.
--
-- Safe to run twice. Run it in the Supabase SQL Editor; the Offline Kit
-- applies it on the laptop at Prepare Event (after 2026-10-30_kot_codes*.sql).
-- =====================================================================

create or replace function ss_kot_no(p_event uuid, p_name text)
returns text language plpgsql security definer set search_path = public as $$
declare v_code text; v_seq int;
begin
  insert into kot_series (event_id, seq) values (p_event, ss_kot_floor(p_event))
  on conflict (event_id) do nothing;
  v_code := ss_kot_code(p_event, p_name);
  update kot_series
     set seq = (case when seq = 0 then ss_kot_floor(p_event) else seq end) + 1, updated_at = now()
   where event_id = p_event returning seq into v_seq;
  -- every digit is kept: lpad() alone cuts 1000 down to '100'
  return v_code || '-' || lpad(v_seq::text, greatest(3, length(v_seq::text)), '0');
end $$;

-- Same as 2026-10-30_kot_codes.sql, plus the two "no KOT" rules above.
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
begin
  -- Upload to Cloud (Offline Kit): the laptop's own KOTs follow these dishes.
  begin
    v_upload := current_setting('request.headers', true)::json ->> 'x-ss-upload';
  exception when others then
    v_upload := null;
  end;
  if v_upload = '1' then return null; end if;

  for r in
    select g.order_id, g.event_id, g.grp_cat as category_id, g.grp_name as cat_name,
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
                    then array_position(e.courses, btrim(mi.course)) end as course_pos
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
     group by g.order_id, g.event_id, g.grp_cat, g.grp_name
     order by g.order_id, min(g.course_pos) nulls last, min(g.cat_sort) nulls last
  loop
    -- dishes added to an order whose KOT for this course / category has no waiter yet: same KOT
    v_id := null;
    update kots set items = items || r.items
     where order_id = r.order_id and kind = 'order' and status = 'open' and print_status = 'held'
       and category_id is not distinct from r.category_id
       and (r.category_id is not null or category_name = r.cat_name)
     returning id into v_id;
    if v_id is not null then continue; end if;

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

    select t.table_number into v_tn from orders o join tables t on t.id = o.table_id where o.id = r.order_id;
    select cp.name into v_cap from orders o join captains cp on cp.id = o.captain_id where o.id = r.order_id;

    insert into kots (event_id, order_id, kitchen_id, kind, kot_no, table_number, captain_name, kitchen_name,
                      items, category_id, category_name, print_status, status)
    values (r.event_id, r.order_id, v_kit, 'order', v_no, v_tn, v_cap, r.cat_name,
            r.items, r.category_id, r.cat_name, 'held', 'open');
  end loop;
  return null;
end $$;

drop trigger if exists order_items_cat_kots on order_items;
create trigger order_items_cat_kots after insert on order_items
  referencing new table as new_rows
  for each statement execute function ss_cat_kots();

grant execute on function ss_kot_no(uuid, text) to anon, authenticated;

-- Multi-kitchen and Smart Serve Maestro KOT numbers (K-1000, IN-B 1000): the same
-- digit fix. Each function below is its latest version, unchanged apart from lpad.

-- mk_place_order: as in 2026-10-07_multikitchen.sql
create or replace function mk_place_order(
  p_event_id uuid, p_table_number int, p_captain_id uuid, p_chairs int[], p_items jsonb,
  p_client_ref text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_table_id   uuid;
  v_order_id   uuid;
  v_captain    text;
  v_default    uuid;
  v_prefix     text;
  v_kname      text;
  v_seq        int;
  v_no         text;
  v_items      jsonb;
  v_out        jsonb := '[]'::jsonb;
  r            record;
begin
  if nullif(btrim(coalesce(p_client_ref, '')), '') is not null then
    select id into v_order_id from orders where client_ref = p_client_ref;
    if v_order_id is not null then
      return jsonb_build_object('order_id', v_order_id, 'duplicate', true, 'kots',
        coalesce((select jsonb_agg(jsonb_build_object('kitchen', k.kitchen_name, 'kot_no', k.kot_no,
                                                      'kitchen_id', k.kitchen_id) order by k.created_at)
                    from kots k where k.order_id = v_order_id and k.kind = 'order'), '[]'::jsonb));
    end if;
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'EMPTY_ORDER: the cart is empty';
  end if;
  if p_chairs is null or cardinality(p_chairs) = 0 then
    raise exception 'NO_CHAIRS: select at least one chair';
  end if;
  if not exists (select 1 from kitchens where event_id = p_event_id and is_active) then
    raise exception 'NO_KITCHENS: no kitchens are set up for this event';
  end if;

  -- default kitchen for dishes whose category has no kitchen
  select id into v_default from kitchens
   where event_id = p_event_id and is_active
   order by is_default desc, sort_order, created_at limit 1;

  select id into v_table_id from tables
   where event_id = p_event_id and table_number = p_table_number limit 1;
  if v_table_id is null then
    insert into tables (event_id, table_number, is_active)
    values (p_event_id, p_table_number, true) returning id into v_table_id;
  end if;

  select name into v_captain from captains where id = p_captain_id;

  insert into orders (event_id, table_id, status, captain_id, chairs, client_ref)
  values (p_event_id, v_table_id, 'pending', p_captain_id,
          (select array_agg(distinct c order by c) from unnest(p_chairs) c),
          nullif(btrim(coalesce(p_client_ref, '')), ''))
  returning id into v_order_id;

  insert into order_items (order_id, menu_item_id, quantity, note)
  select v_order_id, (x->>'menu_item_id')::uuid, greatest(1, coalesce((x->>'quantity')::int, 1)),
         nullif(btrim(coalesce(x->>'note', '')), '')
    from jsonb_array_elements(p_items) x;

  for r in
    select coalesce(k_item.id, k_cat.id, v_default) as kitchen_id,
           jsonb_agg(jsonb_build_object('name', mi.name, 'qty', oi.quantity,
                                        'note', oi.note, 'veg', mi.is_veg)
                     order by mc.sort_order nulls last, mi.name) as items
      from order_items oi
      join menu_items mi on mi.id = oi.menu_item_id
      left join menu_categories mc on mc.id = mi.category_id
      left join kitchens k_item on k_item.id = mi.kitchen_id and k_item.is_active
      left join kitchens k_cat  on k_cat.id  = mc.kitchen_id and k_cat.is_active
     where oi.order_id = v_order_id
     group by 1
  loop
    update kitchens set kot_seq = kot_seq + 1
     where id = r.kitchen_id
     returning kot_seq, prefix, name into v_seq, v_prefix, v_kname;
    v_no := upper(coalesce(nullif(v_prefix, ''), 'K')) || '-' || lpad(v_seq::text, greatest(3, length(v_seq::text)), '0');

    insert into kots (event_id, order_id, kitchen_id, kind, kot_no, table_number, chairs,
                      captain_name, kitchen_name, items)
    values (p_event_id, v_order_id, r.kitchen_id, 'order', v_no, p_table_number,
            (select array_agg(distinct c order by c) from unnest(p_chairs) c),
            v_captain, v_kname, r.items);

    v_out := v_out || jsonb_build_object('kitchen', v_kname, 'kot_no', v_no, 'kitchen_id', r.kitchen_id);
  end loop;

  return jsonb_build_object('order_id', v_order_id, 'kots', v_out);
end $$;

-- ms_fire: as in 2026-10-13_maestro_v2.sql
create or replace function ms_fire(p_event_id uuid, p_table_number int, p_item_ids uuid[],
                                   p_captain_id uuid, p_client_ref text default null,
                                   p_remake boolean default false, p_per_item boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_firing  uuid;
  v_no      int;
  v_cap     text;
  v_prefix  text;
  v_kname   text;
  v_seq     int;
  v_kot_no  text;
  v_kot     uuid;
  v_bname   text;
  v_count   int;
  v_out     jsonb := '[]'::jsonb;
  v_ts      timestamptz;
  r         record;
begin
  if nullif(btrim(coalesce(p_client_ref, '')), '') is not null then
    select id into v_firing from ms_firings where client_ref = p_client_ref;
    if v_firing is not null then
      return jsonb_build_object('firing_id', v_firing, 'duplicate', true, 'kots',
        coalesce((select jsonb_agg(jsonb_build_object('kot_id', k.id, 'kot_no', k.kot_no, 'kitchen', k.kitchen_name,
                                                      'cover_no', k.cover_no, 'barker', k.barker) order by k.kot_no)
                    from kots k where k.firing_id = v_firing), '[]'::jsonb));
    end if;
  end if;

  -- one firing at a time per table, so firing numbers never clash
  perform pg_advisory_xact_lock(hashtext(p_event_id::text || ':' || p_table_number::text));

  select count(*) into v_count from ms_items
   where id = any(p_item_ids) and event_id = p_event_id and table_number = p_table_number and state = 'held';
  if v_count = 0 then
    raise exception 'NOTHING_TO_FIRE: these dishes were already sent or cancelled';
  end if;
  perform 1 from ms_items where id = any(p_item_ids) and state = 'held' for update;

  if not exists (select 1 from kitchens where event_id = p_event_id and is_active) then
    raise exception 'NO_KITCHENS: no kitchens are set up for this event';
  end if;

  select name into v_cap from captains where id = p_captain_id;
  select coalesce(max(firing_no), 0) + 1 into v_no
    from ms_firings where event_id = p_event_id and table_number = p_table_number;

  insert into ms_firings (event_id, table_number, firing_no, captain_id, captain_name, is_remake, client_ref)
  values (p_event_id, p_table_number, v_no, p_captain_id, v_cap, p_remake,
          nullif(btrim(coalesce(p_client_ref, '')), ''))
  returning id into v_firing;

  -- route again at firing time: set-up changes made since the hold count
  update ms_items i set kitchen_id = r2.kitchen_id, barker = r2.barker
    from (select i2.id, rt.kitchen_id, rt.barker
            from ms_items i2 cross join lateral ms_route(p_event_id, i2.menu_item_id) rt
           where i2.id = any(p_item_ids) and i2.state = 'held' and i2.menu_item_id is not null) r2
   where i.id = r2.id and r2.kitchen_id is not null;

  update ms_items set kitchen_id = (select id from kitchens where event_id = p_event_id and is_active
                                     order by is_default desc, sort_order, created_at limit 1),
                      barker = coalesce(barker, 'A')
   where id = any(p_item_ids) and state = 'held' and kitchen_id is null;

  for r in
    select i.cover_no, i.kitchen_id, coalesce(i.barker, 'A') as barker,
           array_agg(i.id) as ids,
           jsonb_agg(jsonb_build_object('item_id', i.id, 'name', i.name, 'qty', i.qty,
                                        'note', i.note, 'allergy', i.allergy, 'veg', i.veg, 'course', i.course)
                     order by array_position(ev.courses, i.course) nulls last, i.held_at, i.name) as items,
           string_agg(distinct i.course, ' + ') as course,
           min(i.held_at) as first_held
      from ms_items i
      join events ev on ev.id = i.event_id
     where i.id = any(p_item_ids) and i.state = 'held'
     group by i.cover_no, i.kitchen_id, coalesce(i.barker, 'A'), (case when p_per_item then i.id end)
     order by i.cover_no, min(array_position(ev.courses, i.course)) nulls last, min(i.held_at), i.kitchen_id
  loop
    if r.barker = 'B' then
      update kitchens set kot_seq_b = kot_seq_b + 1 where id = r.kitchen_id
        returning kot_seq_b, prefix, name into v_seq, v_prefix, v_kname;
    else
      update kitchens set kot_seq = kot_seq + 1 where id = r.kitchen_id
        returning kot_seq, prefix, name into v_seq, v_prefix, v_kname;
    end if;
    v_kot_no := upper(coalesce(nullif(v_prefix, ''), 'K')) || '-' || r.barker || ' ' || lpad(v_seq::text, greatest(3, length(v_seq::text)), '0');
    -- The time is taken after the kitchen's number is (the kitchen row stays locked until this
    -- firing commits), so KOT times follow the serial numbers even when captains fire at the
    -- same moment: the kitchen screen and the printer both go in serial order.
    v_ts := clock_timestamp();

    select b.name into v_bname from barkers b
     where b.kitchen_id = r.kitchen_id and b.side = r.barker and b.is_active
     order by b.created_at limit 1;

    insert into kots (event_id, kitchen_id, kind, kot_no, table_number, chairs, captain_name, kitchen_name,
                      items, cover_no, barker, barker_name, course, firing_id, firing_no, fired_at, created_at,
                      stage, is_remake, priority, guest_note, guest_allergy, vip_name)
    select p_event_id, r.kitchen_id, 'order', v_kot_no, p_table_number, array[r.cover_no], v_cap, v_kname,
           r.items, r.cover_no, r.barker, v_bname, r.course, v_firing, v_no, v_ts, v_ts,
           'new', p_remake, p_remake,
           nullif(btrim(coalesce(c.guest_note, '')), ''),
           nullif(btrim(coalesce(c.guest_allergy, '')), ''),
           case when g.id is not null
                then coalesce(nullif(btrim(coalesce(g.label, '')), '') || ' - ', '') || g.name end
      from (select 1) one
      left join ms_covers c on c.event_id = p_event_id and c.table_number = p_table_number and c.cover_no = r.cover_no
      left join ms_vip_guests g on g.id = c.vip_guest_id
    returning id into v_kot;

    update ms_items set state = 'fired', kot_id = v_kot, firing_id = v_firing, fired_at = v_ts
     where id = any(r.ids);

    v_out := v_out || jsonb_build_object('kot_id', v_kot, 'kot_no', v_kot_no, 'kitchen', v_kname,
                                         'cover_no', r.cover_no, 'barker', r.barker);
  end loop;

  return jsonb_build_object('firing_id', v_firing, 'firing_no', v_no, 'kots', v_out);
end $$;

grant execute on function mk_place_order(uuid, int, uuid, int[], jsonb, text) to anon, authenticated;
grant execute on function ms_fire(uuid, int, uuid[], uuid, text, boolean, boolean) to anon, authenticated;


notify pgrst, 'reload schema';

-- Check (the result the SQL Editor shows)
select 'Upload KOTs + KOT numbers from 1000' as change,
       case when position('x-ss-upload' in pg_get_functiondef('ss_cat_kots'::regproc)) > 0
             and position('greatest(3, length' in pg_get_functiondef('ss_kot_no(uuid, text)'::regprocedure)) > 0
             and position('greatest(3, length' in pg_get_functiondef('mk_place_order(uuid, int, uuid, int[], jsonb, text)'::regprocedure)) > 0
             and position('greatest(3, length' in pg_get_functiondef('ms_fire(uuid, int, uuid[], uuid, text, boolean, boolean)'::regprocedure)) > 0
            then 'OK' else 'NOT APPLIED' end as status;
