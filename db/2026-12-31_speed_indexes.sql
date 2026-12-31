-- v2.32 (31 Dec 2026): speed on big events. All event types; safe to run more than once, also during
-- an event (it takes a second or two). No data, table, column or function changes.
--
-- The dishes of an order (order_items) had no index on their order, so every screen that shows orders
-- with their dishes read the whole table once per order: 2.3 s for 758 orders, and more with every
-- event. With 1,000 orders and more it passed the server's 3 s limit: Live Orders > Delivered did not
-- refresh and Reports showed an empty event.

create index if not exists order_items_order_idx        on order_items (order_id);
create index if not exists order_items_dish_idx         on order_items (menu_item_id);

-- the latest orders and KOTs of an event, newest first (Live Orders, Reports)
create index if not exists orders_event_time_idx        on orders (event_id, created_at desc);
create index if not exists kots_event_time_idx          on kots (event_id, created_at desc);

-- lists read by event or by their parent on every screen
create index if not exists menu_items_category_idx      on menu_items (category_id);
create index if not exists menu_categories_event_idx    on menu_categories (event_id);
create index if not exists captains_event_idx           on captains (event_id);
create index if not exists waiters_event_idx            on waiters (event_id);
create index if not exists tables_event_idx             on tables (event_id, table_number);
create index if not exists feedback_event_idx           on feedback (event_id);
create index if not exists sos_requests_event_idx       on sos_requests (event_id, status);
create index if not exists sos_items_request_idx        on sos_request_items (sos_request_id);
create index if not exists chat_messages_event_idx      on chat_messages (event_id, created_at);

analyze order_items; analyze orders; analyze kots; analyze menu_items;

select 'Speed indexes' as step,
       case when count(*) = 13 then 'OK' else 'CHECK: ' || count(*) || ' of 13' end as result
  from pg_indexes
 where schemaname = 'public'
   and indexname in ('order_items_order_idx','order_items_dish_idx','orders_event_time_idx','kots_event_time_idx',
     'menu_items_category_idx','menu_categories_event_idx','captains_event_idx','waiters_event_idx','tables_event_idx',
     'feedback_event_idx','sos_requests_event_idx','sos_items_request_idx','chat_messages_event_idx');
