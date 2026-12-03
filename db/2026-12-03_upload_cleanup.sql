-- 2026-12-03  Remove the extra "New" KOTs that Upload to Cloud made before v2.20.
--
-- Before db/2026-11-30_upload_kots_and_kot_numbers.sql, every dish the laptop
-- uploaded made the cloud's KOT trigger write one more KOT per course/category:
-- kind order, status open, print_status held, no waiter, created at upload time
-- - after the order itself was already delivered or cancelled on the laptop.
-- The laptop's own KOTs (the real ones) were uploaded next to them, so these
-- extra KOTs are pure duplicates. They made the desk show hundreds of "New"
-- KOTs and every report count KOTs twice.
--
-- Found on 3 Dec 2026 (exactly this signature, nothing else matches it):
--   Keval & Prachi Wedding (26 Nov)          228
--   Shah Family Reception - Sentosa (27 Nov) 654
--   Karuna · Dinner 29 Nov                   764
--   Garg Family Reception (2 Dec)            784
--
-- Every row is copied to ss_backup.kots_upload_dupes_20261203 first (not
-- reachable through the app's API). Safe to run more than once.

create schema if not exists ss_backup;
revoke all on schema ss_backup from public;
do $$ begin
  execute 'revoke all on schema ss_backup from anon, authenticated';
exception when undefined_object then null; -- the laptop's database has no such roles
end $$;

create table if not exists ss_backup.kots_upload_dupes_20261203 as select * from public.kots where false;

-- One statement: what is deleted is exactly what goes into the backup.
with gone as (
  delete from public.kots k
   using public.orders o
   where o.id = k.order_id
     and k.kind = 'order'
     and k.status = 'open'
     and k.print_status = 'held'
     and k.waiter_id is null
     and o.status in ('delivered', 'cancelled')
     and k.created_at > coalesce(o.delivered_at, o.cancelled_at)
  returning k.*
)
insert into ss_backup.kots_upload_dupes_20261203 select * from gone;

select 'Extra upload KOTs removed (kept in ss_backup)' as item,
       (select count(*) from ss_backup.kots_upload_dupes_20261203) as in_backup,
       case when exists (
         select 1 from public.kots k join public.orders o on o.id = k.order_id
          where k.kind = 'order' and k.status = 'open' and k.print_status = 'held' and k.waiter_id is null
            and o.status in ('delivered', 'cancelled') and k.created_at > coalesce(o.delivered_at, o.cancelled_at))
       then 'NOT APPLIED' else 'OK' end as ok;
