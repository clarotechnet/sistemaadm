create function public.carry_benefit_meal_quark_details()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  -- Each field can have been consulted successfully in a different version.
  with latest as (
    select distinct on (saved.snapshot_employee_id, item.field)
      saved.snapshot_employee_id, item.field, item.detail
    from public.benefit_meal_runs prior
    join public.benefit_meal_rows saved on saved.run_id = prior.id
    join public.benefit_meal_rows destination on destination.run_id = new.id
      and destination.snapshot_employee_id = saved.snapshot_employee_id and destination.cpf = saved.cpf
    cross join lateral (values
      ('benefit', saved.quark_details->'benefit', 'options'),
      ('absences', saved.quark_details->'absences', 'entries')
    ) as item(field, detail, list_key)
    where prior.id <> new.id and prior.status in ('SUCCESS', 'PARTIAL')
      and prior.period_start = new.period_start and prior.period_end = new.period_end
      and prior.benefit_month = new.benefit_month
      and jsonb_typeof(item.detail->item.list_key) = 'array'
      and jsonb_typeof(item.detail->'checked_at') = 'string'
      and (item.field = 'benefit' or prior.queried_through = new.queried_through)
    order by saved.snapshot_employee_id, item.field, item.detail->>'checked_at' desc, prior.started_at desc, prior.id desc
  ), copies as (
    select snapshot_employee_id, jsonb_object_agg(field, detail) as details
    from latest group by snapshot_employee_id
  )
  update public.benefit_meal_rows destination
  set quark_details = jsonb_build_object('updated_at', new.completed_at, 'benefit', null, 'absences', null) || copies.details
  from copies
  where destination.run_id = new.id and destination.snapshot_employee_id = copies.snapshot_employee_id
    and destination.quark_details is null;

  return new;
end $$;

revoke all on function public.carry_benefit_meal_quark_details() from public, anon, authenticated;
grant execute on function public.carry_benefit_meal_quark_details() to service_role;

create trigger benefit_meal_keep_quark_details
after update of status on public.benefit_meal_runs
for each row when (old.status = 'RUNNING' and new.status in ('SUCCESS', 'PARTIAL'))
execute function public.carry_benefit_meal_quark_details();
