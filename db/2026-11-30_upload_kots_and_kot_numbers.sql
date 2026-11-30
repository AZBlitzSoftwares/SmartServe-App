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
--    every digit: CH-999, CH-1000, CH-1001 ... (001 to 999 look the same as before).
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

notify pgrst, 'reload schema';

-- Check (the result the SQL Editor shows)
select 'Upload KOTs + KOT numbers from 1000' as change,
       case when position('x-ss-upload' in pg_get_functiondef('ss_cat_kots'::regproc)) > 0
             and position('greatest(3, length' in pg_get_functiondef('ss_kot_no(uuid, text)'::regprocedure)) > 0
            then 'OK' else 'NOT APPLIED' end as status;
