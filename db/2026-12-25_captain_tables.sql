-- v2.29 (25 Dec 2026): tables per captain, for Captain Service events.
--
-- captains.own_tables = the table numbers a captain looks after, e.g. [71,72,73,74,75].
-- Empty (null) = no tables of their own: the captain sees every table, as before.
-- Adds one empty column and changes nothing else. Safe to run more than once.

alter table captains add column if not exists own_tables jsonb;

notify pgrst, 'reload schema';

-- Check (the result the SQL Editor shows)
select 'Tables per captain' as change,
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'captains' and column_name = 'own_tables')
            then 'OK' else 'NOT APPLIED' end as status;
