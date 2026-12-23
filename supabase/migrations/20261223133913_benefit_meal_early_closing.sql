-- Keep the regular occurrence period and the actual cutoff in each saved version.
-- Only explicit early closing allows a final calculation before the regular end date.
alter table public.benefit_meal_runs
  add column if not exists early_closed boolean not null default false,
  drop constraint if exists benefit_meal_early_cutoff,
  add constraint benefit_meal_early_cutoff check (
    not early_closed or (
      queried_through < period_end and
      queried_through <= (started_at at time zone 'America/Sao_Paulo')::date
    )
  );

comment on column public.benefit_meal_runs.early_closed is
  'Fechamento antecipado por RH. queried_through registra a data efetiva de corte; period_end preserva o fim normal.';

create or replace function public.complete_benefit_meal_run(p_run_id uuid,p_actor uuid,p_rows jsonb,p_events jsonb,p_coverage jsonb,p_warnings jsonb)
returns uuid language plpgsql security invoker set search_path='' as $$
declare target public.benefit_meal_runs; item jsonb; has_issues boolean;
begin
  if not exists(select 1 from public.profiles where id=p_actor and status='ATIVO' and role in ('ADMINISTRADOR','RH')) then raise exception 'Acesso negado'; end if;
  select * into target from public.benefit_meal_runs where id=p_run_id for update;
  if target.id is null or target.status<>'RUNNING' or target.triggered_by is distinct from p_actor then raise exception 'Atualização inválida ou já concluída'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)=0 or jsonb_array_length(p_rows)>50000 then raise exception 'Funcionários inválidos'; end if;
  if jsonb_typeof(p_events) is distinct from 'array' or jsonb_typeof(p_coverage) is distinct from 'array' or jsonb_typeof(p_warnings) is distinct from 'array' then raise exception 'Dados inválidos'; end if;
  for item in select value from jsonb_array_elements(p_rows) loop
    if not exists(select 1 from public.employees where id=(item->>'employee_id')::uuid) then raise exception 'Funcionário não encontrado'; end if;
    insert into public.benefit_meal_rows(run_id,snapshot_employee_id,employee_id,employee_name,cpf,department,job_title,company,city,employment_status,rate_group,absence_days,medical_days,overlap_days,deduction_days,issues)
    values(p_run_id,(item->>'employee_id')::uuid,(item->>'employee_id')::uuid,item->>'employee_name',coalesce(item->>'cpf',''),item->>'department',item->>'job_title',item->>'company',item->>'city',item->>'employment_status',item->>'rate_group',(item->>'absence_days')::integer,(item->>'medical_days')::integer,(item->>'overlap_days')::integer,(item->>'deduction_days')::integer,coalesce(item->'issues','[]'::jsonb));
  end loop;
  for item in select value from jsonb_array_elements(p_events) loop
    if (item->>'start_date')::date>target.queried_through or (item->>'end_date')::date<target.period_start then raise exception 'Ocorrência fora do período consultado'; end if;
    insert into public.benefit_meal_events(run_id,snapshot_employee_id,event_type,source_id,start_date,end_date,hours)
    values(p_run_id,(item->>'employee_id')::uuid,item->>'event_type',item->>'source_id',(item->>'start_date')::date,(item->>'end_date')::date,(item->>'hours')::numeric);
  end loop;
  select exists(select 1 from public.benefit_meal_rows where run_id=p_run_id and (absence_days is null or medical_days is null or jsonb_array_length(issues)>0)) into has_issues;
  update public.benefit_meal_runs set
    status=case when has_issues or (target.queried_through<target.period_end and not target.early_closed) or jsonb_array_length(p_warnings)>0 then 'PARTIAL' else 'SUCCESS' end,
    employee_count=jsonb_array_length(p_rows),coverage=p_coverage,warnings=p_warnings,completed_at=now()
  where id=p_run_id;
  return p_run_id;
end;
$$;

create or replace function public.complete_benefit_meal_versioned_run(
  p_run_id uuid, p_actor uuid, p_rows jsonb, p_events jsonb, p_coverage jsonb, p_warnings jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  target public.benefit_meal_runs;
  result uuid;
begin
  if not exists (
    select 1 from public.profiles where id = p_actor and status = 'ATIVO' and role in ('RH', 'ADMINISTRADOR')
  ) then raise exception 'Acesso negado'; end if;

  select * into target from public.benefit_meal_runs where id = p_run_id for update;
  if target.id is null or target.status <> 'RUNNING' or target.triggered_by is distinct from p_actor or target.rate_version_ids is null then
    raise exception 'Atualização inválida ou já concluída';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Funcionários inválidos'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) x where x->>'calculation_version' is distinct from '2'
      or coalesce(x->>'calculation_status', '') not in ('READY', 'PENDING')
      or jsonb_typeof(x->'calculation_notes') is distinct from 'array'
  ) then raise exception 'Versão de cálculo inválida'; end if;

  -- A regra de aprendiz tem valor zero em qualquer data da apuração.
  select coalesce(jsonb_agg(case
    when (x->>'job_title') collate "C" ~* '\mAPRENDIZ(ES)?\M' then x ||
      '{"rate_group":"APRENDIZ","planned_work_days":null,"payable_days":0,"daily_value":0,"amount_due":0,"calculation_status":"READY","calculation_notes":[],"rate_version_id":null}'::jsonb
    else x end), '[]'::jsonb)
  into p_rows from jsonb_array_elements(p_rows) x;

  if target.queried_through < target.period_end and not target.early_closed and exists (
    select 1 from jsonb_array_elements(p_rows) x
    where x->>'calculation_status' = 'READY' and x->>'rate_group' is distinct from 'APRENDIZ'
  ) then raise exception 'Período aberto: valor final ainda não pode ser calculado'; end if;

  if exists (
    select 1 from jsonb_array_elements(p_rows) x
    left join public.benefit_meal_rate_versions v on v.id = nullif(x->>'rate_version_id', '')::uuid
    where nullif(x->>'rate_version_id', '') is not null
      and (v.id is null or not (v.id = any(target.rate_version_ids)) or v.effective_month > target.benefit_month
        or v.rate_group is distinct from x->>'rate_group'
        or v.city is distinct from replace(regexp_replace(btrim(translate(upper(x->>'city'), 'ÁÀÂÃÉÊÍÓÔÕÚÇ', 'AAAAEEIOOOUC')), '\s+', ' ', 'g'), 'PANAMIRIM', 'PARNAMIRIM')
        or v.daily_value is distinct from (x->>'daily_value')::numeric
        or v.fixed_days is distinct from (x->>'planned_work_days')::numeric)
  ) then raise exception 'Valores não correspondem à configuração registrada para esta consulta'; end if;

  select public.complete_benefit_meal_run(p_run_id, p_actor, p_rows, p_events, p_coverage, p_warnings) into result;
  update public.benefit_meal_rows r set
    daily_value = (x->>'daily_value')::numeric,
    planned_work_days = (x->>'planned_work_days')::numeric,
    payable_days = (x->>'payable_days')::numeric,
    amount_due = (x->>'amount_due')::numeric,
    calculation_version = 2,
    calculation_status = x->>'calculation_status',
    calculation_notes = x->'calculation_notes',
    rate_version_id = nullif(x->>'rate_version_id', '')::uuid
  from jsonb_array_elements(p_rows) x where r.run_id = p_run_id and r.snapshot_employee_id = (x->>'employee_id')::uuid;
  return result;
end $$;

create or replace function public.complete_benefit_meal_planned_run(
  p_run_id uuid, p_actor uuid, p_rows jsonb, p_events jsonb, p_coverage jsonb, p_warnings jsonb,
  p_schedule_days jsonb, p_schedule_revision integer
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  target public.benefit_meal_runs;
  max_days integer;
begin
  select * into target from public.benefit_meal_runs where id = p_run_id for update;
  if target.id is null or jsonb_typeof(p_schedule_days) is distinct from 'array'
    or (p_schedule_revision is null and jsonb_array_length(p_schedule_days) <> 0) then
    raise exception 'Escala do benefício inválida';
  end if;

  max_days := extract(day from target.benefit_month + interval '1 month - 1 day');
  if exists (
    select 1 from jsonb_to_recordset(p_schedule_days) as s(employee_id uuid, days integer)
    group by s.employee_id
    having s.employee_id is null or count(*) <> 1 or count(s.days) <> 1 or min(s.days) < 0 or max(s.days) > max_days
  ) then raise exception 'Dias previstos na escala inválidos'; end if;

  -- Validate and save the occurrences and rates using the existing versioned flow.
  perform public.complete_benefit_meal_versioned_run(p_run_id, p_actor, p_rows, p_events, p_coverage, p_warnings);
  update public.benefit_meal_runs set schedule_revision = p_schedule_revision where id = p_run_id;

  with planned as (
    select r.snapshot_employee_id as employee_id, s.days as scheduled, coalesce(o.days, s.days) as days,
      case when o.days is not null then 'MANUAL' else 'ESCALA' end as source,
      (select coalesce(jsonb_agg(item.note order by item.position), '[]'::jsonb)
       from jsonb_array_elements_text(r.calculation_notes) with ordinality as item(note, position)
       where item.note <> 'Dias previstos de trabalho no mês do benefício ainda não definidos.') as notes
    from public.benefit_meal_rows r
    left join jsonb_to_recordset(p_schedule_days) as s(employee_id uuid, days integer) on s.employee_id = r.snapshot_employee_id
    left join public.benefit_meal_workday_overrides o on o.benefit_month = target.benefit_month and o.employee_id = r.snapshot_employee_id
    where r.run_id = p_run_id and r.rate_group not in ('APRENDIZ', 'RECIFE_ESTOQUE_RH') and coalesce(o.days, s.days) is not null
  ), results as (
    select p.*, case when p.notes = '[]'::jsonb and r.issues = '[]'::jsonb and r.employment_status = 'ATIVO'
      and r.deduction_days is not null and r.daily_value is not null and (target.queried_through = target.period_end or target.early_closed)
      then greatest(0, p.days - r.deduction_days) end as payable
    from planned p join public.benefit_meal_rows r on r.run_id = p_run_id and r.snapshot_employee_id = p.employee_id
  )
  update public.benefit_meal_rows r set schedule_work_days = a.scheduled, planned_days_source = a.source,
    planned_work_days = a.days, payable_days = a.payable, amount_due = round(a.payable * r.daily_value, 2),
    calculation_notes = a.notes, calculation_status = case when a.payable is null then 'PENDING' else 'READY' end
  from results a where r.run_id = p_run_id and r.snapshot_employee_id = a.employee_id;

  return p_run_id;
end $$;

-- Preserve the existing service-only execution and the optimized timeout.
revoke all on function public.complete_benefit_meal_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.complete_benefit_meal_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb) to service_role;

revoke all on function public.complete_benefit_meal_versioned_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.complete_benefit_meal_versioned_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb) to service_role;

revoke all on function public.complete_benefit_meal_planned_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb, integer) from public, anon, authenticated;
grant execute on function public.complete_benefit_meal_planned_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb, integer) to service_role;
alter function public.complete_benefit_meal_planned_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb, integer)
  set statement_timeout = '15s';

notify pgrst, 'reload schema';
