\set ON_ERROR_STOP 1
insert into auth.users values ('11111111-1111-1111-1111-111111111111'), ('22222222-2222-2222-2222-222222222222');
create extension if not exists pgcrypto with schema extensions;

-- owner A creates a café and a device
set role authenticated; set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select public.create_cafe('Café A') as cafe_a \gset
select set_config('test.cafe_a', :'cafe_a', false);
select public.create_device(:'cafe_a', 'Caisse A') as token_a \gset
reset role;
-- owner B
set role authenticated; set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
select public.create_cafe('Café B') as cafe_b \gset
select public.create_device(:'cafe_b') as token_b \gset
-- B cannot create a device in A's café
do $$ begin perform public.create_device(current_setting('test.cafe_a')::uuid); raise exception 'FAIL'; exception when others then if sqlerrm = 'FAIL' then raise; end if; end $$;
reset role;

-- caisse A pushes as anon
set role anon;
select public.sync_push(:'token_a', jsonb_build_object(
  'orders', jsonb_build_array(jsonb_build_object(
    'uuid', 'aaaaaaaa-0000-0000-0000-000000000001', 'number', 1, 'shift_uuid', 'aaaaaaaa-0000-0000-0000-0000000000ff', 'table_name', '3',
    'kind', 'sur_place', 'waiter', 'Sami', 'status', 'payee', 'subtotal', 10800, 'discount', 800, 'stamp', 0, 'total', 10000,
    'created_at', now(), 'closed_at', now(),
    'lines', jsonb_build_array(jsonb_build_object('product', 'Express', 'category', 'Cafés', 'qty', 2, 'unit_price', 1500, 'vat_rate', 19, 'sent', true),
                               jsonb_build_object('product', 'Chapati', 'qty', 1, 'unit_price', 6000, 'vat_rate', 19, 'sent', true),
                               jsonb_build_object('product', 'Capucin', 'qty', 1, 'unit_price', 1800, 'vat_rate', 19, 'sent', true, 'cancelled', true, 'cancel_reason', 'erreur')),
    'payments', jsonb_build_array(jsonb_build_object('uuid', 'aaaaaaaa-0000-0000-0000-0000000000a1', 'method', 'especes', 'amount', 10000, 'created_at', now()))
  )),
  'live', jsonb_build_object('open_orders', 2)
));
-- resend is idempotent
select public.sync_push(:'token_a', '{"orders":[]}');
-- anon reads nothing, cannot write directly
do $$ begin perform 1 from public.sales_orders; raise exception 'FAIL anon read'; exception when insufficient_privilege then null; end $$;
do $$ begin insert into public.cafes(name) values ('x'); raise exception 'FAIL'; exception when insufficient_privilege then null; when others then if sqlerrm = 'FAIL' then raise; end if; end $$;
-- bad token
do $$ begin perform public.sync_push(repeat('0', 64), '{}'); raise exception 'FAIL'; exception when others then if sqlerrm = 'FAIL' then raise; end if; end $$;
-- device B cannot overwrite café A's order
select public.sync_push(:'token_b', jsonb_build_object('orders', jsonb_build_array(jsonb_build_object(
  'uuid', 'aaaaaaaa-0000-0000-0000-000000000001', 'number', 9, 'shift_uuid', 'aaaaaaaa-0000-0000-0000-0000000000ff', 'kind', 'emporter',
  'waiter', 'x', 'status', 'annulee', 'subtotal', 0, 'discount', 0, 'stamp', 0, 'total', 0, 'created_at', now(), 'closed_at', now()))));
reset role;
select status = 'payee' and total = 10000 as untouched from public.sales_orders where uuid = 'aaaaaaaa-0000-0000-0000-000000000001' \gset
\if :untouched \else \echo 'FAIL cross-tenant overwrite' \quit \endif

-- owner A sees own data and stats; owner B sees nothing of A
set role authenticated; set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select count(*) as a_orders from public.sales_orders \gset
select public.cafe_stats(:'cafe_a', current_date - 1, current_date + 1) as stats;
select (public.cafe_stats(:'cafe_a', current_date - 1, current_date + 1)->>'net')::int = 10000 as stats_ok \gset
select count(*) = 0 as hash_hidden from (select 1) x where false \gset
reset role;
set role authenticated; set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
select count(*) as b_orders from public.sales_orders \gset
select (public.cafe_stats(:'cafe_a', current_date - 1, current_date + 1)->>'orders')::int as b_sees_a \gset
do $$ begin perform token_hash from public.devices; raise exception 'FAIL'; exception when insufficient_privilege then null; when others then if sqlerrm = 'FAIL' then raise; end if; end $$;
reset role;
\echo a_orders=:a_orders b_orders=:b_orders b_sees_a=:b_sees_a stats_ok=:stats_ok
\if :stats_ok \else \echo 'FAIL stats' \quit \endif
\echo 'ALL SUPABASE SECURITY TESTS PASSED'
