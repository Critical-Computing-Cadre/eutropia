-- Throwaway tables for build 2. The real schema comes in Phase 1a, with migrations.
create table if not exists spike_seats (
  world_id text not null,
  seat text not null,
  primary key (world_id, seat)
);
create table if not exists spike_messages (
  id uuid primary key default gen_random_uuid(),
  world_id text not null,
  from_seat text not null,
  client_id text not null,
  text text not null,
  sent_at timestamptz not null default clock_timestamp(),
  unique (world_id, from_seat, client_id)
);
create table if not exists spike_deliveries (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references spike_messages(id),
  world_id text not null,
  to_seat text not null,
  deliver_at timestamptz not null,
  released_at timestamptz
);
create index if not exists spike_deliveries_due on spike_deliveries (deliver_at) where released_at is null;
create index if not exists spike_deliveries_seat on spike_deliveries (world_id, to_seat, deliver_at);
