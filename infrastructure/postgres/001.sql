create extension if not exists postgis;
create table if not exists geofences(name text primary key,boundary geometry(Polygon,4326) not null);
insert into geofences values ('Metro corridor',st_makeenvelope(55.105,25.01,55.54,25.39,4326)) on conflict do nothing;
create table if not exists vehicles(vehicle_id text primary key,plate_number text,vehicle_type text,fleet_name text,zone text references geofences);
create table if not exists telemetry(
 event_id uuid not null, vehicle_id text not null references vehicles, ts timestamptz not null,
 location geography(Point,4326) not null,speed_kmh real not null,fuel_pct real not null,ignition boolean not null,status text not null
) partition by range(ts);
create index if not exists history_idx on telemetry(vehicle_id,ts desc,event_id desc);
create index if not exists geo_idx on telemetry using gist(location);
create index if not exists time_idx on telemetry using brin(ts);
create table if not exists event_ledger(event_id uuid primary key,processed_at timestamptz default now());
create index if not exists ledger_time on event_ledger using brin(processed_at);
create table if not exists vehicle_latest(
 vehicle_id text primary key references vehicles,ts timestamptz not null,event_id uuid not null,location geography(Point,4326) not null,
 status text not null,idle_since timestamptz,active text[] not null,payload jsonb not null);
create index if not exists latest_geo on vehicle_latest using gist(location);
create table if not exists alerts(id uuid primary key,vehicle_id text references vehicles,type text,severity text,triggered_at timestamptz,resolved_at timestamptz,details jsonb);
create index if not exists recent_alerts on alerts(triggered_at desc,id desc);
create unique index if not exists incident on alerts(vehicle_id,type) where resolved_at is null;
create table if not exists cache_outbox(vehicle_id text primary key references vehicles,event_id uuid not null);
create table if not exists dirty_hours(bucket timestamptz primary key);
create table if not exists telemetry_hourly(bucket timestamptz,vehicle_id text,samples bigint,avg_speed real,avg_fuel real,idle_seconds bigint,primary key(bucket,vehicle_id));
create table if not exists scenarios(vehicle_id text primary key,kind text,expires timestamptz);
create table if not exists stats(at timestamptz default clock_timestamp(),produced int default 0,consumed int default 0,invalid int default 0,latency float default 0);
create index if not exists stats_time on stats(at);
do $$ begin
 if not exists(select from pg_roles where rolname='fleet_reader') then create role fleet_reader login;end if;
end $$;
alter role fleet_reader set default_transaction_read_only=on;
alter role fleet_reader set statement_timeout='2s';
grant usage on schema public to fleet_reader;
grant select on telemetry,vehicle_latest,alerts to fleet_reader;
