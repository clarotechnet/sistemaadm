create table public.benefit_meal_workday_overrides (
  benefit_month date not null check (extract(day from benefit_month) = 1 and benefit_month between date '1900-01-01' and date '9999-12-01'),
  employee_id uuid not null references public.employees(id) on delete cascade,
  days integer not null check (days between 0 and extract(day from benefit_month + interval '1 month - 1 day')),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (benefit_month, employee_id)
);
create index benefit_meal_workday_overrides_employee on public.benefit_meal_workday_overrides(employee_id);
create index benefit_meal_workday_overrides_actor on public.benefit_meal_workday_overrides(updated_by);
alter table public.benefit_meal_workday_overrides enable row level security;
revoke all on public.benefit_meal_workday_overrides from public, anon, authenticated;
grant select on public.benefit_meal_workday_overrides to authenticated;
grant select, insert, update, delete on public.benefit_meal_workday_overrides to service_role;
create policy benefit_meal_workdays_read on public.benefit_meal_workday_overrides for select to authenticated
  using ((select public.is_rh_or_admin()));

alter table public.benefit_meal_runs add column schedule_revision int check (schedule_revision > 0);
alter table public.benefit_meal_rows
  add column schedule_work_days integer check (schedule_work_days between 0 and 31),
  add column planned_days_source text,
  add constraint benefit_meal_workdays_source_consistency check (coalesce(
    (planned_days_source is null and schedule_work_days is null)
    or (calculation_version = 2 and rate_group not in ('APRENDIZ', 'RECIFE_ESTOQUE_RH')
      and planned_work_days between 0 and 31 and planned_work_days = trunc(planned_work_days)
      and (planned_days_source = 'MANUAL' or (planned_days_source = 'ESCALA' and planned_work_days = schedule_work_days))), false));

alter table public.benefit_meal_rows
  drop constraint benefit_meal_v2_consistency,
  add constraint benefit_meal_v2_consistency check (
    calculation_version is distinct from 2 or coalesce(case
      when rate_group = 'APRENDIZ' then
        job_title collate "C" ~* '\mAPRENDIZ(ES)?\M'
        and rate_version_id is null and calculation_status = 'READY'
        and planned_work_days is null and payable_days = 0 and daily_value = 0 and amount_due = 0
      else
        (rate_version_id is null and daily_value is null and (planned_work_days is null or planned_days_source is not null)
          and payable_days is null and amount_due is null and calculation_status = 'PENDING')
        or (rate_version_id is not null and daily_value is not null and daily_value >= 0
          and (planned_work_days is null or planned_work_days between 1 and 31 or (planned_days_source is not null and planned_work_days = 0))
          and ((calculation_status = 'PENDING' and payable_days is null and amount_due is null)
            or (calculation_status = 'READY' and employment_status = 'ATIVO' and absence_days is not null and medical_days is not null
              and overlap_days = 0 and deduction_days is not null and planned_work_days is not null and payable_days is not null and amount_due is not null
              and payable_days = greatest(0, planned_work_days - deduction_days) and amount_due = round(payable_days * daily_value, 2)
              and jsonb_array_length(issues) = 0 and jsonb_array_length(calculation_notes) = 0)))
    end, false)
  );

create function public.complete_benefit_meal_planned_run(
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
      and r.deduction_days is not null and r.daily_value is not null and target.queried_through = target.period_end
      then greatest(0, p.days - r.deduction_days) end as payable
    from planned p join public.benefit_meal_rows r on r.run_id = p_run_id and r.snapshot_employee_id = p.employee_id
  )
  update public.benefit_meal_rows r set schedule_work_days = a.scheduled, planned_days_source = a.source,
    planned_work_days = a.days, payable_days = a.payable, amount_due = round(a.payable * r.daily_value, 2),
    calculation_notes = a.notes, calculation_status = case when a.payable is null then 'PENDING' else 'READY' end
  from results a where r.run_id = p_run_id and r.snapshot_employee_id = a.employee_id;

  return p_run_id;
end $$;

revoke all on function public.complete_benefit_meal_planned_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb, integer) from public, anon, authenticated;
grant execute on function public.complete_benefit_meal_planned_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb, integer) to service_role;
comment on column public.benefit_meal_rows.planned_work_days is 'Dias previstos do mês do benefício, com base fixa aprovada, escala oficial ou ajuste manual.';
comment on column public.benefit_meal_rows.schedule_work_days is 'Dias da escala capturados nesta consulta, inclusive quando o ajuste manual prevalece.';
notify pgrst, 'reload schema';
