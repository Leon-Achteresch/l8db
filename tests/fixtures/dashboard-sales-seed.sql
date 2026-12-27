begin;
create table customers (
  id integer primary key,
  name text not null,
  segment text not null,
  country text not null
);
insert into customers
select n, 'Kunde ' || n,
  (array['Mittelstand', 'Mittelstand', 'Mittelstand', 'Industrie', 'Industrie', 'Handel', 'Handel', 'Behörde'])[1 + n % 8],
  (array['DE', 'DE', 'DE', 'DE', 'DE', 'AT', 'AT', 'CH', 'CH', 'NL'])[1 + n % 10]
from generate_series(1, 400) as n;
create table orders (
  id bigint primary key,
  customer_id integer not null references customers(id),
  category text not null,
  total numeric(12, 2) not null,
  created_at timestamptz not null
);
insert into orders
select row_number() over (),
  1 + (d * 7 + s * 13) % 400,
  (array['Regale', 'Werkzeug', 'Waagen', 'Drucker', 'Boxen', 'Licht'])[1 + (d * 3 + s * 5) % 6],
  round((180 + (d * 37 + s * 101) % 270)::numeric * (1 + (760 - d) / 5000.0)::numeric, 2),
  (current_date - d)::timestamp + make_interval(hours => 8 + (d + s * 3) % 14)
from generate_series(0, 760) as d
cross join lateral generate_series(
  1,
  greatest(4, (52 * (array[0.86, 0.88, 0.97, 0.98, 1.01, 0.96, 0.9, 0.87, 1.02, 1.08, 1.24, 1.2])[extract(month from current_date - d)::int]
    * (1 + (760 - d) / 2700.0)
    * case when extract(isodow from current_date - d) > 5 then 0.45 else 1.14 end)::int)
) as s;
commit;
