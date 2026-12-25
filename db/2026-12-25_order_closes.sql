-- =====================================================================
-- An order closes when its last KOT is delivered, also when two tablets
-- tap Delivered at the same moment.
--
-- Why: with one tablet beside each printer, the KOTs of one order are
-- marked Delivered on different tablets. When the last two were saved at
-- the same moment, each saw the other one still open, so nobody closed the
-- order: it stayed "Waiter On The Way" and counted in the table's order
-- limit until the desk cancelled it. Now the order is locked first, so the
-- second one waits a moment and sees the first one delivered.
--
-- Only the function behind the kots_sync_order trigger and ss_kot_deliver
-- are replaced; their rules are the same. Delivered locks the order before
-- the KOT, as cancelling an order does, so the two never wait for each other.
-- The last part closes orders that already got stuck.
-- Safe to run twice. Run it in the Supabase SQL Editor; the Offline Kit
-- applies the same file on the event laptop at Prepare Event.
-- Goes after 2026-12-25_kot_speed.sql (v2.29.1), whose KOT number functions stay as they are.
-- =====================================================================

create or replace function mk_sync_order_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_open int; v_done int;
begin
  if new.order_id is null or new.kind <> 'order' then return new; end if;
  -- one KOT of an order at a time; the count below then sees what the others saved
  perform 1 from orders where id = new.order_id for no key update;
  select count(*) filter (where status = 'open'),
         count(*) filter (where status = 'delivered')
    into v_open, v_done
    from kots where order_id = new.order_id and kind = 'order';

  if v_open = 0 and v_done > 0 then
    update orders set status = 'delivered', delivered_at = coalesce(delivered_at, now())
     where id = new.order_id and status not in ('delivered', 'cancelled');
  elsif v_open > 0 then
    update orders set status = 'pending', delivered_at = null
     where id = new.order_id and status = 'delivered';
  end if;
  return new;
end $$;

create or replace function ss_kot_deliver(p_kot_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform 1 from orders where id = (select order_id from kots where id = p_kot_id) for no key update;
  update kots set status = 'delivered', delivered_at = now(), delivered_by = waiter_id,
                  delivered_by_name = waiter_label
   where id = p_kot_id and status = 'open';
end $$;

-- Orders already stuck this way: every KOT delivered (or cancelled), the order still open
update orders o
   set status = 'delivered',
       delivered_at = coalesce(o.delivered_at, (select max(k.delivered_at) from kots k where k.order_id = o.id and k.kind = 'order'))
 where o.status in ('pending', 'placed', 'in_progress')
   and exists (select 1 from kots k where k.order_id = o.id and k.kind = 'order' and k.status = 'delivered')
   and not exists (select 1 from kots k where k.order_id = o.id and k.kind = 'order' and k.status = 'open');

-- Check (the result the SQL Editor shows): this file and v2.29.1's
select 'Orders close (v2.29.2)' as change,
       case when (select prosrc from pg_proc where proname = 'ss_kot_deliver') like '%for no key update%'
             and (select prosrc from pg_proc where proname = 'mk_sync_order_status') like '%for no key update%'
            then 'OK' else 'NOT APPLIED' end as status
union all
select 'KOT speed (v2.29.1)',
       case when (select prosrc from pg_proc where proname = 'ss_kot_no') like '%if not exists%' then 'OK' else 'RUN 2026-12-25_kot_speed.sql TOO' end;
