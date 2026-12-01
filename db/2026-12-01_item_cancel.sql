-- =====================================================================
-- Cancel some dishes of an order, not only the whole order
-- (Guest Self-Service and Captain Service events; Maestro and captain
-- multi-kitchen events keep their own cancel / Void).
--
-- Additive and safe to run twice. Run it in the Supabase SQL Editor; the
-- Offline Kit applies the same file on the event laptop at Prepare Event.
-- The app works before and after it is run: until it is run, Track and
-- My Orders offer only "cancel the whole order", as before.
--
-- What it adds
--   order_items.cancelled_qty / cancelled_at / cancelled_by
--       quantity is what is still coming; cancelled_qty what was cancelled
--       (ordered = quantity + cancelled_qty). Every screen and report that
--       reads quantity therefore counts only what is still coming.
--   kots.cancelled_items   what was cancelled from this KOT (the desk card)
--   kots.is_partial        a CANCEL slip for some dishes of a KOT, not all
--
--   ss_order_lines(order)  the dishes of an order with their KOT, for the
--                          "which dishes?" screen on the guest / captain tablet
--   ss_cancel_items(order, [{id, qty, have}], 'guest' | 'captain', captain_id)
--       cancels those dishes, all or nothing. Rules (the same as for a whole
--       order, applied dish by dish):
--         guest   - any dish whose KOT has not been delivered (a waiter may
--                   already be on the way: the tablet says so)
--         captain - only the captain who took the order, and only dishes
--                   whose KOT has no waiter yet (no KOTs: no waiter on the
--                   order yet)
--       Its KOT then carries only what is still coming:
--         not printed yet   - the KOT just loses the dish (prints without it)
--         printed in a kitchen - a CANCEL slip for just those dishes prints
--                             on that kitchen's printer
--         every dish of the KOT cancelled - the KOT is cancelled, as with
--                             "Cancel this KOT" at the desk
--         every dish of the order cancelled - the order is cancelled, as with
--                             "Cancel Order" (its KOTs and slips follow)
--
--   ss_kot_cancel (desk "Cancel this KOT") now also marks that KOT's dishes
--   as cancelled, so Track, My Orders and the reports agree with the desk.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
alter table order_items add column if not exists cancelled_qty int not null default 0;
alter table order_items add column if not exists cancelled_at  timestamptz;
alter table order_items add column if not exists cancelled_by  text;          -- Guest | Captain <name> | Desk
alter table kots        add column if not exists cancelled_items jsonb not null default '[]'::jsonb;  -- [{name, qty, note, by, at}]
alter table kots        add column if not exists is_partial      boolean not null default false;

-- A dish cancelled in full keeps its line with quantity 0. A "quantity must
-- be 1 or more" rule, if the table has one, would refuse that: it is
-- replaced by "not below 0".
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.order_items'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ~* 'quantity'
              and conname <> 'order_items_qty_not_negative'
  loop
    execute format('alter table public.order_items drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.order_items'::regclass and conname = 'order_items_qty_not_negative') then
    alter table public.order_items
      add constraint order_items_qty_not_negative check (quantity >= 0 and cancelled_qty >= 0) not valid;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. The KOT a dish of an order went into (null: the order has no KOTs)
--    Same grouping as ss_cat_kots (course or category), checked against the
--    dishes the KOT lists, so a menu changed since the order still finds it.
-- ---------------------------------------------------------------------
create or replace function ss_item_kot(p_item uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_order uuid;
  v_label text;
  v_cat   uuid;
  v_grp   text;
  v_id    uuid;
begin
  select oi.order_id,
         coalesce(mi.name, '') || case when coalesce(mi.is_live_counter, false) then ' [LIVE]' else '' end,
         case when coalesce(e.kot_per_course, false) and nullif(btrim(mi.course), '') is not null
              then null else mi.category_id end,
         case when coalesce(e.kot_per_course, false) and nullif(btrim(mi.course), '') is not null
              then btrim(mi.course) else coalesce(nullif(btrim(c.name), ''), 'Other') end
    into v_order, v_label, v_cat, v_grp
    from order_items oi
    join orders o  on o.id = oi.order_id
    join events e  on e.id = o.event_id
    left join menu_items mi      on mi.id = oi.menu_item_id
    left join menu_categories c  on c.id = mi.category_id
   where oi.id = p_item;
  if v_order is null then return null; end if;

  -- its course / category KOT, listing the dish
  select k.id into v_id from kots k
   where k.order_id = v_order and k.kind = 'order'
     and k.category_id is not distinct from v_cat and (v_cat is not null or k.category_name = v_grp)
     and exists (select 1 from jsonb_array_elements(coalesce(k.items, '[]'::jsonb)) x where x->>'name' = v_label)
   order by k.created_at limit 1;
  if v_id is not null then return v_id; end if;

  -- the dish's course / category was changed since: the KOT that lists it
  select k.id into v_id from kots k
   where k.order_id = v_order and k.kind = 'order'
     and exists (select 1 from jsonb_array_elements(coalesce(k.items, '[]'::jsonb)) x where x->>'name' = v_label)
   order by k.created_at limit 1;
  if v_id is not null then return v_id; end if;

  -- the dish was renamed since (or is already off its KOT): its course / category KOT
  select k.id into v_id from kots k
   where k.order_id = v_order and k.kind = 'order'
     and k.category_id is not distinct from v_cat and (v_cat is not null or k.category_name = v_grp)
   order by k.created_at limit 1;
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- 3. The dishes of an order, for the "which dishes?" screen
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
           'kot_waiter', k.waiter_label, 'kot_has_waiter', k.waiter_id is not null)
           order by x.created_at, x.name, x.id), '[]'::jsonb)
    into v_lines
    from (select oi.*, coalesce(mi.name, 'Item') as name, mi.is_veg, ss_item_kot(oi.id) as kid
            from order_items oi left join menu_items mi on mi.id = oi.menu_item_id
           where oi.order_id = p_order_id) x
    left join kots k on k.id = x.kid;

  return jsonb_build_object('ok', true, 'status', o.status, 'captain_id', o.captain_id,
    'has_waiter', o.waiter_id is not null, 'not_here', coalesce(v_multi, false), 'lines', v_lines);
end $$;

-- ---------------------------------------------------------------------
-- 4. "Cancel KOT" at the desk: as before, and its dishes are marked cancelled
-- ---------------------------------------------------------------------
create or replace function ss_kot_cancel(p_kot_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare k kots;
begin
  select * into k from kots where id = p_kot_id and status = 'open';
  if k.id is null then return; end if;
  -- already printed on a kitchen printer: a CANCEL slip there
  if k.print_status in ('printing', 'printed') and k.kitchen_id is not null then
    insert into kots (event_id, order_id, kitchen_id, kind, kot_no, table_number, captain_name, kitchen_name,
                      items, category_id, category_name, waiter_label, status)
    values (k.event_id, k.order_id, k.kitchen_id, 'cancel', k.kot_no, k.table_number, k.captain_name, k.kitchen_name,
            k.items, k.category_id, k.category_name, k.waiter_label, 'cancelled');
  end if;
  update kots set status = 'cancelled', cancelled_at = now(),
                  print_status = case when print_status in ('held', 'queued', 'failed') then 'skipped' else print_status end
   where id = p_kot_id;
  -- its dishes: no longer coming (Track, My Orders, the reports)
  if k.order_id is not null then
    update order_items oi
       set cancelled_qty = coalesce(oi.cancelled_qty, 0) + oi.quantity, quantity = 0,
           cancelled_at = now(), cancelled_by = 'Desk'
     where oi.order_id = k.order_id and oi.quantity > 0 and ss_item_kot(oi.id) = p_kot_id;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 5. Cancel some dishes (all or nothing)
--    p_lines: [{"id": "<order_items.id>", "qty": 1, "have": 3}]   (have: the quantity the
--             tablet showed - optional; when given and no longer right, nothing is done)
--    Answer: {ok:true, cancelled:n, order_cancelled:bool, slips:n}
--          | {ok:false, reason:'BLOCKED', items:[{name, why: SERVED|WAITER|GONE|CHANGED, waiter}]}
--          | {ok:false, reason:'CANCELLED'|'DELIVERED'|'NOT_YOURS'|'NOT_HERE'|'NOTHING'|'NO_ORDER'|'BAD_REQUEST'}
-- ---------------------------------------------------------------------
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
      elsif v_by = 'captain' and k.waiter_id is not null then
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

grant execute on function ss_item_kot(uuid)                       to anon, authenticated;
grant execute on function ss_order_lines(uuid)                    to anon, authenticated;
grant execute on function ss_kot_cancel(uuid)                     to anon, authenticated;
grant execute on function ss_cancel_items(uuid, jsonb, text, uuid) to anon, authenticated;

notify pgrst, 'reload schema';

-- Check (the result the SQL Editor shows)
select 'Cancel some dishes' as change,
       case when exists (select 1 from pg_proc where proname = 'ss_cancel_items')
             and exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'order_items' and column_name = 'cancelled_qty')
             and exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'kots' and column_name = 'is_partial')
            then 'OK' else 'NOT APPLIED' end as status;
