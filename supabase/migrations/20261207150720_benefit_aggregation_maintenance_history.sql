begin;

create table public.benefit_aggregation_maintenance_history (
  id uuid primary key default gen_random_uuid(),
  competence date not null check (extract(day from competence) = 1),
  aggregation_id uuid not null,
  previous_days integer not null check (previous_days between 0 and 30),
  new_days integer not null check (new_days between 0 and 30),
  previous_source text not null check (previous_source in ('MANUAL', 'FROTA', 'SEM_AJUSTE')),
  recorded_by uuid,
  recorded_by_name text,
  recorded_at timestamptz not null default clock_timestamp()
);

create index benefit_aggregation_maintenance_history_lookup_idx
  on public.benefit_aggregation_maintenance_history (competence, aggregation_id, recorded_at desc, id desc);

alter table public.benefit_aggregation_maintenance_history enable row level security;
revoke all on public.benefit_aggregation_maintenance_history from public, anon, authenticated;
grant select on public.benefit_aggregation_maintenance_history to authenticated;
create policy benefit_aggregation_maintenance_history_read
  on public.benefit_aggregation_maintenance_history for select to authenticated
  using ((select public.is_rh_or_admin()));

create function rh_frota_private.record_manual_maintenance_change()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  actor_id uuid := auth.uid();
  actor_name text;
  old_days integer;
  old_source text;
begin
  if tg_op = 'UPDATE' then
    if old.maintenance_vehicle_days = new.maintenance_vehicle_days then
      return new;
    end if;
    old_days := old.maintenance_vehicle_days;
    old_source := 'MANUAL';
  else
    select f.days into old_days
    from public.benefit_aggregation_fleet_days f
    where f.competence = new.competence and f.aggregation_id = new.aggregation_id;
    old_source := case when found then 'FROTA' else 'SEM_AJUSTE' end;
  end if;

  select p.full_name into actor_name from public.profiles p where p.id = actor_id;

  insert into public.benefit_aggregation_maintenance_history (
    competence, aggregation_id, previous_days, new_days, previous_source, recorded_by, recorded_by_name
  ) values (
    new.competence, new.aggregation_id, coalesce(old_days, 0), new.maintenance_vehicle_days,
    old_source, actor_id, actor_name
  );
  return new;
end;
$fn$;

revoke all on function rh_frota_private.record_manual_maintenance_change() from public, anon, authenticated;
create trigger benefit_aggregation_record_manual_maintenance
  after insert or update of maintenance_vehicle_days on public.benefit_aggregation_monthly_overrides
  for each row execute function rh_frota_private.record_manual_maintenance_change();

-- O portal atualizado confirma pelo ponto de entrada publicado junto com o histórico.
create function public.confirm_benefit_aggregation_maintenance(
  p_competence date, p_aggregation_id uuid, p_days integer
)
returns jsonb
language sql
security invoker
set search_path = ''
as $fn$
  select public.set_benefit_aggregation_maintenance(p_competence, p_aggregation_id, p_days);
$fn$;

revoke all on function public.confirm_benefit_aggregation_maintenance(date, uuid, integer) from public, anon;
grant execute on function public.confirm_benefit_aggregation_maintenance(date, uuid, integer) to authenticated;

notify pgrst, 'reload schema';

commit;
