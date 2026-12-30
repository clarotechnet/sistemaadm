begin;

-- O cadastro de funcionários continua sendo a fonte de nome, CPF, setor e cidade.
create table public.benefit_km_base (
  employee_id uuid primary key references public.employees(id) on delete restrict,
  plate text not null check (plate ~ '^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$'),
  active boolean not null default true,
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid default auth.uid()
);
alter table public.benefit_km_base enable row level security;
revoke all on public.benefit_km_base from public, anon, authenticated;
grant select, insert (employee_id,plate,active), update (plate,active) on public.benefit_km_base to authenticated;
grant select on public.benefit_km_base to service_role;
create policy benefit_km_base_access on public.benefit_km_base for all to authenticated
  using ((select public.is_rh_or_admin())) with check ((select public.is_rh_or_admin()));

create function rh_frota_private.km_stamp()
returns trigger language plpgsql security invoker set search_path = '' as $fn$
begin
  new.updated_at := clock_timestamp();
  new.updated_by := auth.uid();
  return new;
end;
$fn$;
revoke all on function rh_frota_private.km_stamp() from public,anon,authenticated;
create trigger km_stamp before insert or update on public.benefit_km_base
  for each row execute function rh_frota_private.km_stamp();

-- A conexão com a Frota usa a mesma credencial privada do Agregamento.
-- Consulta só a semana e os participantes do KM. O navegador recebe os IDs do RH.
create function rh_frota_private.km_week(p_reference date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $fn$
declare
  v_config rh_frota_private.config;
  v_cpfs text[];
  v_status integer;
  v_content text;
  v_result jsonb;
  v_entries jsonb;
begin
  perform rh_frota_private.assert_actor();
  if p_reference is null or p_reference > (now() at time zone 'America/Fortaleza')::date then
    raise exception 'Data de referência inválida.' using errcode='22023';
  end if;
  select array_agg(e.cpf order by e.cpf) into v_cpfs
  from public.benefit_km_base k join public.employees e on e.id=k.employee_id
  where k.active and e.status='ATIVO';
  if coalesce(cardinality(v_cpfs),0)=0 then raise exception 'Cadastre os participantes do KM primeiro.'; end if;
  SELECT * INTO v_config FROM rh_frota_private.config c WHERE c.id AND c.enabled;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conexao com a Frota nao configurada'; END IF;
  PERFORM set_config('http.curlopt_timeout_ms','8000',true);
  PERFORM set_config('http.curlopt_connecttimeout_ms','2000',true);
  SELECT h.status,h.content INTO v_status,v_content FROM extensions.http((
    'POST','https://nnnxoahckszsgtsfbsdx.supabase.co/rest/v1/rpc/fc_export_rh_km',
    ARRAY[extensions.http_header('apikey',v_config.publishable_key),
      extensions.http_header('X-Frota-Integration-Key',v_config.integration_token)],
    'application/json',jsonb_build_object('p_reference',p_reference,'p_cpfs',v_cpfs)::text
  )::extensions.http_request) h;
  IF v_status IS DISTINCT FROM 200 THEN RAISE EXCEPTION 'Frota respondeu HTTP %',v_status; END IF;
  v_result := v_content::jsonb;
  if v_result->>'reference' is distinct from p_reference::text
    or jsonb_typeof(v_result->'days') is distinct from 'array'
    or coalesce(v_result->>'unlinked','') !~ '^[0-9]{1,7}$'
    or jsonb_array_length(v_result->'days')>cardinality(v_cpfs)*7 then
    raise exception 'Resposta inválida da Frota para o KM.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_result->'days') d
    where not coalesce((d->>'cpf')=any(v_cpfs),false)
      or (d->>'day')::date not between p_reference-6 and p_reference or d->>'day' is null
      or jsonb_typeof(d->'conflict') is distinct from 'boolean'
  ) then raise exception 'Movimentação inválida da Frota para o KM.'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('employee_id',e.id,'day',d->>'day','conflict',d->'conflict')),'[]')
    into v_entries
  from jsonb_array_elements(v_result->'days') d
    join public.employees e on e.cpf = d->>'cpf'
    join public.benefit_km_base k on k.employee_id=e.id and k.active;

  return jsonb_build_object('reference',p_reference,'days',v_entries,
    'unlinked',(v_result->>'unlinked')::integer,'checked_at',clock_timestamp());
end;
$fn$;
revoke all on function rh_frota_private.km_week(date) from public, anon, authenticated;
grant execute on function rh_frota_private.km_week(date) to authenticated;
create function public.get_benefit_km_fleet(p_reference date)
returns jsonb language sql security invoker set search_path = ''
as $$ select rh_frota_private.km_week(p_reference) $$;
revoke all on function public.get_benefit_km_fleet(date) from public, anon, authenticated;
grant execute on function public.get_benefit_km_fleet(date) to authenticated;

notify pgrst, 'reload schema';
commit;
