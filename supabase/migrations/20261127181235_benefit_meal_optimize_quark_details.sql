create or replace function public.carry_benefit_meal_quark_details()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  -- Resolve the saved fields once before looking up rows in the new run.
  with prior_details as materialized (
    select saved.snapshot_employee_id, saved.cpf, saved.quark_details,
      prior.id as run_id, prior.started_at, prior.queried_through
    from public.benefit_meal_runs prior
    join public.benefit_meal_rows saved on saved.run_id = prior.id
    where prior.id <> new.id and prior.status in ('SUCCESS', 'PARTIAL')
      and prior.period_start = new.period_start and prior.period_end = new.period_end
      and prior.benefit_month = new.benefit_month and saved.quark_details is not null
  ), latest as (
    select distinct on (saved.snapshot_employee_id, saved.cpf, item.field)
      saved.snapshot_employee_id, saved.cpf, item.field, item.detail
    from prior_details saved
    cross join lateral (values
      ('benefit', saved.quark_details->'benefit', 'options'),
      ('absences', saved.quark_details->'absences', 'entries')
    ) as item(field, detail, list_key)
    where jsonb_typeof(item.detail->item.list_key) = 'array'
      and jsonb_typeof(item.detail->'checked_at') = 'string'
      and (item.field = 'benefit' or saved.queried_through = new.queried_through)
    order by saved.snapshot_employee_id, saved.cpf, item.field, item.detail->>'checked_at' desc, saved.started_at desc, saved.run_id desc
  ), copies as materialized (
    select snapshot_employee_id, cpf, jsonb_object_agg(field, detail) as details
    from latest group by snapshot_employee_id, cpf
  )
  update public.benefit_meal_rows destination
  set quark_details = jsonb_build_object('updated_at', new.completed_at, 'benefit', null, 'absences', null) || copies.details
  from copies
  where destination.run_id = new.id
    and destination.snapshot_employee_id = copies.snapshot_employee_id and destination.cpf = copies.cpf
    and destination.quark_details is null;

  return new;
end $$;

alter function public.complete_benefit_meal_planned_run(uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb, integer)
  set statement_timeout = '15s';
notify pgrst, 'reload schema';
