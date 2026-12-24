-- v2.29.1 (25 Dec 2026): faster KOT numbers and orders that always close. All event types that use
-- KOT numbers (Guest Self-Service and Captain Service); safe to run more than once, also during set-up.
--
-- 1. Every new KOT read all earlier KOTs of the event again to find the highest number. With 3,000 KOTs
--    and more this slowed down Place Order. Now it is looked up only for the event's first KOT.
-- 2. When the last two KOTs of an order were marked Delivered in the same instant on two devices, the
--    order could stay "in progress" for ever and count against the table's order limit.
-- No table or column changes. KOT numbers and codes carry on as they are.

create or replace function mk_sync_order_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_open int; v_done int;
begin
  if new.order_id is null or new.kind <> 'order' then return new; end if;
  -- one KOT of an order at a time: two delivered in the same instant used to miss each other
  perform 1 from orders where id = new.order_id for update;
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

create or replace function ss_kot_no(p_event uuid, p_name text)
returns text language plpgsql security definer set search_path = public as $$
declare v_code text; v_seq int;
begin
  -- the highest KOT number so far is looked up only for the event's first KOT, not for every KOT
  if not exists (select 1 from kot_series where event_id = p_event) then
    insert into kot_series (event_id, seq) values (p_event, ss_kot_floor(p_event))
    on conflict (event_id) do nothing;
  end if;
  v_code := ss_kot_code(p_event, p_name);
  update kot_series
     set seq = (case when seq = 0 then ss_kot_floor(p_event) else seq end) + 1, updated_at = now()
   where event_id = p_event returning seq into v_seq;
  -- every digit is kept: lpad() alone cuts 1000 down to '100'
  return v_code || '-' || lpad(v_seq::text, greatest(3, length(v_seq::text)), '0');
end $$;

-- same text as db/2026-10-30_kot_codes_floor.sql, only the look-up moved into the if
create or replace function ss_kot_code(p_event uuid, p_name text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_key   text := lower(btrim(coalesce(p_name, '')));
  v_codes jsonb;
  v_have  text;
  v_base  text;
  v_words text[];
  v_all   text;
  v_c     text;
  v_cands text[] := '{}';
  i       int;
begin
  if not exists (select 1 from kot_series where event_id = p_event) then
    insert into kot_series (event_id, seq) values (p_event, ss_kot_floor(p_event))
    on conflict (event_id) do nothing;
  end if;
  select codes into v_codes from kot_series where event_id = p_event for update;
  v_have := nullif(btrim(v_codes ->> v_key), '');
  if v_have is not null then return upper(v_have); end if;

  v_base := regexp_replace(btrim(coalesce(p_name, '')),
    '^\s*(dinner|lunch|breakfast|brunch|all\s*day|high\s*tea|evening|snacks?)\s*[-–:|]\s*', '', 'i');
  v_words := array(select w from unnest(regexp_split_to_array(upper(regexp_replace(v_base, '[^A-Za-z ]', ' ', 'g')), '\s+')) w
                    where w <> '' and w not in ('AND', 'OF', 'THE', 'WITH', 'N'));
  v_all := array_to_string(v_words, '');

  if v_all <> '' then
    v_c := split_part(upper(regexp_replace(btrim(v_base), '[^A-Za-z -]', '', 'g')), ' ', 1);
    if v_c ~ '^[A-Z]+-[A-Z]' then v_cands := v_cands || (left(split_part(v_c, '-', 1), 1) || left(split_part(v_c, '-', 2), 1)); end if;
    if length(v_words[1]) >= 2 then v_cands := v_cands || left(v_words[1], 2); end if;
    if array_length(v_words, 1) >= 2 then v_cands := v_cands || (left(v_words[1], 1) || left(v_words[2], 1)); end if;
    if array_length(v_words, 1) >= 3 then v_cands := v_cands || (left(v_words[1], 1) || left(v_words[3], 1)); end if;
    for i in 2 .. length(v_all) loop v_cands := v_cands || (left(v_all, 1) || substr(v_all, i, 1)); end loop;
    for i in 2 .. 9 loop v_cands := v_cands || (left(v_all, 1) || i::text); end loop;
  end if;
  for i in 1 .. 99 loop v_cands := v_cands || ('K' || i::text); end loop;

  foreach v_c in array v_cands loop
    if not exists (select 1 from jsonb_each_text(v_codes) x where upper(x.value) = v_c) then
      update kot_series set codes = codes || jsonb_build_object(v_key, v_c), updated_at = now() where event_id = p_event;
      return v_c;
    end if;
  end loop;
  return 'K';
end $$;

notify pgrst, 'reload schema';

-- Check (the result the SQL Editor shows)
select 'KOT speed and order close' as change,
       case when (select prosrc from pg_proc where proname = 'ss_kot_no') like '%if not exists%'
             and (select prosrc from pg_proc where proname = 'ss_kot_code') like '%if not exists (select 1 from kot_series%'
             and (select prosrc from pg_proc where proname = 'mk_sync_order_status') like '%for update%'
            then 'OK' else 'NOT APPLIED' end as status;
