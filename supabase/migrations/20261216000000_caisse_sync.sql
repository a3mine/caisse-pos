-- Caisse : synchronisation en ligne et statistiques du propriétaire.
--
-- Security model
-- * Owners sign in with Supabase Auth. Row Level Security lets them read only the cafés they belong to.
-- * A caisse PC never signs in as a person. It holds a device token (shown once, stored here only as a
--   SHA-256 hash) and can do exactly one thing: call sync_push(), which writes rows for its own café.
-- * Nobody can insert/update/delete sales tables directly through the API: there are no write policies.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- tenants
create table public.cafes (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  timezone text not null default 'Africa/Tunis',
  created_at timestamptz not null default now()
);

create table public.cafe_members (
  cafe_id uuid not null references public.cafes(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (cafe_id, user_id)
);
create index on public.cafe_members(user_id);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  cafe_id uuid not null references public.cafes(id) on delete cascade,
  name text not null default 'Caisse',
  token_hash text not null unique,
  revoked boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen timestamptz
);

-- ---------------------------------------------------------------- synced data
create table public.sales_orders (
  uuid uuid primary key,
  cafe_id uuid not null references public.cafes(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  number int not null,
  shift_uuid uuid not null,
  table_name text,
  kind text not null,
  waiter text not null,
  status text not null check (status in ('payee', 'annulee')),
  subtotal bigint not null,          -- millimes
  discount bigint not null default 0,
  discount_reason text,
  stamp bigint not null default 0,
  total bigint not null,
  created_at timestamptz not null,
  closed_at timestamptz not null
);
create index on public.sales_orders(cafe_id, closed_at);

create table public.sales_lines (
  id bigint generated always as identity primary key,
  order_uuid uuid not null references public.sales_orders(uuid) on delete cascade,
  cafe_id uuid not null references public.cafes(id) on delete cascade,
  product text not null,
  category text,
  qty int not null,
  unit_price bigint not null,
  vat_rate int not null,
  note text,
  sent boolean not null default false,
  cancelled boolean not null default false,
  cancel_reason text,
  cancelled_by text
);
create index on public.sales_lines(order_uuid);
create index on public.sales_lines(cafe_id);

create table public.sales_payments (
  uuid uuid primary key,
  order_uuid uuid not null references public.sales_orders(uuid) on delete cascade,
  cafe_id uuid not null references public.cafes(id) on delete cascade,
  method text not null check (method in ('especes', 'carte', 'ardoise')),
  amount bigint not null,
  customer text,
  created_at timestamptz not null
);
create index on public.sales_payments(cafe_id, created_at);

create table public.z_reports (
  uuid uuid primary key,
  cafe_id uuid not null references public.cafes(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  z_number int not null,
  opened_at timestamptz not null,
  closed_at timestamptz not null,
  opened_by text,
  closed_by text,
  opening_cash bigint not null,
  counted_cash bigint,
  expected_cash bigint,
  totals jsonb not null
);
create index on public.z_reports(cafe_id, closed_at);

create table public.tab_settlements (
  cafe_id uuid not null references public.cafes(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  local_id bigint not null,
  customer text not null,
  method text not null,
  amount bigint not null,
  created_at timestamptz not null,
  primary key (device_id, local_id)
);

-- Latest live picture of each caisse (current shift, open tables). One row per device.
create table public.live_status (
  device_id uuid primary key references public.devices(id) on delete cascade,
  cafe_id uuid not null references public.cafes(id) on delete cascade,
  updated_at timestamptz not null default now(),
  data jsonb not null
);

-- ---------------------------------------------------------------- row level security
alter table public.cafes enable row level security;
alter table public.cafe_members enable row level security;
alter table public.devices enable row level security;
alter table public.sales_orders enable row level security;
alter table public.sales_lines enable row level security;
alter table public.sales_payments enable row level security;
alter table public.z_reports enable row level security;
alter table public.tab_settlements enable row level security;
alter table public.live_status enable row level security;

create function public.my_cafe_ids() returns setof uuid
  language sql stable security definer set search_path = ''
  as $$ select cafe_id from public.cafe_members where user_id = auth.uid() $$;

create function public.is_cafe_owner(p_cafe uuid) returns boolean
  language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from public.cafe_members where cafe_id = p_cafe and user_id = auth.uid() and role = 'owner') $$;

create policy "members read cafe" on public.cafes for select to authenticated using (id in (select public.my_cafe_ids()));
create policy "members read members" on public.cafe_members for select to authenticated using (cafe_id in (select public.my_cafe_ids()));
create policy "owners read devices" on public.devices for select to authenticated using (public.is_cafe_owner(cafe_id));
create policy "members read orders" on public.sales_orders for select to authenticated using (cafe_id in (select public.my_cafe_ids()));
create policy "members read lines" on public.sales_lines for select to authenticated using (cafe_id in (select public.my_cafe_ids()));
create policy "members read payments" on public.sales_payments for select to authenticated using (cafe_id in (select public.my_cafe_ids()));
create policy "members read z" on public.z_reports for select to authenticated using (cafe_id in (select public.my_cafe_ids()));
create policy "members read settlements" on public.tab_settlements for select to authenticated using (cafe_id in (select public.my_cafe_ids()));
create policy "members read live" on public.live_status for select to authenticated using (cafe_id in (select public.my_cafe_ids()));

-- Explicit grants (the project does not expose new tables automatically). RLS still filters every row.
grant usage on schema public to anon, authenticated;
grant select on public.cafes, public.cafe_members, public.sales_orders, public.sales_lines, public.sales_payments,
  public.z_reports, public.tab_settlements, public.live_status to authenticated;

-- Never expose token hashes, even to owners (a table-wide grant would include the column).
revoke all on public.devices from anon, authenticated;
grant select (id, cafe_id, name, revoked, created_at, last_seen) on public.devices to authenticated;

-- ---------------------------------------------------------------- owner actions
create function public.create_cafe(p_name text) returns uuid
  language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'non connecté'; end if;
  insert into public.cafes(name) values (trim(p_name)) returning id into v_id;
  insert into public.cafe_members(cafe_id, user_id, role) values (v_id, auth.uid(), 'owner');
  return v_id;
end $$;

-- Returns the device token ONCE. Only its hash is kept.
create function public.create_device(p_cafe uuid, p_name text default 'Caisse') returns text
  language plpgsql security definer set search_path = ''
as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  if not public.is_cafe_owner(p_cafe) then raise exception 'accès refusé'; end if;
  insert into public.devices(cafe_id, name, token_hash)
    values (p_cafe, coalesce(nullif(trim(p_name), ''), 'Caisse'), encode(extensions.digest(v_token, 'sha256'), 'hex'));
  return v_token;
end $$;

create function public.revoke_device(p_device uuid) returns void
  language plpgsql security definer set search_path = ''
as $$
begin
  update public.devices set revoked = true
   where id = p_device and public.is_cafe_owner(cafe_id);
  if not found then raise exception 'accès refusé'; end if;
end $$;

-- ---------------------------------------------------------------- caisse → cloud
create function public.sync_push(p_token text, p_payload jsonb) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  v_dev public.devices;
  o jsonb; l jsonb; p jsonb; s jsonb;
  n_orders int := 0; n_shifts int := 0; n_settle int := 0;
begin
  if p_token is null or length(p_token) <> 64 then raise exception 'jeton invalide'; end if;
  select * into v_dev from public.devices
   where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') and not revoked;
  if not found then raise exception 'jeton invalide'; end if;
  if pg_column_size(p_payload) > 4000000 then raise exception 'envoi trop gros'; end if;
  if jsonb_array_length(coalesce(p_payload->'orders', '[]')) > 500 then raise exception 'trop de commandes'; end if;

  for o in select * from jsonb_array_elements(coalesce(p_payload->'orders', '[]')) loop
    insert into public.sales_orders(uuid, cafe_id, device_id, number, shift_uuid, table_name, kind, waiter, status,
                                    subtotal, discount, discount_reason, stamp, total, created_at, closed_at)
    values ((o->>'uuid')::uuid, v_dev.cafe_id, v_dev.id, (o->>'number')::int, (o->>'shift_uuid')::uuid, o->>'table_name',
            o->>'kind', o->>'waiter', o->>'status', (o->>'subtotal')::bigint, (o->>'discount')::bigint, o->>'discount_reason',
            (o->>'stamp')::bigint, (o->>'total')::bigint, (o->>'created_at')::timestamptz, (o->>'closed_at')::timestamptz)
    on conflict (uuid) do update set status = excluded.status, total = excluded.total, closed_at = excluded.closed_at
      where public.sales_orders.cafe_id = v_dev.cafe_id;   -- a device can never touch another café's row
    if not found then continue; end if;

    delete from public.sales_lines where order_uuid = (o->>'uuid')::uuid;
    for l in select * from jsonb_array_elements(coalesce(o->'lines', '[]')) loop
      insert into public.sales_lines(order_uuid, cafe_id, product, category, qty, unit_price, vat_rate, note, sent, cancelled, cancel_reason, cancelled_by)
      values ((o->>'uuid')::uuid, v_dev.cafe_id, l->>'product', l->>'category', (l->>'qty')::int, (l->>'unit_price')::bigint,
              (l->>'vat_rate')::int, l->>'note', coalesce((l->>'sent')::boolean, false), coalesce((l->>'cancelled')::boolean, false),
              l->>'cancel_reason', l->>'cancelled_by');
    end loop;
    for p in select * from jsonb_array_elements(coalesce(o->'payments', '[]')) loop
      insert into public.sales_payments(uuid, order_uuid, cafe_id, method, amount, customer, created_at)
      values ((p->>'uuid')::uuid, (o->>'uuid')::uuid, v_dev.cafe_id, p->>'method', (p->>'amount')::bigint, p->>'customer', (p->>'created_at')::timestamptz)
      on conflict (uuid) do nothing;
    end loop;
    n_orders := n_orders + 1;
  end loop;

  for s in select * from jsonb_array_elements(coalesce(p_payload->'shifts', '[]')) loop
    insert into public.z_reports(uuid, cafe_id, device_id, z_number, opened_at, closed_at, opened_by, closed_by, opening_cash, counted_cash, expected_cash, totals)
    values ((s->>'uuid')::uuid, v_dev.cafe_id, v_dev.id, (s->>'z_number')::int, (s->>'opened_at')::timestamptz, (s->>'closed_at')::timestamptz,
            s->>'opened_by', s->>'closed_by', (s->>'opening_cash')::bigint, (s->>'counted_cash')::bigint, (s->>'expected_cash')::bigint, s->'totals')
    on conflict (uuid) do nothing;
    n_shifts := n_shifts + 1;
  end loop;

  for s in select * from jsonb_array_elements(coalesce(p_payload->'settlements', '[]')) loop
    insert into public.tab_settlements(cafe_id, device_id, local_id, customer, method, amount, created_at)
    values (v_dev.cafe_id, v_dev.id, (s->>'local_id')::bigint, s->>'customer', s->>'method', (s->>'amount')::bigint, (s->>'created_at')::timestamptz)
    on conflict do nothing;
    n_settle := n_settle + 1;
  end loop;

  if p_payload ? 'live' then
    insert into public.live_status(device_id, cafe_id, updated_at, data) values (v_dev.id, v_dev.cafe_id, now(), p_payload->'live')
    on conflict (device_id) do update set data = excluded.data, updated_at = now();
  end if;

  update public.devices set last_seen = now() where id = v_dev.id;
  return jsonb_build_object('ok', true, 'orders', n_orders, 'shifts', n_shifts, 'settlements', n_settle);
end $$;

-- ---------------------------------------------------------------- owner stats (runs with the caller's rights → RLS applies)
create function public.cafe_stats(p_cafe uuid, p_from date, p_to date) returns jsonb
  language sql stable security invoker set search_path = ''
as $$
  with tz as (select timezone from public.cafes where id = p_cafe),
  o as (
    select so.* from public.sales_orders so, tz
     where so.cafe_id = p_cafe and so.status = 'payee'
       and (so.closed_at at time zone tz.timezone)::date between p_from and p_to
  ),
  l as (select sl.* from public.sales_lines sl join o on o.uuid = sl.order_uuid where not sl.cancelled)
  select jsonb_build_object(
    'orders', (select count(*) from o),
    'gross', (select coalesce(sum(subtotal), 0) from o),
    'discounts', (select coalesce(sum(discount), 0) from o),
    'net', (select coalesce(sum(total), 0) from o),
    'by_day', (select coalesce(jsonb_agg(d order by d.day), '[]') from (
        select (o.closed_at at time zone tz.timezone)::date as day, count(*) as orders, sum(o.total) as total
          from o, tz group by 1) d),
    'by_hour', (select coalesce(jsonb_agg(h order by h.hour), '[]') from (
        select extract(hour from o.closed_at at time zone tz.timezone)::int as hour, count(*) as orders, sum(o.total) as total
          from o, tz group by 1) h),
    'by_product', (select coalesce(jsonb_agg(pr order by pr.total desc), '[]') from (
        select product, category, sum(qty) as qty, sum(qty * unit_price) as total from l group by product, category limit 100) pr),
    'by_waiter', (select coalesce(jsonb_agg(w order by w.total desc), '[]') from (
        select waiter, count(*) as orders, sum(total) as total from o group by waiter) w),
    'by_method', (select coalesce(jsonb_agg(m), '[]') from (
        select sp.method, sum(sp.amount) as total from public.sales_payments sp join o on o.uuid = sp.order_uuid group by sp.method) m),
    'cancellations', (select coalesce(jsonb_agg(c order by c.total desc), '[]') from (
        select sl.product, sum(sl.qty) as qty, sum(sl.qty * sl.unit_price) as total, count(*) as times
          from public.sales_lines sl join public.sales_orders so on so.uuid = sl.order_uuid, tz
         where so.cafe_id = p_cafe and sl.cancelled and sl.sent
           and (so.closed_at at time zone tz.timezone)::date between p_from and p_to
         group by sl.product) c)
  )
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.my_cafe_ids(), public.is_cafe_owner(uuid), public.create_cafe(text), public.create_device(uuid, text),
  public.revoke_device(uuid), public.sync_push(text, jsonb), public.cafe_stats(uuid, date, date) from public, anon, authenticated;
grant execute on function public.my_cafe_ids(), public.is_cafe_owner(uuid) to authenticated;
grant execute on function public.create_cafe(text), public.create_device(uuid, text), public.revoke_device(uuid), public.cafe_stats(uuid, date, date) to authenticated;
grant execute on function public.sync_push(text, jsonb) to anon, authenticated;
