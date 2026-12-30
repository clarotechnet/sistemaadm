begin;

-- Registra a origem sem recalcular a apuração. A Frota entrega dias por CPF.
-- O usuário da sincronização é quem buscou os dados pelo RH.
set local lock_timeout = '5s';
lock table public.benefit_aggregation_monthly_overrides,
           public.benefit_aggregation_fleet_days in share row exclusive mode;

alter table public.benefit_aggregation_maintenance_history
  add column if not exists event_kind text not null default 'MANUAL'
    check (event_kind in ('MANUAL', 'FROTA', 'USAR_FROTA', 'INICIAL_FROTA', 'INICIAL_MANUAL')),
  add column if not exists fleet_run_id uuid,
  add column if not exists source_as_of date,
  add column if not exists manual_preserved boolean not null default false,
  alter column previous_days drop not null,
  alter column previous_source drop not null;

-- Um registro recuperado não permite deduzir o valor anterior.
alter table public.benefit_aggregation_maintenance_history
  drop constraint if exists maintenance_history_previous_state,
  add constraint maintenance_history_previous_state check (
    case when event_kind in ('INICIAL_FROTA', 'INICIAL_MANUAL')
      then previous_days is null and previous_source is null
      else previous_days is not null and previous_source is not null end
  );

-- A consulta geral de ajustes continua restrita às ações dos usuários.
create or replace view public.benefit_adjustments_feed with (security_invoker = true) as
  select id, competence, kind, subject, employee_name, previous_value, new_value, actor_name, changed_at
  from public.benefit_adjustment_history
  union all
  select h.id, h.competence, 'MAINTENANCE',
    case when h.event_kind = 'USAR_FROTA' then 'Manutenção de veículo · Usar Frota' else 'Manutenção de veículo' end,
    b.employee_name, to_jsonb(h.previous_days), to_jsonb(h.new_days), h.recorded_by_name, h.recorded_at
  from public.benefit_aggregation_maintenance_history h
  left join public.benefit_aggregation_base b on b.id = h.aggregation_id
  where h.event_kind in ('MANUAL', 'USAR_FROTA');

-- Recupera apenas o último valor comprovável de cada fonte, inclusive zero.
insert into public.benefit_aggregation_maintenance_history (
  competence, aggregation_id, event_kind, new_days, recorded_by, recorded_by_name,
  recorded_at, fleet_run_id, source_as_of
)
select f.competence, f.aggregation_id, 'INICIAL_FROTA', f.days, r.triggered_by, r.triggered_by_name,
  f.synced_at, f.run_id, f.source_as_of
from public.benefit_aggregation_fleet_days f
join public.benefit_aggregation_fleet_sync_runs r on r.id = f.run_id
where not exists (
  select 1 from public.benefit_aggregation_maintenance_history h
  where h.competence = f.competence and h.aggregation_id = f.aggregation_id
    and h.event_kind in ('FROTA', 'INICIAL_FROTA')
);

insert into public.benefit_aggregation_maintenance_history (
  competence, aggregation_id, event_kind, new_days, recorded_by, recorded_by_name, recorded_at
)
select o.competence, o.aggregation_id, 'INICIAL_MANUAL', o.maintenance_vehicle_days,
  o.updated_by, p.full_name, o.updated_at
from public.benefit_aggregation_monthly_overrides o
left join public.profiles p on p.id = o.updated_by
where not exists (
  select 1 from public.benefit_aggregation_maintenance_history h
  where h.competence = o.competence and h.aggregation_id = o.aggregation_id
    and h.event_kind in ('MANUAL', 'INICIAL_MANUAL')
);

create or replace function rh_frota_private.record_fleet_maintenance_change()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $fn$
begin
  if tg_op = 'UPDATE' and old.days = new.days then
    return new;
  end if;

  insert into public.benefit_aggregation_maintenance_history (
    competence, aggregation_id, event_kind, previous_days, new_days, previous_source,
    recorded_by, recorded_by_name, fleet_run_id, source_as_of, manual_preserved
  )
  select new.competence, new.aggregation_id, 'FROTA',
    case when tg_op = 'INSERT' then 0 else old.days end, new.days,
    case when tg_op = 'INSERT' then 'SEM_AJUSTE' else 'FROTA' end,
    r.triggered_by, r.triggered_by_name, new.run_id, new.source_as_of,
    exists (
      select 1 from public.benefit_aggregation_monthly_overrides o
      where o.competence = new.competence and o.aggregation_id = new.aggregation_id
    )
  from public.benefit_aggregation_fleet_sync_runs r where r.id = new.run_id;
  return new;
end;
$fn$;
revoke all on function rh_frota_private.record_fleet_maintenance_change() from public, anon, authenticated;
drop trigger if exists benefit_aggregation_record_fleet_maintenance on public.benefit_aggregation_fleet_days;
create trigger benefit_aggregation_record_fleet_maintenance
  after insert or update of days on public.benefit_aggregation_fleet_days
  for each row execute function rh_frota_private.record_fleet_maintenance_change();

create or replace function rh_frota_private.record_return_to_fleet()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  actor_id uuid := auth.uid();
begin
  -- Ignora a remoção em cascata do cadastro de agregamento.
  if actor_id is null or not exists (select 1 from public.benefit_aggregation_base where id = old.aggregation_id) then
    return old;
  end if;
  insert into public.benefit_aggregation_maintenance_history (
    competence, aggregation_id, event_kind, previous_days, new_days, previous_source,
    recorded_by, recorded_by_name, fleet_run_id, source_as_of
  )
  select old.competence, old.aggregation_id, 'USAR_FROTA', old.maintenance_vehicle_days, f.days,
    'MANUAL', actor_id, p.full_name, f.run_id, f.source_as_of
  from public.benefit_aggregation_fleet_days f
  left join public.profiles p on p.id = actor_id
  where f.competence = old.competence and f.aggregation_id = old.aggregation_id;
  return old;
end;
$fn$;
revoke all on function rh_frota_private.record_return_to_fleet() from public, anon, authenticated;
drop trigger if exists benefit_aggregation_record_return_to_fleet on public.benefit_aggregation_monthly_overrides;
create trigger benefit_aggregation_record_return_to_fleet
  after delete on public.benefit_aggregation_monthly_overrides
  for each row execute function rh_frota_private.record_return_to_fleet();

notify pgrst, 'reload schema';
commit;
