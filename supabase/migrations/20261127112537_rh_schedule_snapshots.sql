create table public.rh_schedule_snapshots (
  schedule_month date primary key check (extract(day from schedule_month) = 1),
  schedules jsonb not null check (
    jsonb_typeof(schedules) = 'array' and jsonb_array_length(schedules) > 0
  ),
  revision integer not null default 1 check (revision > 0),
  synced_at timestamptz not null default now(),
  synced_by uuid references public.profiles(id) on delete set null
);

alter table public.rh_schedule_snapshots enable row level security;
revoke all on public.rh_schedule_snapshots from public, anon, authenticated;
grant select on public.rh_schedule_snapshots to authenticated;
grant select, insert, update on public.rh_schedule_snapshots to service_role;

create policy rh_schedule_snapshots_read
  on public.rh_schedule_snapshots for select to authenticated
  using ((select public.is_rh_or_admin()));

create function public.save_rh_schedule_snapshot(
  p_month date,
  p_schedules jsonb,
  p_actor uuid,
  p_expected_revision integer
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare previous public.rh_schedule_snapshots;
begin
  if not exists (
    select 1 from public.profiles
    where id = p_actor and status = 'ATIVO' and role in ('RH', 'ADMINISTRADOR')
  ) then raise exception 'Acesso negado' using errcode = '42501'; end if;

  if p_month is null or extract(day from p_month) <> 1
     or p_expected_revision is null or p_expected_revision < 0
     or jsonb_typeof(p_schedules) is distinct from 'array' then
    raise exception 'Dados da escala inválidos';
  end if;
  if jsonb_array_length(p_schedules) = 0 then raise exception 'A competência está sem escalas'; end if;

  perform pg_advisory_xact_lock(hashtext('rh_schedule_snapshots'), p_month - date '2000-01-01');
  select * into previous from public.rh_schedule_snapshots where schedule_month = p_month;

  if previous.schedules = p_schedules then return false; end if;
  if coalesce(previous.revision, 0) <> p_expected_revision then
    raise exception 'Outra consulta já atualizou esta competência' using errcode = '40001';
  end if;

  if previous.revision is null then
    insert into public.rh_schedule_snapshots (schedule_month, schedules, synced_by)
    values (p_month, p_schedules, p_actor);
  else
    update public.rh_schedule_snapshots
    set schedules = p_schedules, revision = previous.revision + 1, synced_at = now(), synced_by = p_actor
    where schedule_month = p_month;
  end if;
  return true;
end;
$$;

revoke all on function public.save_rh_schedule_snapshot(date, jsonb, uuid, integer) from public, anon, authenticated;
grant execute on function public.save_rh_schedule_snapshot(date, jsonb, uuid, integer) to service_role;
notify pgrst, 'reload schema';
