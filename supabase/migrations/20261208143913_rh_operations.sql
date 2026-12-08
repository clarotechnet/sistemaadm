begin;

create schema rh_benefits_private;
revoke all on schema rh_benefits_private from public, anon, authenticated;
grant usage on schema rh_benefits_private to authenticated;

create table public.benefit_adjustment_history (
  id uuid primary key default gen_random_uuid(),
  competence date not null check (extract(day from competence) = 1),
  kind text not null check (kind in ('MEAL_RATE', 'MEAL_DAYS', 'HEALTH_COPART', 'DENTAL_COPART', 'CLOSING_APPROVED', 'CLOSING_REOPENED', 'SCHEDULE_LINK')),
  subject text not null,
  employee_name text,
  previous_value jsonb,
  new_value jsonb,
  actor_id uuid,
  actor_name text not null,
  changed_at timestamptz not null default clock_timestamp()
);
create index benefit_adjustment_history_recent on public.benefit_adjustment_history (changed_at desc, id desc);
create index benefit_adjustment_history_month on public.benefit_adjustment_history (competence, changed_at desc, id desc);
alter table public.benefit_adjustment_history enable row level security;
revoke all on public.benefit_adjustment_history from public, anon, authenticated, service_role;
grant select on public.benefit_adjustment_history to authenticated;
grant insert on public.benefit_adjustment_history to service_role;
create policy benefit_adjustment_history_read on public.benefit_adjustment_history
  for select to authenticated using ((select public.is_rh_or_admin()));

-- Without a month, return the smallest set that can determine the latest
-- registration. The client still validates legacy coparticipation snapshots.
create function public.list_benefit_plan_candidates(p_kind text, p_month date)
returns setof public.benefit_plan_base_versions
language sql stable security invoker set search_path = ''
as $$
  with versions as (
    select id, cpf, revision, effective_from, metadata,
      case when p_month is null then date '0001-01-01' else effective_from end as rank_month
    from public.benefit_plan_base_versions
    where kind = p_kind
  ), primary_versions as (
    select distinct on (cpf) id, cpf, revision, rank_month
    from versions
    where (p_month is null or effective_from <= p_month)
      and metadata->'coparticipationOnly' is distinct from 'true'::jsonb
    order by cpf, rank_month desc, revision desc
  ), monthly_details as (
    select distinct on (cpf) id
    from versions
    where p_month is not null and metadata ? 'coparticipation'
      and coalesce(metadata->>'coparticipationMonth', to_char(effective_from, 'YYYY-MM')) = to_char(p_month, 'YYYY-MM')
    order by cpf, revision desc
  ), candidates as (
    select id from primary_versions
    union
    select id from monthly_details
    union
    select v.id from versions v left join primary_versions p using (cpf)
    where (p_month is null or v.effective_from <= p_month)
      and v.metadata->'coparticipationOnly' = 'true'::jsonb
      and (p.id is null or (v.rank_month, v.revision) > (p.rank_month, p.revision))
  )
  select v.* from public.benefit_plan_base_versions v join candidates c using (id)
  order by v.effective_from desc, v.revision desc, v.id;
$$;
revoke all on function public.list_benefit_plan_candidates(text, date) from public, anon, authenticated;
grant execute on function public.list_benefit_plan_candidates(text, date) to authenticated;

create function rh_benefits_private.record_meal_rate() returns trigger
language plpgsql security invoker set search_path = ''
as $$
declare prior jsonb;
begin
  select jsonb_build_object('daily_value', v.daily_value, 'fixed_days', v.fixed_days)
  into prior from public.benefit_meal_rate_versions v
  where v.city = new.city and v.rate_group = new.rate_group and v.effective_month <= new.effective_month
    and v.revision < new.revision
  order by v.effective_month desc, v.revision desc limit 1;
  insert into public.benefit_adjustment_history
    (competence, kind, subject, previous_value, new_value, actor_id, actor_name)
  values (new.effective_month, 'MEAL_RATE', new.city || ' · ' || new.rate_group, prior,
    jsonb_build_object('daily_value', new.daily_value, 'fixed_days', new.fixed_days),
    new.created_by, new.created_by_name);
  return new;
end;
$$;
revoke all on function rh_benefits_private.record_meal_rate() from public, anon, authenticated;
create trigger record_meal_rate after insert on public.benefit_meal_rate_versions
  for each row execute function rh_benefits_private.record_meal_rate();

create function rh_benefits_private.record_plan_copart() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  month_text text := coalesce(new.metadata->>'coparticipationMonth', to_char(new.effective_from, 'YYYY-MM'));
  amount jsonb := nullif(new.metadata->'coparticipation', 'null'::jsonb);
  prior jsonb;
begin
  if not (new.metadata ? 'coparticipation') or month_text !~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$' then
    return new;
  end if;
  select nullif(v.metadata->'coparticipation', 'null'::jsonb) into prior
  from public.benefit_plan_base_versions v
  where v.kind = new.kind and v.cpf = new.cpf and v.revision < new.revision and v.metadata ? 'coparticipation'
    and coalesce(v.metadata->>'coparticipationMonth', to_char(v.effective_from, 'YYYY-MM')) = month_text
  order by v.revision desc limit 1;
  if amount is distinct from prior then
    insert into public.benefit_adjustment_history
      (competence, kind, subject, employee_name, previous_value, new_value, actor_id, actor_name)
    values ((month_text || '-01')::date, case new.kind when 'health' then 'HEALTH_COPART' else 'DENTAL_COPART' end,
      new.plan_name, new.employee_name, prior, amount, new.created_by, new.created_by_name);
  end if;
  return new;
end;
$$;
revoke all on function rh_benefits_private.record_plan_copart() from public, anon, authenticated;
create trigger record_plan_copart after insert on public.benefit_plan_base_versions
  for each row execute function rh_benefits_private.record_plan_copart();

create function public.save_benefit_meal_workday(p_month date, p_employee uuid, p_days integer, p_actor uuid)
returns void language plpgsql security invoker set search_path = ''
as $$
declare actor_name text; employee_name text; prior integer;
begin
  select full_name into actor_name from public.profiles
  where id = p_actor and status = 'ATIVO' and role in ('ADMINISTRADOR', 'RH');
  if not found then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if p_month is null or extract(day from p_month) <> 1 or p_month < date '1900-01-01'
      or (p_days is not null and p_days not between 0 and extract(day from p_month + interval '1 month - 1 day')) then
    raise exception 'Mês ou quantidade de dias inválida';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('meal-workdays:' || p_month::text || ':' || p_employee::text, 0));
  select full_name into employee_name from public.employees where id = p_employee;
  if not found then raise exception 'Funcionário não encontrado'; end if;
  select days into prior from public.benefit_meal_workday_overrides
  where benefit_month = p_month and employee_id = p_employee for update;
  if prior is not distinct from p_days then return; end if;
  if p_days is null then
    delete from public.benefit_meal_workday_overrides where benefit_month = p_month and employee_id = p_employee;
  else
    insert into public.benefit_meal_workday_overrides (benefit_month, employee_id, days, updated_by, updated_at)
    values (p_month, p_employee, p_days, p_actor, clock_timestamp())
    on conflict (benefit_month, employee_id) do update
    set days = excluded.days, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;
  insert into public.benefit_adjustment_history
    (competence, kind, subject, employee_name, previous_value, new_value, actor_id, actor_name)
  values (p_month, 'MEAL_DAYS', 'Dias previstos manuais', employee_name, to_jsonb(prior), to_jsonb(p_days), p_actor, actor_name);
end;
$$;
revoke all on function public.save_benefit_meal_workday(date, uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.save_benefit_meal_workday(date, uuid, integer, uuid) to service_role;

create table public.rh_schedule_employee_links (
  schedule_login text primary key check (schedule_login = upper(btrim(schedule_login)) and length(schedule_login) between 1 and 120),
  employee_id uuid not null unique references public.employees(id) on delete cascade,
  updated_by uuid,
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.rh_schedule_employee_links enable row level security;
revoke all on public.rh_schedule_employee_links from public, anon, authenticated, service_role;
grant select on public.rh_schedule_employee_links to authenticated, service_role;
create policy rh_schedule_employee_links_read on public.rh_schedule_employee_links
  for select to authenticated using ((select public.is_rh_or_admin()));

create function rh_benefits_private.save_schedule_employee_link(
  p_month date, p_revision integer, p_login text, p_employee uuid, p_previous_employee uuid
) returns void language plpgsql security definer set search_path = ''
as $$
declare
  login_key text := upper(btrim(p_login));
  actor_id uuid := auth.uid();
  actor_name text;
  prior uuid;
  prior_name text;
  employee_name text;
  available integer;
begin
  if actor_id is null or not public.is_rh_or_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if login_key is null or length(login_key) not between 1 and 120 then raise exception 'Login inválido'; end if;
  select full_name into actor_name from public.profiles where id = actor_id;
  perform pg_advisory_xact_lock(hashtext('rh_schedule_snapshots'), p_month - date '2000-01-01');
  select count(*) into available from public.rh_schedule_snapshots snap
  cross join lateral jsonb_array_elements(snap.schedules) s
  cross join lateral jsonb_array_elements(s->'people') p
  where snap.schedule_month = p_month and snap.revision = p_revision and upper(btrim(p->>'login')) = login_key;
  if available = 0 or (p_employee is not null and available <> 1) then
    raise exception 'O login precisa aparecer uma vez na escala atual. Recarregue a competência ou confira o cadastro em Supervisores.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('rh-schedule-link:' || login_key, 0));
  select employee_id into prior from public.rh_schedule_employee_links where schedule_login = login_key;
  if prior is distinct from p_previous_employee then raise exception 'O vínculo mudou. Recarregue os vínculos para continuar.' using errcode = '40001'; end if;
  if prior is not distinct from p_employee then return; end if;
  select full_name into prior_name from public.employees where id = prior;
  if p_employee is null then
    delete from public.rh_schedule_employee_links where schedule_login = login_key;
  else
    select full_name into employee_name from public.employees where id = p_employee;
    if not found then raise exception 'Funcionário não encontrado'; end if;
    insert into public.rh_schedule_employee_links (schedule_login, employee_id, updated_by)
    values (login_key, p_employee, actor_id)
    on conflict (schedule_login) do update set employee_id = excluded.employee_id,
      updated_by = excluded.updated_by, updated_at = clock_timestamp();
  end if;
  insert into public.benefit_adjustment_history
    (competence, kind, subject, employee_name, previous_value, new_value, actor_id, actor_name)
  values (p_month, 'SCHEDULE_LINK', login_key, coalesce(employee_name, prior_name),
    to_jsonb(prior_name), to_jsonb(employee_name), actor_id, actor_name);
exception when unique_violation then
  raise exception 'Este funcionário já está vinculado a outro login da escala.' using errcode = '23505';
end;
$$;
revoke all on function rh_benefits_private.save_schedule_employee_link(date, integer, text, uuid, uuid) from public, anon, authenticated;
grant execute on function rh_benefits_private.save_schedule_employee_link(date, integer, text, uuid, uuid) to authenticated;

create function public.save_rh_schedule_employee_link(
  p_month date, p_revision integer, p_login text, p_employee uuid, p_previous_employee uuid
) returns void language sql security invoker set search_path = ''
as $$
  select rh_benefits_private.save_schedule_employee_link(p_month, p_revision, p_login, p_employee, p_previous_employee);
$$;
revoke all on function public.save_rh_schedule_employee_link(date, integer, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.save_rh_schedule_employee_link(date, integer, text, uuid, uuid) to authenticated;

create view public.benefit_adjustments_feed with (security_invoker = true) as
  select id, competence, kind, subject, employee_name, previous_value, new_value, actor_name, changed_at
  from public.benefit_adjustment_history
  union all
  select h.id, h.competence, 'MAINTENANCE', 'Manutenção de veículo', b.employee_name,
    to_jsonb(h.previous_days), to_jsonb(h.new_days), h.recorded_by_name, h.recorded_at
  from public.benefit_aggregation_maintenance_history h
  left join public.benefit_aggregation_base b on b.id = h.aggregation_id;
revoke all on public.benefit_adjustments_feed from public, anon, authenticated;
grant select on public.benefit_adjustments_feed to authenticated;

create table public.benefit_aggregation_closings (
  id uuid primary key default gen_random_uuid(),
  competence date not null check (extract(day from competence) = 1),
  revision integer not null check (revision > 0),
  approved_at timestamptz not null default clock_timestamp(),
  approved_by uuid not null,
  approved_by_name text not null,
  reopened_at timestamptz,
  reopened_by uuid,
  reopened_by_name text,
  snapshot_rows jsonb not null check (jsonb_typeof(snapshot_rows) = 'array'),
  sources jsonb not null check (jsonb_typeof(sources) = 'object'),
  row_count integer not null check (row_count > 0),
  unique (competence, revision)
);
create unique index benefit_aggregation_one_approved on public.benefit_aggregation_closings (competence)
  where reopened_at is null;
alter table public.benefit_aggregation_closings enable row level security;
revoke all on public.benefit_aggregation_closings from public, anon, authenticated, service_role;
grant select on public.benefit_aggregation_closings to authenticated;
create policy benefit_aggregation_closings_read on public.benefit_aggregation_closings
  for select to authenticated using ((select public.is_rh_or_admin()));

create function public.get_benefit_aggregation_draft(p_competence date)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with snapshot as (
    select coalesce(jsonb_agg(
      to_jsonb(m) || jsonb_build_object(
        'fleet_maintenance_days', f.days, 'fleet_synced_at', f.synced_at, 'fleet_run_id', f.run_id,
        'maintenance_is_manual', o.aggregation_id is not null
      ) order by m.id), '[]'::jsonb) as rows
    from public.benefit_aggregation_monthly m
    left join public.benefit_aggregation_fleet_days f using (competence, aggregation_id)
    left join public.benefit_aggregation_monthly_overrides o using (competence, aggregation_id)
    where m.competence = p_competence
  )
  select jsonb_build_object('rows', rows, 'signature', md5(rows::text)) from snapshot;
$$;
revoke all on function public.get_benefit_aggregation_draft(date) from public, anon, authenticated;
grant execute on function public.get_benefit_aggregation_draft(date) to authenticated;

create function rh_benefits_private.change_aggregation_closing(
  p_competence date, p_signature text, p_reopen_id uuid
) returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  actor_name text;
  closing_id uuid;
  revision_number integer;
  draft jsonb;
  source_refs jsonb;
begin
  if actor_id is null or not public.is_rh_or_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if p_competence is null or extract(day from p_competence) <> 1 then raise exception 'Competência inválida'; end if;
  select full_name into actor_name from public.profiles where id = actor_id;
  perform pg_advisory_xact_lock(hashtextextended('frota-rh:' || p_competence::text, 0));

  if p_reopen_id is not null then
    update public.benefit_aggregation_closings set reopened_at = clock_timestamp(),
      reopened_by = actor_id, reopened_by_name = actor_name
    where id = p_reopen_id and competence = p_competence and reopened_at is null
    returning id, revision into closing_id, revision_number;
    if not found then raise exception 'A versão aprovada mudou. Recarregue o fechamento.' using errcode = '40001'; end if;
  else
    if exists (select 1 from public.benefit_aggregation_closings where competence = p_competence and reopened_at is null) then
      raise exception 'Já existe uma versão aprovada para esta competência. Recarregue o fechamento.';
    end if;
    draft := public.get_benefit_aggregation_draft(p_competence);
    if jsonb_array_length(draft->'rows') = 0 then raise exception 'A competência está sem apuração para aprovar'; end if;
    if p_signature is distinct from draft->>'signature' then
      raise exception 'A apuração mudou desde a última leitura. Recarregue e revise antes de aprovar.' using errcode = '40001';
    end if;
    select jsonb_build_object(
      'quark_run', (select to_jsonb(r) from public.benefit_aggregation_sync_runs r
        where r.competence = p_competence and r.status = 'SUCCESS' order by r.completed_at desc nulls last limit 1),
      'quark_attempt', (select to_jsonb(r) from public.benefit_aggregation_sync_runs r
        where r.competence = p_competence order by r.started_at desc, r.id desc limit 1),
      'fleet_run', (select to_jsonb(r) from public.benefit_aggregation_fleet_sync_runs r
        where r.competence = p_competence and r.status = 'SUCCESS' order by r.completed_at desc nulls last limit 1),
      'payroll_sources', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'label', s.label, 'file_name', s.file_name, 'file_hash', s.file_hash,
        'payroll_import_id', s.payroll_import_id, 'updated_at', s.updated_at
      ) order by s.id) from public.payroll_sources s
        join public.payroll_imports p on p.id = s.payroll_import_id
        where p.competence = to_char(p_competence, 'MM/YYYY')), '[]'::jsonb)
    ) into source_refs;
    select coalesce(max(revision), 0) + 1 into revision_number from public.benefit_aggregation_closings
    where competence = p_competence;
    insert into public.benefit_aggregation_closings
      (competence, revision, approved_by, approved_by_name, snapshot_rows, sources, row_count)
    values (p_competence, revision_number, actor_id, actor_name, draft->'rows', source_refs, jsonb_array_length(draft->'rows'))
    returning id into closing_id;
  end if;
  insert into public.benefit_adjustment_history
    (competence, kind, subject, previous_value, new_value, actor_id, actor_name)
  values (p_competence, case when p_reopen_id is null then 'CLOSING_APPROVED' else 'CLOSING_REOPENED' end,
    'Agregamento · Versão ' || revision_number, to_jsonb(case when p_reopen_id is null then 'Em revisão' else 'Aprovado' end),
    to_jsonb(case when p_reopen_id is null then 'Aprovado' else 'Reaberto' end), actor_id, actor_name);
  return closing_id;
end;
$$;
revoke all on function rh_benefits_private.change_aggregation_closing(date, text, uuid) from public, anon, authenticated;
grant execute on function rh_benefits_private.change_aggregation_closing(date, text, uuid) to authenticated;

create function public.change_benefit_aggregation_closing(p_competence date, p_signature text, p_reopen_id uuid)
returns uuid language sql security invoker set search_path = ''
as $$
  select rh_benefits_private.change_aggregation_closing(p_competence, p_signature, p_reopen_id);
$$;
revoke all on function public.change_benefit_aggregation_closing(date, text, uuid) from public, anon, authenticated;
grant execute on function public.change_benefit_aggregation_closing(date, text, uuid) to authenticated;

create function public.get_aggregation_overview(p_competence date)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with approved as (
    select revision, snapshot_rows from public.benefit_aggregation_closings
    where competence = p_competence and reopened_at is null
  ), amounts as (
    select (row->>'base_value')::numeric as base, (row->>'amount_due')::numeric as amount
    from approved cross join lateral jsonb_array_elements(snapshot_rows) row
    union all
    select base_value, amount_due from public.benefit_aggregation_monthly
    where competence = p_competence and not exists (select 1 from approved)
  )
  select jsonb_build_object('rows', count(*), 'differences', count(*) filter (where base <> amount),
    'approvedRevision', (select revision from approved))
  from amounts;
$$;
revoke all on function public.get_aggregation_overview(date) from public, anon, authenticated;
grant execute on function public.get_aggregation_overview(date) to authenticated;

alter table public.benefit_aggregation_sync_runs
  drop constraint benefit_aggregation_sync_runs_status_check,
  add constraint benefit_aggregation_sync_runs_status_check check (status in ('RUNNING', 'SUCCESS', 'PARTIAL', 'ERROR')),
  add column unit_coverage jsonb not null default '[]'::jsonb check (jsonb_typeof(unit_coverage) = 'array'),
  add column checkpoint_version boolean not null default false;
create index benefit_aggregation_sync_runs_month on public.benefit_aggregation_sync_runs (competence, started_at desc, id desc);
create unique index benefit_aggregation_one_quark_run on public.benefit_aggregation_sync_runs (competence)
  where status = 'RUNNING' and checkpoint_version;

create table public.benefit_aggregation_quark_units (
  run_id uuid not null references public.benefit_aggregation_sync_runs(id) on delete cascade,
  unit_id text not null,
  roster_key text not null check (roster_key ~ '^[a-f0-9]{64}$'),
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  primary key (run_id, unit_id)
);
alter table public.benefit_aggregation_quark_units enable row level security;
revoke all on public.benefit_aggregation_quark_units from public, anon, authenticated, service_role;
grant select, insert, update on public.benefit_aggregation_quark_units to service_role;

create function public.finish_benefit_aggregation_quark_run(
  p_run uuid, p_actor uuid, p_events jsonb, p_coverage jsonb, p_warning text, p_partial boolean
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare target public.benefit_aggregation_sync_runs; saved jsonb;
begin
  select * into target from public.benefit_aggregation_sync_runs where id = p_run for update;
  if target.id is null or target.status <> 'RUNNING' or not target.checkpoint_version
      or target.triggered_by is distinct from p_actor then raise exception 'Consulta inválida ou já concluída'; end if;
  if jsonb_typeof(p_coverage) is distinct from 'array' or jsonb_typeof(p_events) is distinct from 'array'
      or p_partial is null then raise exception 'Cobertura da consulta inválida'; end if;
  if not p_partial then
    perform pg_advisory_xact_lock(hashtextextended('frota-rh:' || target.competence::text, 0));
    if exists (select 1 from public.benefit_aggregation_closings where competence = target.competence and reopened_at is null) then
      raise exception 'Reabra o fechamento antes de atualizar esta competência.';
    end if;
    saved := public.save_benefit_aggregation_month(p_actor, target.competence, p_events);
  end if;
  update public.benefit_aggregation_sync_runs
  set status = case when p_partial then 'PARTIAL' else 'SUCCESS' end,
      processed_count = coalesce((saved->>'rows')::integer, 0),
      absence_events = (select count(*) from jsonb_array_elements(p_events) event where event->>'event_type' = 'FALTA'),
      medical_events = (select count(*) from jsonb_array_elements(p_events) event where event->>'event_type' = 'ATESTADO'),
      vacation_events = (select count(*) from jsonb_array_elements(p_events) event where event->>'event_type' = 'FERIAS'),
      unit_coverage = p_coverage, warning_message = nullif(left(p_warning, 4000), ''), completed_at = clock_timestamp()
  where id = p_run;
  return coalesce(saved, jsonb_build_object('rows', 0, 'events', 0));
end;
$$;
revoke all on function public.finish_benefit_aggregation_quark_run(uuid, uuid, jsonb, jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.finish_benefit_aggregation_quark_run(uuid, uuid, jsonb, jsonb, text, boolean) to service_role;

notify pgrst, 'reload schema';
commit;
