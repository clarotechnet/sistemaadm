begin;

-- O fim da conferência continua inclusivo. Limite o recorte a uma semana.
create function frota_rh_private.export_km_period(p_reference date, p_cpfs text[], p_start date)
returns jsonb language plpgsql stable security definer set search_path = ''
as $fn$
declare
  v_today date := (now() at time zone 'America/Fortaleza')::date;
  v_token text := coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb ->> 'x-frota-integration-key';
  v_result jsonb;
begin
  if v_token is null or v_token !~ '^[0-9a-f]{64}$' or not exists (
    select 1 from frota_rh_private.integration_auth c
    where c.name='rh_maintenance' and c.enabled
      and c.token_sha256=encode(sha256(convert_to(v_token,'UTF8')),'hex')
  ) then raise exception 'Integração não autorizada' using errcode='42501'; end if;

  if p_reference is null or p_reference > v_today or p_start is null or p_start not between p_reference-6 and p_reference
    or coalesce(cardinality(p_cpfs),0) not between 1 and 1000
    or exists(select 1 from unnest(p_cpfs) c where c is null or c !~ '^[0-9]{11}$') then
    raise exception 'Parâmetros inválidos para o KM' using errcode='22023';
  end if;

  -- A devolução encerra o empréstimo. Uma retirada e devolução no mesmo dia vale uma diária.
  -- Empréstimo aberto é considerado até o corte, inclusive. Nunca consulta além de hoje.
  with periods as (
    select p.cpf, p.start_day,
      case when p.is_open then p_reference+1 else p.end_exclusive end as end_exclusive,
      p.has_conflict,
      coalesce(r.technician_id<>p.technician_id,false) as different_return
    from frota_rh_private.periods(least(p_reference+1,v_today)) p
    join public.inspections s on s.id=p.inspection_id
    left join lateral (
      select i.technician_id from public.inspections i
      where i.vehicle_id=p.vehicle_id and i.status='enviada' and i.inspection_type='entrada'
        and coalesce(i.actual_return_date,(i.captured_at at time zone 'America/Fortaleza')::date)=p.return_day
        and (p.return_day,i.captured_at,i.id)>(p.start_day,s.captured_at,s.id)
      order by i.captured_at,i.id limit 1
    ) r on true
    where p.start_day<=p_reference and (p.is_open or p.end_exclusive>p_start)
      and (p.cpf is null or p.cpf=any(p_cpfs))
  ), daily as (
    select p.cpf, d.day::date as day, bool_or(p.has_conflict or p.different_return) as conflict
    from periods p cross join lateral generate_series(
      greatest(p.start_day,p_start)::timestamp,
      least(p.end_exclusive-1,p_reference)::timestamp,interval '1 day'
    ) d(day)
    where p.cpf is not null group by p.cpf,d.day
  )
  select jsonb_build_object(
    'start',p_start,'reference',p_reference,
    'days',coalesce((select jsonb_agg(jsonb_build_object('cpf',cpf,'day',day,'conflict',conflict) order by cpf,day) from daily),'[]'::jsonb),
    'unlinked',(select count(*) from periods where cpf is null)
  ) into v_result;
  return v_result;
end;
$fn$;
revoke all on function frota_rh_private.export_km_period(date,text[],date) from public,anon,authenticated;
grant execute on function frota_rh_private.export_km_period(date,text[],date) to anon;

create function public.fc_export_rh_km(p_reference date, p_cpfs text[], p_start date)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select frota_rh_private.export_km_period(p_reference,p_cpfs,p_start) $$;
revoke all on function public.fc_export_rh_km(date,text[],date) from public,anon,authenticated;
grant execute on function public.fc_export_rh_km(date,text[],date) to anon;
-- Mantém as chamadas semanais de versões anteriores do RH.
create or replace function frota_rh_private.export_km_week(p_reference date, p_cpfs text[])
returns jsonb language sql stable security invoker set search_path = ''
as $$ select frota_rh_private.export_km_period(p_reference,p_cpfs,p_reference-6) $$;

notify pgrst,'reload schema';
commit;
