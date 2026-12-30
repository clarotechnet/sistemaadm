begin;

-- A quantidade deve ser definida pelo RH. Participantes já cadastrados ficam pendentes até a edição.
alter table public.benefit_km_base add column liters numeric(7,3)
  constraint benefit_km_liters_valid check (liters > 0 and liters < 10000);
grant insert (liters), update (liters) on public.benefit_km_base to authenticated;

-- p_reference é o último dia da conferência, inclusive.
create function rh_frota_private.km_period(p_reference date, p_start date)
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
  if p_start is null or p_reference is null or p_start not between p_reference-6 and p_reference
    or p_reference > (now() at time zone 'America/Fortaleza')::date then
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
    'application/json',jsonb_build_object('p_reference',p_reference,'p_start',p_start,'p_cpfs',v_cpfs)::text
  )::extensions.http_request) h;
  IF v_status IS DISTINCT FROM 200 THEN RAISE EXCEPTION 'Frota respondeu HTTP %',v_status; END IF;
  v_result := v_content::jsonb;
  if v_result->>'start' is distinct from p_start::text or v_result->>'reference' is distinct from p_reference::text
    or jsonb_typeof(v_result->'days') is distinct from 'array'
    or coalesce(v_result->>'unlinked','') !~ '^[0-9]{1,7}$'
    or jsonb_array_length(v_result->'days')>cardinality(v_cpfs)*(p_reference-p_start+1) then
    raise exception 'Resposta inválida da Frota para o KM.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_result->'days') d
    where not coalesce((d->>'cpf')=any(v_cpfs),false)
      or (d->>'day')::date not between p_start and p_reference or d->>'day' is null
      or jsonb_typeof(d->'conflict') is distinct from 'boolean'
  ) then raise exception 'Movimentação inválida da Frota para o KM.'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('employee_id',e.id,'day',d->>'day','conflict',d->'conflict')),'[]')
    into v_entries
  from jsonb_array_elements(v_result->'days') d
    join public.employees e on e.cpf = d->>'cpf'
    join public.benefit_km_base k on k.employee_id=e.id and k.active;

  return jsonb_build_object('start',p_start,'reference',p_reference,'days',v_entries,
    'unlinked',(v_result->>'unlinked')::integer,'checked_at',clock_timestamp());
end;
$fn$;
revoke all on function rh_frota_private.km_period(date,date) from public, anon, authenticated;
grant execute on function rh_frota_private.km_period(date,date) to authenticated;
create function public.get_benefit_km_fleet(p_reference date, p_start date)
returns jsonb language sql security invoker set search_path = ''
as $$ select rh_frota_private.km_period(p_reference,p_start) $$;
revoke all on function public.get_benefit_km_fleet(date,date) from public, anon, authenticated;
grant execute on function public.get_benefit_km_fleet(date,date) to authenticated;

-- Preserva a assinatura anterior para as telas já abertas.
create or replace function rh_frota_private.km_week(p_reference date)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select rh_frota_private.km_period(p_reference,p_reference-6) $$;

notify pgrst, 'reload schema';
commit;
