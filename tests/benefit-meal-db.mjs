// Disposable loopback PostgreSQL only. Never reads .env or reaches Supabase.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
const url = new URL(process.env.MEAL_QA_DATABASE_URL ?? "postgres://postgres@127.0.0.1:55439/postgres");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.port === "55439", "Dedicated local test cluster required");
const db = postgres(url.href, { max: 1, onnotice: () => {} }), rollback = new Error("ROLLBACK_MEAL_QA");
const actor = "11111111-1111-4111-8111-111111111111", viewer = "22222222-2222-4222-8222-222222222222", employee = "33333333-3333-4333-8333-333333333333";
const row = { employee_id: employee, employee_name: "Nome no snapshot", cpf: "00000000001", department: "TECNICO", job_title: "Técnico", company: "Empresa teste", city: "NATAL", employment_status: "ATIVO", rate_group: "TECNICO", absence_days: 1, medical_days: 0, overlap_days: 0, deduction_days: 1, issues: [], amount_due: 9999 };
const event = { employee_id: employee, event_type: "FALTA", source_id: "test:1", start_date: "2026-11-01", end_date: "2026-11-01", hours: 8 };
const passed = [];
try {
  await db.begin(async sql => {
    await sql.unsafe(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role;
      create table public.profiles(id uuid primary key,full_name text,status text,role text);
      create table public.employees(id uuid primary key,full_name text);
      create function public.is_rh_or_admin() returns boolean language sql security definer set search_path='' as $$select exists(select 1 from public.profiles where id=auth.uid() and status='ATIVO' and role in ('RH','ADMINISTRADOR'))$$;
      grant select on public.profiles,public.employees to service_role;`);
    await sql`insert into public.profiles values(${actor},'RH Teste','ATIVO','RH'),(${viewer},'Consulta','ATIVO','CONSULTA')`;
    await sql`insert into public.employees values(${employee},'Nome atual')`;
    await sql.unsafe(await readFile("supabase/migrations/20261109181644_benefit_meal_period_snapshots.sql", "utf8"));
    const beginRun = async () => (await sql`insert into public.benefit_meal_runs(period_start,period_end,benefit_month,queried_through,triggered_by,triggered_by_name) values('2026-10-26','2026-11-25','2026-12-01','2026-11-25',${actor},'RH Teste') returning id`)[0].id;
    const complete = async (id, rows = [row], events = [event]) => sql`select public.complete_benefit_meal_run(${id},${actor},${JSON.stringify(rows)}::text::jsonb,${JSON.stringify(events)}::text::jsonb,'[]'::jsonb,'[]'::jsonb)`;
    const checkpoint = async (name, operation, pattern) => { await sql.unsafe(`savepoint ${name}`); await assert.rejects(operation, pattern); await sql.unsafe(`rollback to savepoint ${name}`); };
    await sql.unsafe("set local role service_role");
    const first = await beginRun();
    await checkpoint("one_running", () => beginRun(), /duplicate key/);
    await complete(first);
    const [firstState] = await sql`select status,employee_count from public.benefit_meal_runs where id=${first}`;
    assert.deepEqual(firstState, { status: "SUCCESS", employee_count: 1 });
    const [stored] = await sql`select employee_name,cpf,absence_days,medical_days,planned_work_days,daily_value,amount_due from public.benefit_meal_rows where run_id=${first}`;
    assert.equal(stored.cpf, "00000000001"); assert.equal(stored.medical_days, 0); assert.equal(stored.amount_due, null); assert.equal(stored.planned_work_days, null); assert.equal(stored.daily_value, null);
    passed.push("service saves rows/events atomically and ignores unapproved monetary values");
    await checkpoint("completed_immutable", () => complete(first), /já concluída/);
    const second = await beginRun();
    await complete(second, [{ ...row, absence_days: null, deduction_days: null, issues: ["API indisponível"] }], []);
    assert.equal((await sql`select status from public.benefit_meal_runs where id=${second}`)[0].status, "PARTIAL");
    assert.equal((await sql`select absence_days from public.benefit_meal_rows where run_id=${second}`)[0].absence_days, null);
    assert.equal((await sql`select absence_days from public.benefit_meal_rows where run_id=${first}`)[0].absence_days, 1);
    passed.push("a partial refresh creates a new version without changing prior counts");
    const third = await beginRun();
    await checkpoint("atomic_invalid", () => complete(third, [row], [{ ...event, start_date: "2026-12-01", end_date: "2026-12-01" }]), /fora do período/);
    assert.equal((await sql`select count(*)::int n from public.benefit_meal_rows where run_id=${third}`)[0].n, 0);
    assert.equal((await sql`select status from public.benefit_meal_runs where id=${third}`)[0].status, "RUNNING");
    await sql`update public.benefit_meal_runs set status='ERROR' where id=${third}`;
    await checkpoint("financial_pending", () => sql`update public.benefit_meal_rows set amount_due=50 where run_id=${first}`, /check constraint/);
    passed.push("invalid event batches roll back every row and pending inputs cannot become payments");
    await sql.unsafe("reset role; set local role authenticated");
    await sql`select set_config('request.jwt.claim.sub',${viewer},true)`;
    for (const table of ["benefit_meal_runs", "benefit_meal_rows", "benefit_meal_events"]) assert.equal((await sql.unsafe(`select count(*)::int n from public.${table}`))[0].n, 0);
    await checkpoint("human_rpc", () => complete(first), /permission denied/);
    await sql`select set_config('request.jwt.claim.sub',${actor},true)`;
    assert.equal((await sql`select count(*)::int n from public.benefit_meal_rows`)[0].n, 2);
    await checkpoint("human_write", () => sql`update public.benefit_meal_rows set absence_days=0`, /permission denied/);
    await sql.unsafe("reset role; set local role anon");
    await checkpoint("anon_read", () => sql`select * from public.benefit_meal_rows`, /permission denied/);
    await sql.unsafe("reset role");
    const beforeMigration = await sql`select to_jsonb(r) snapshot from public.benefit_meal_rows r order by run_id`;
    const ratesMigration = await readFile("supabase/migrations/20261110132307_benefit_meal_daily_rates.sql", "utf8");
    await sql.unsafe(ratesMigration);
    const afterMigration = await sql`select to_jsonb(r)-array['calculation_version','calculation_status','calculation_notes'] snapshot from public.benefit_meal_rows r order by run_id`;
    assert.deepEqual(afterMigration, beforeMigration);
    const [functionBody] = await sql`select prosrc,prosecdef from pg_proc where oid='public.complete_benefit_meal_calculated_run(uuid,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure`;
    assert.equal(functionBody.prosecdef, false);
    assert.equal(functionBody.prosrc.replace(/\s+/g, " ").trim(), ratesMigration.split("as $$")[1].split("$$;")[0].replace(/\s+/g, " ").trim());
    await sql.unsafe("set local role authenticated");
    await checkpoint("human_calculation_rpc", () => sql`select public.complete_benefit_meal_calculated_run(${first},${actor},'[]','[]','[]','[]')`, /permission denied/);
    await sql.unsafe("reset role; set local role anon");
    await checkpoint("anon_calculation_rpc", () => sql`select public.complete_benefit_meal_calculated_run(${first},${actor},'[]','[]','[]','[]')`, /permission denied/);
    await sql.unsafe("reset role; set local role service_role");
    const financial = { ...row, city: "RECIFE", department: "RH", job_title: "Analista de RH", rate_group: "RECIFE_ESTOQUE_RH", planned_work_days: 22, payable_days: 21, daily_value: 23, amount_due: 483, calculation_version: 1, calculation_status: "READY", calculation_notes: [] };
    const calculate = async (id, data = financial) => sql`select public.complete_benefit_meal_calculated_run(${id},${actor},${JSON.stringify([data])}::text::jsonb,${JSON.stringify([event])}::text::jsonb,'[]'::jsonb,'[]'::jsonb)`;
    const fixedRun = await beginRun(); await calculate(fixedRun);
    const [savedMoney] = await sql`select daily_value,planned_work_days,payable_days,amount_due,calculation_status from public.benefit_meal_rows where run_id=${fixedRun}`;
    assert.equal(Number(savedMoney.daily_value), 23); assert.equal(Number(savedMoney.planned_work_days), 22);
    assert.equal(Number(savedMoney.payable_days), 21); assert.equal(Number(savedMoney.amount_due), 483); assert.equal(savedMoney.calculation_status, "READY");
    await checkpoint("immutable_money", () => calculate(fixedRun), /já concluída/);
    const legacy = (await sql`select daily_value,amount_due,calculation_version from public.benefit_meal_rows where run_id=${first}`)[0];
    assert.deepEqual(legacy, { daily_value: null, amount_due: null, calculation_version: null });
    const dailyRun = await beginRun();
    await calculate(dailyRun, { ...financial, city: "NATAL", rate_group: "TECNICO", daily_value: 25, planned_work_days: null, payable_days: null, amount_due: null, calculation_status: "PENDING", calculation_notes: ["Dias a definir"] });
    assert.equal(Number((await sql`select daily_value from public.benefit_meal_rows where run_id=${dailyRun}`)[0].daily_value), 25);
    passed.push("approved rates and fixed Recife base persist numerically; old snapshots and daily groups remain without guessed payments");
    const invalidRun = await beginRun();
    for (const [name, data] of [
      ["wrong_rate", { ...financial, daily_value: 99 }],
      ["wrong_amount", { ...financial, amount_due: 999 }],
      ["wrong_base", { ...financial, planned_work_days: 23 }],
      ["missing_overlap", { ...financial, overlap_days: null }],
      ["missing_counts", { ...financial, absence_days: null }],
      ["inactive_payment", { ...financial, employment_status: "DESLIGADO" }],
    ]) await checkpoint(name, () => calculate(invalidRun, data), /check constraint/);
    assert.equal((await sql`select count(*)::int n from public.benefit_meal_rows where run_id=${invalidRun}`)[0].n, 0);
    assert.equal((await sql`select status from public.benefit_meal_runs where id=${invalidRun}`)[0].status, "RUNNING");
    await sql`update public.benefit_meal_runs set queried_through='2026-11-09' where id=${invalidRun}`;
    await checkpoint("open_period_payment", () => calculate(invalidRun), /Período aberto/);
    await sql`update public.benefit_meal_runs set status='ERROR' where id=${invalidRun}`;
    passed.push("forged rates, amounts, days, missing counts, inactive eligibility and open-period payments fail atomically");
    await sql.unsafe("reset role");
    const previousSnapshots = await sql`select to_jsonb(r) snapshot from public.benefit_meal_rows r order by run_id`;
    await sql.unsafe(await readFile("supabase/migrations/20261110143715_benefit_meal_editable_rates.sql", "utf8"));
    assert.deepEqual(await sql`select to_jsonb(r)-'rate_version_id' snapshot from public.benefit_meal_rows r order by run_id`, previousSnapshots);
    await sql.unsafe("set local role service_role");
    const getRates = async (month) => sql`select * from public.get_benefit_meal_rates(${month + "-01"}::date)`;
    const chooseRate = (rates, city, group) => rates.find(item => item.city === city && item.rate_group === group);
    const saveRate = (city, month, changes) => sql`select public.save_benefit_meal_rates(${actor},${city},${month + "-01"}::date,${JSON.stringify(changes)}::text::jsonb,'Reajuste de teste')`;
    const initialRates = await getRates('2026-11'); assert.equal(initialRates.length, 13);
    assert.equal((await getRates('2026-10')).length, 0);
    const natalSeed = chooseRate(initialRates, 'NATAL', 'TECNICO');
    await saveRate('NATAL', '2027-01', [{group:'TECNICO',dailyCents:2700,fixedDays:null,expectedId:natalSeed.id}]);
    assert.equal(Number(chooseRate(await getRates('2026-12'), 'NATAL', 'TECNICO').daily_value), 25);
    const january = await getRates('2027-01');
    assert.equal(Number(chooseRate(january, 'NATAL', 'TECNICO').daily_value), 27);
    assert.equal(Number(chooseRate(january, 'FORTALEZA', 'TECNICO').daily_value), 25);
    assert.equal(Number(chooseRate(january, 'MOSSORO', 'TECNICO').daily_value), 25);
    await checkpoint('stale_policy', () => saveRate('NATAL','2027-01',[{group:'TECNICO',dailyCents:2800,fixedDays:null,expectedId:natalSeed.id}]), /mudaram durante/);
    const natalCurrent = chooseRate(january,'NATAL','TECNICO'), generalSeed = chooseRate(initialRates,'NATAL','GERAL');
    const beforeInvalid = (await sql`select count(*)::int n from public.benefit_meal_rate_versions`)[0].n;
    await checkpoint('atomic_policy_batch', () => saveRate('NATAL','2028-01',[
      {group:'TECNICO',dailyCents:3000,fixedDays:null,expectedId:natalCurrent.id},
      {group:'GERAL',dailyCents:2200,fixedDays:22,expectedId:generalSeed.id},
    ]), /Dias dos demais grupos/);
    assert.equal((await sql`select count(*)::int n from public.benefit_meal_rate_versions`)[0].n,beforeInvalid);
    passed.push('city-specific, effective-month versions preserve prior months and reject stale or partially invalid edits');
    const recifeSeed = chooseRate(initialRates,'RECIFE','RECIFE_ESTOQUE_RH');
    await saveRate('RECIFE','2026-12',[{group:'RECIFE_ESTOQUE_RH',dailyCents:2500,fixedDays:24,expectedId:recifeSeed.id}]);
    const frozenRates = await getRates('2026-12'), frozenPolicy = chooseRate(frozenRates,'RECIFE','RECIFE_ESTOQUE_RH');
    const versioned = await beginRun(); await sql`update public.benefit_meal_runs set rate_version_ids=${frozenRates.map(item=>item.id)}::uuid[] where id=${versioned}`;
    await saveRate('RECIFE','2026-12',[{group:'RECIFE_ESTOQUE_RH',dailyCents:2600,fixedDays:24,expectedId:frozenPolicy.id}]);
    const versionedRow = {...financial,calculation_version:2,rate_version_id:frozenPolicy.id,daily_value:25,planned_work_days:24,payable_days:23,amount_due:575};
    const completeV2 = (id,data=versionedRow) => sql`select public.complete_benefit_meal_versioned_run(${id},${actor},${JSON.stringify([data])}::text::jsonb,${JSON.stringify([event])}::text::jsonb,'[]','[]')`;
    await completeV2(versioned);
    assert.equal(Number((await sql`select amount_due from public.benefit_meal_rows where run_id=${versioned}`)[0].amount_due),575);
    assert.equal(Number(chooseRate(await getRates('2026-12'),'RECIFE','RECIFE_ESTOQUE_RH').daily_value),26);
    assert.equal(Number((await sql`select amount_due from public.benefit_meal_rows where run_id=${fixedRun}`)[0].amount_due),483);
    const invalidV2 = await beginRun(); await sql`update public.benefit_meal_runs set rate_version_ids=${frozenRates.map(item=>item.id)}::uuid[] where id=${invalidV2}`;
    await checkpoint('wrong_policy_money',()=>completeV2(invalidV2,{...versionedRow,daily_value:26}),/não correspondem/);
    await checkpoint('wrong_policy_city',()=>completeV2(invalidV2,{...versionedRow,city:'NATAL'}),/não correspondem/);
    await checkpoint('wrong_policy_amount',()=>completeV2(invalidV2,{...versionedRow,amount_due:999}),/check constraint/);
    assert.equal((await sql`select count(*)::int n from public.benefit_meal_rows where run_id=${invalidV2}`)[0].n,0);
    await checkpoint('outdated_edge',()=>calculate(invalidV2),/Atualize a função/);
    await sql`update public.benefit_meal_runs set status='ERROR' where id=${invalidV2}`;
    passed.push('queries freeze their exact rate IDs, accept edited fixed bases, preserve saved totals and reject outdated hardcoded calculations');
    await checkpoint('service_edit_history',()=>sql`update public.benefit_meal_rate_versions set daily_value=1`,/permission denied/);
    await sql.unsafe('reset role; set local role authenticated');
    await sql`select set_config('request.jwt.claim.sub',${viewer},true)`;
    assert.equal((await sql`select count(*)::int n from public.benefit_meal_rate_versions`)[0].n,0);
    assert.equal((await getRates('2026-12')).length,0);
    await sql`select set_config('request.jwt.claim.sub',${actor},true)`;
    assert.equal((await getRates('2026-12')).length,13);
    await checkpoint('browser_write_rates',()=>saveRate('NATAL','2026-12',[]),/permission denied/);
    await checkpoint('browser_complete_v2',()=>completeV2(versioned),/permission denied/);
    await sql.unsafe('reset role; set local role anon');
    await checkpoint('anon_rates',()=>getRates('2026-12'),/permission denied/);
    await sql.unsafe('reset role');
    passed.push('rate history is append-only, RH-only to read and service-only to change; no anonymous access');
    await sql.unsafe(await readFile("supabase/migrations/20261118160838_benefit_meal_quark_details.sql", "utf8"));
    const snapshot = (await sql`select to_jsonb(r)-'quark_details' as value,quark_details from public.benefit_meal_rows r where run_id=${versioned}`)[0];
    assert.equal(snapshot.quark_details,null);
    const details = { updated_at:"2026-11-26T12:00:00Z", benefit:{options:["VR 25"],checked_at:"2026-11-26T12:00:00Z"}, absences:{entries:[],checked_at:"2026-11-26T12:00:00Z"} };
    await sql.unsafe('set local role service_role');
    await sql`update public.benefit_meal_rows set quark_details=${JSON.stringify(details)}::text::jsonb where run_id=${versioned} and snapshot_employee_id=${employee}`;
    await checkpoint('invalid_quark_details',()=>sql`update public.benefit_meal_rows set quark_details='[]'::jsonb where run_id=${versioned}`,/check constraint/);
    await sql.unsafe('reset role; set local role authenticated');
    await sql`select set_config('request.jwt.claim.sub',${viewer},true)`;
    assert.equal((await sql`select quark_details from public.benefit_meal_rows where run_id=${versioned}`).length,0);
    await sql`select set_config('request.jwt.claim.sub',${actor},true)`;
    const enriched = (await sql`select to_jsonb(r)-'quark_details' as value,quark_details from public.benefit_meal_rows r where run_id=${versioned}`)[0];
    assert.deepEqual(enriched.quark_details,details);
    assert.deepEqual(enriched.value,snapshot.value);
    await checkpoint('browser_write_quark_details',()=>sql`update public.benefit_meal_rows set quark_details=null where run_id=${versioned}`,/permission denied/);
    await sql.unsafe('reset role');
    passed.push('Quark details retain RH-only access and can be saved without altering the original snapshot calculation');
    await sql.unsafe('set local role service_role');
    const oldApprentice = await beginRun();
    const apprenticePayload = { ...versionedRow, job_title: 'Aprendiz Aux Adm' };
    await sql`update public.benefit_meal_runs set rate_version_ids=${frozenRates.map(item=>item.id)}::uuid[] where id=${oldApprentice}`;
    await completeV2(oldApprentice, apprenticePayload);
    await sql.unsafe('reset role');
    const beforeApprentices = await sql`select to_jsonb(r) snapshot from public.benefit_meal_rows r order by run_id`;
    const [legacyVersionedRun] = await sql`select pg_get_functiondef('public.complete_benefit_meal_versioned_run(uuid,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure) as definition`;
    await sql.unsafe(await readFile('supabase/migrations/20261119110433_benefit_meal_apprentices.sql', 'utf8'));
    assert.deepEqual(await sql`select to_jsonb(r) snapshot from public.benefit_meal_rows r order by run_id`, beforeApprentices);

    await sql.unsafe('set local role service_role');
    const openApprentice = await beginRun();
    await sql`update public.benefit_meal_runs set queried_through='2026-11-09',rate_version_ids=${frozenRates.map(item=>item.id)}::uuid[] where id=${openApprentice}`;
    await checkpoint('regular_open_period', () => completeV2(openApprentice), /Período aberto/);
    const forged = { ...versionedRow, rate_group: 'APRENDIZ', daily_value: 0, amount_due: 0, payable_days: 0, planned_work_days: null, rate_version_id: null };
    await checkpoint('wrong_apprentice_job', () => completeV2(openApprentice, forged), /check constraint/);
    await completeV2(openApprentice, {
      ...apprenticePayload,
      medical_days: null, overlap_days: null, deduction_days: null, issues: ['Atestados indisponíveis'],
      payable_days: null, amount_due: null, calculation_status: 'PENDING', calculation_notes: ['Período aberto'],
    });
    assert.deepEqual((await sql`select rate_group,daily_value::float8,planned_work_days::int,payable_days::int,amount_due::float8,calculation_status,rate_version_id,absence_days,medical_days from public.benefit_meal_rows where run_id=${openApprentice}`)[0], {
      rate_group: 'APRENDIZ', daily_value: 0, planned_work_days: null, payable_days: 0, amount_due: 0,
      calculation_status: 'READY', rate_version_id: null, absence_days: 1, medical_days: null,
    });
    assert.equal((await sql`select status from public.benefit_meal_runs where id=${openApprentice}`)[0].status, 'PARTIAL');
    assert.equal(Number((await sql`select amount_due from public.benefit_meal_rows where run_id=${oldApprentice}`)[0].amount_due), 575);
    await checkpoint('invalid_apprentice_amount', () => sql`update public.benefit_meal_rows set amount_due=5 where run_id=${openApprentice}`, /check constraint/);
    await sql.unsafe('reset role; set local role authenticated');
    await checkpoint('browser_apprentice_rpc', () => completeV2(openApprentice, apprenticePayload), /permission denied/);
    await sql.unsafe('reset role');
    passed.push('official apprentice job titles save zero on open periods with the existing Edge payload; historic values and RH-only access are preserved');
    await sql.unsafe(await readFile('supabase/migrations/20261127151433_benefit_meal_planned_work_days.sql', 'utf8'));
    await sql.unsafe('set local role service_role');
    const plannedBase = { ...row, amount_due: null, daily_value: 25, planned_work_days: null, payable_days: null,
      calculation_version: 2, calculation_status: 'PENDING', rate_version_id: chooseRate(frozenRates, 'NATAL', 'TECNICO').id,
      calculation_notes: ['Dias previstos de trabalho no mês do benefício ainda não definidos.'] };
    const createPlannedRun = async (through = '2026-11-25') => {
      const id = await beginRun();
      await sql`update public.benefit_meal_runs set queried_through=${through},rate_version_ids=${frozenRates.map(item=>item.id)}::uuid[] where id=${id}`;
      return id;
    };
    const completePlan = (id, input=plannedBase, schedule=[{employee_id:employee,days:19}]) => sql`select public.complete_benefit_meal_planned_run(${id},${actor},${sql.json([input])},${sql.json([event])},'[]','[]',${sql.json(schedule)},2)`;
    const getWorkdays = async id => (await sql`select planned_work_days::int as planned, schedule_work_days as scheduled, planned_days_source as source,payable_days::int as payable,amount_due::float8 as amount from public.benefit_meal_rows where run_id=${id} and snapshot_employee_id=${employee}`)[0];
    const scheduleRun = await createPlannedRun();
    await checkpoint('invalid_schedule_days', () => completePlan(scheduleRun, plannedBase, [{employee_id:employee,days:32}]), /Dias previstos na escala inválidos/);
    await completePlan(scheduleRun);
    assert.deepEqual(await getWorkdays(scheduleRun), { planned:19,scheduled:19,source:'ESCALA',payable:18,amount:450 });
    assert.equal((await sql`select schedule_revision from public.benefit_meal_runs where id=${scheduleRun}`)[0].schedule_revision,2);
    await sql`insert into public.benefit_meal_workday_overrides(benefit_month,employee_id,days,updated_by) values('2026-12-01',${employee},0,${actor})`;
    const manualRun = await createPlannedRun();
    await completePlan(manualRun);
    assert.deepEqual(await getWorkdays(manualRun), { planned:0,scheduled:19,source:'MANUAL',payable:0,amount:0 });
    assert.equal((await getWorkdays(scheduleRun)).planned,19);
    const openPlan = await createPlannedRun('2026-11-09');
    await completePlan(openPlan, {...plannedBase,calculation_notes:[...plannedBase.calculation_notes,'Período aberto']}, []);
    assert.deepEqual(await getWorkdays(openPlan), { planned:0,scheduled:null,source:'MANUAL',payable:null,amount:null });
    const fixedPlan = await createPlannedRun();
    await completePlan(fixedPlan, versionedRow);
    assert.deepEqual(await getWorkdays(fixedPlan), { planned:24,scheduled:null,source:null,payable:23,amount:575 });
    await checkpoint('manual_days_beyond_month', () => sql`insert into public.benefit_meal_workday_overrides(benefit_month,employee_id,days) values('2027-02-01',${employee},29)`, /check constraint/);
    await sql.unsafe('reset role; set local role authenticated');
    await sql`select set_config('request.jwt.claim.sub',${actor},true)`;
    assert.equal((await sql`select days from public.benefit_meal_workday_overrides`)[0].days,0);
    await checkpoint('browser_write_workdays', () => sql`update public.benefit_meal_workday_overrides set days=5`, /permission denied/);
    await sql`select set_config('request.jwt.claim.sub',${viewer},true)`;
    assert.equal((await sql`select count(*)::int as n from public.benefit_meal_workday_overrides`)[0].n,0);
    await sql.unsafe('reset role');
    passed.push('planned days capture the official count and manual precedence, preserve fixed bases and block payment on an open period');

    await sql.unsafe(await readFile('supabase/migrations/20261127174100_benefit_meal_preserve_quark_details.sql', 'utf8'));
    await sql.unsafe(await readFile('supabase/migrations/20261127181235_benefit_meal_optimize_quark_details.sql', 'utf8'));
    const [completionRoutine] = await sql`select proconfig, has_function_privilege('authenticated', oid, 'EXECUTE') as browser_execute
      from pg_proc where oid = 'public.complete_benefit_meal_planned_run(uuid,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,integer)'::regprocedure`;
    assert.ok(completionRoutine.proconfig.includes('statement_timeout=15s'));
    assert.equal(completionRoutine.browser_execute, false);
    await sql.unsafe('set local role service_role');
    const savedDetails = {
      updated_at: '2026-11-27T09:00:00.000Z',
      benefit: { options: ['VR 25'], checked_at: '2026-11-27T09:00:00.000Z' },
      absences: { entries: [{ type: 'LICENÇA MATERNIDADE', start_date: '2026-10-01', end_date: '2026-10-30', excused: true }], checked_at: '2026-11-27T09:00:00.000Z' },
    };
    const checkedEmpty = { options: [], checked_at: '2026-11-27T10:00:00.000Z' };
    const benefitOnly = { updated_at: checkedEmpty.checked_at, benefit: checkedEmpty, absences: null };
    await sql`update public.benefit_meal_rows set quark_details=${sql.json(savedDetails)} where run_id=${scheduleRun}`;
    await sql`update public.benefit_meal_rows set quark_details=${sql.json(benefitOnly)} where run_id=${manualRun}`;
    const getQuarkDetails = async id => (await sql`select quark_details from public.benefit_meal_rows where run_id=${id}`)[0].quark_details;
    const copiedRun = await createPlannedRun();
    await completePlan(copiedRun);
    const copied = await getQuarkDetails(copiedRun);
    assert.deepEqual(copied.benefit, checkedEmpty);
    assert.deepEqual(copied.absences, savedDetails.absences);
    assert.ok(copied.updated_at);
    assert.deepEqual(await getWorkdays(copiedRun), await getWorkdays(manualRun));
    assert.deepEqual(await getQuarkDetails(scheduleRun), savedDetails);
    assert.deepEqual(await getQuarkDetails(manualRun), benefitOnly);
    assert.equal(await getQuarkDetails(fixedPlan), null);

    const changedCutoff = await createPlannedRun('2026-11-20');
    await completePlan(changedCutoff, { ...plannedBase, calculation_notes: [...plannedBase.calculation_notes, 'Período aberto'] });
    assert.deepEqual((await getQuarkDetails(changedCutoff)).benefit, checkedEmpty);
    assert.equal((await getQuarkDetails(changedCutoff)).absences, null);
    const otherPeriod = await createPlannedRun();
    await sql`update public.benefit_meal_runs set period_start='2026-10-27' where id=${otherPeriod}`;
    await completePlan(otherPeriod);
    assert.equal(await getQuarkDetails(otherPeriod), null);
    const changedIdentity = await createPlannedRun();
    await completePlan(changedIdentity, { ...plannedBase, cpf: '00000000002' });
    assert.equal(await getQuarkDetails(changedIdentity), null);
    await sql.unsafe('reset role');
    passed.push('refresh carries the latest saved benefit and matching absences independently, including a checked empty result, with the original consultation dates');

    const bulkRows = Array.from({ length: 742 }, (_, index) => ({
      ...plannedBase,
      employee_id: `77777777-7777-4777-8777-${String(index + 1).padStart(12, '0')}`,
      employee_name: `Funcionário teste ${index + 1}`,
      cpf: String(index + 100).padStart(11, '0'),
    }));
    await sql`insert into public.employees (id, full_name)
      select employee_id, employee_name from jsonb_to_recordset(${sql.json(bulkRows)}) as p(employee_id uuid, employee_name text)`;
    await sql.unsafe('set local role service_role');
    const priorBulkRuns = await sql`insert into public.benefit_meal_runs
      (period_start, period_end, benefit_month, queried_through, status, triggered_by, triggered_by_name, started_at, completed_at, employee_count)
      select '2026-10-26', '2026-11-25', '2026-12-01', '2026-11-25', 'SUCCESS', ${actor}, 'RH Teste',
        timestamptz '2026-11-26T10:00Z' + n * interval '1 minute', timestamptz '2026-11-26T11:00Z', 742
      from generate_series(1, 11) as history(n) returning id`;
    const previousWithDetails = [priorBulkRuns[3].id, priorBulkRuns[9].id];
    await sql`insert into public.benefit_meal_rows
      (run_id, snapshot_employee_id, employee_id, employee_name, cpf, department, job_title, company, city, employment_status, rate_group, quark_details)
      select history.id, (p.row->>'employee_id')::uuid, (p.row->>'employee_id')::uuid, p.row->>'employee_name', p.row->>'cpf',
        'TECNICO', 'Técnico', 'Empresa teste', 'NATAL', 'ATIVO', 'TECNICO',
        case when history.id = any(${previousWithDetails}::uuid[]) and p.position <= 532 then ${sql.json(savedDetails)} end
      from unnest(${priorBulkRuns.map(run => run.id)}::uuid[]) as history(id)
      cross join jsonb_array_elements(${sql.json(bulkRows)}) with ordinality as p(row, position)`;
    const bulkRun = await createPlannedRun();
    const bulkSchedule = bulkRows.slice(0, 294).map(item => ({ employee_id: item.employee_id, days: 19 }));
    await sql.unsafe("set local statement_timeout = '8s'; set local plan_cache_mode = force_generic_plan");
    const bulkStarted = performance.now();
    await sql`select public.complete_benefit_meal_planned_run(${bulkRun},${actor},${sql.json(bulkRows)},'[]','[]','[]',${sql.json(bulkSchedule)},2)`;
    const bulkElapsedMs = Math.round(performance.now() - bulkStarted);
    const [bulkCounts] = await sql`select count(*)::int as employees, count(quark_details)::int as carried,
      count(*) filter (where amount_due = 450)::int as paid from public.benefit_meal_rows where run_id=${bulkRun}`;
    assert.deepEqual(bulkCounts, { employees: 742, carried: 532, paid: 294 });
    await sql.unsafe('reset role; set local statement_timeout = 0; set local plan_cache_mode = auto');
    passed.push(`742-employee refresh carries 532 saved details across 11 prior versions within the 8-second database limit (${bulkElapsedMs} ms)`);

    // Reproduce the installation with the old completion routine and the newer schedule constraint.
    await sql.unsafe(legacyVersionedRun.definition);
    const apprenticeEmployee = '44444444-4444-4444-8444-444444444444';
    await sql`insert into public.employees values(${apprenticeEmployee},'Aprendiz de teste')`;
    const getConstraint = () => sql`select conname,pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid='public.benefit_meal_rows'::regclass and conname in ('benefit_meal_v2_consistency','benefit_meal_workdays_source_consistency') order by conname`;
    const constraintsBeforeRepair = await getConstraint();
    await sql.unsafe('set local role service_role');
    const januaryRates = await getRates('2027-01');
    const januaryRate = chooseRate(januaryRates,'NATAL','TECNICO');
    const [januaryRun] = await sql`insert into public.benefit_meal_runs(period_start,period_end,benefit_month,queried_through,triggered_by,triggered_by_name,rate_version_ids)
      values('2026-11-26','2026-12-25','2027-01-01','2026-12-21',${actor},'RH Teste',${januaryRates.map(rate=>rate.id)}::uuid[]) returning id`;
    const januaryRegular = {...plannedBase,daily_value:Number(januaryRate.daily_value),rate_version_id:januaryRate.id,
      calculation_notes:[...plannedBase.calculation_notes,'Período aberto']};
    const januaryApprentice = {...januaryRegular,employee_id:apprenticeEmployee,employee_name:'Aprendiz de teste',cpf:'00000000003',
      job_title:'Aprendiz Aux Adm',rate_group:'APRENDIZ',absence_days:0,deduction_days:0,daily_value:0,payable_days:0,amount_due:0,
      calculation_status:'READY',calculation_notes:[],rate_version_id:null};
    const januaryEvent = {...event,start_date:'2026-12-01',end_date:'2026-12-01'};
    const januarySchedule = [{employee_id:employee,days:21},{employee_id:apprenticeEmployee,days:21}];
    const completeJanuary = (rows=[januaryRegular,januaryApprentice]) => sql`select public.complete_benefit_meal_planned_run(
      ${januaryRun.id},${actor},${sql.json(rows)},${sql.json([januaryEvent])},'[]','[]',${sql.json(januarySchedule)},1)`;
    await checkpoint('legacy_open_january', () => completeJanuary(), /Período aberto/);
    assert.equal((await sql`select count(*)::int as n from public.benefit_meal_rows where run_id=${januaryRun.id}`)[0].n,0);

    await sql.unsafe('reset role');
    await sql.unsafe(await readFile('supabase/migrations/20261221173941_repair_benefit_meal_open_period.sql','utf8'));
    assert.deepEqual(await getConstraint(),constraintsBeforeRepair);
    await sql.unsafe('set local role service_role');
    await checkpoint('open_january_payment', () => completeJanuary([
      {...januaryRegular,calculation_status:'READY',calculation_notes:[],planned_work_days:21,payable_days:20,amount_due:540},
      januaryApprentice,
    ]), /Período aberto/);
    await completeJanuary();
    assert.deepEqual((await sql`select status,employee_count,schedule_revision from public.benefit_meal_runs where id=${januaryRun.id}`)[0],
      {status:'PARTIAL',employee_count:2,schedule_revision:1});
    const januarySaved = await sql`select rate_group,planned_work_days::int as planned,schedule_work_days as scheduled,
        calculation_status,amount_due::float8 as amount from public.benefit_meal_rows where run_id=${januaryRun.id} order by rate_group`;
    assert.deepEqual([...januarySaved], [
      {rate_group:'APRENDIZ',planned:null,scheduled:null,calculation_status:'READY',amount:0},
      {rate_group:'TECNICO',planned:21,scheduled:21,calculation_status:'PENDING',amount:null},
    ]);
    await sql.unsafe('reset role; set local role authenticated');
    await checkpoint('repaired_browser_complete', () => completeV2(januaryRun.id), /permission denied/);
    await sql.unsafe('reset role');
    passed.push('repair accepts January partial coverage with apprentice-zero and saved January schedule days, preserving constraints and blocking early payments');

    // The exceptional closing uses the cutoff without changing the regular period or old previews.
    const beforeClosing = await sql`select to_jsonb(r) as snapshot from public.benefit_meal_rows r where run_id=${januaryRun.id}`;
    await sql.unsafe(await readFile('supabase/migrations/20261223133913_benefit_meal_early_closing.sql','utf8'));
    assert.deepEqual(await sql`select to_jsonb(r) as snapshot from public.benefit_meal_rows r where run_id=${januaryRun.id}`, beforeClosing);
    await sql.unsafe('set local role service_role');
    assert.equal((await sql`select early_closed from public.benefit_meal_runs where id=${januaryRun.id}`)[0].early_closed,false);
    const createEarly = async (cutoff='2026-12-23') => (await sql`insert into public.benefit_meal_runs
      (period_start,period_end,benefit_month,queried_through,early_closed,triggered_by,triggered_by_name,rate_version_ids,started_at)
      values('2026-11-26','2026-12-25','2027-01-01',${cutoff},true,${actor},'RH Teste',${januaryRates.map(rate=>rate.id)}::uuid[],'2026-12-23T16:00:00Z') returning id`)[0].id;
    await checkpoint('future_early_cutoff',()=>createEarly('2026-12-24'),/check constraint/);
    const earlyRun=await createEarly();
    const regularClosed={...januaryRegular,calculation_notes:plannedBase.calculation_notes};
    const completeEarly=(id,rows=[regularClosed,januaryApprentice])=>sql`select public.complete_benefit_meal_planned_run(
      ${id},${actor},${sql.json(rows)},${sql.json([januaryEvent])},'[]','[]',${sql.json(januarySchedule)},1)`;
    await completeEarly(earlyRun);
    const [closed]=await sql`select status,early_closed,period_end::text,queried_through::text from public.benefit_meal_runs where id=${earlyRun}`;
    assert.deepEqual(closed,{status:'SUCCESS',early_closed:true,period_end:'2026-12-25',queried_through:'2026-12-23'});
    assert.deepEqual(await getWorkdays(earlyRun),{planned:21,scheduled:21,source:'ESCALA',payable:20,amount:Number(januaryRate.daily_value)*20});
    const partialEarly=await createEarly();
    await completeEarly(partialEarly,[{...regularClosed,medical_days:1,overlap_days:1,deduction_days:null,issues:['Falta e atestado sobrepostos'],calculation_notes:[...plannedBase.calculation_notes,'Conferir sobreposição']},januaryApprentice]);
    assert.equal((await sql`select status from public.benefit_meal_runs where id=${partialEarly}`)[0].status,'PARTIAL');
    assert.equal((await getWorkdays(partialEarly)).amount,null);
    const fixedEarly=await createPlannedRun('2026-11-23');
    await sql`update public.benefit_meal_runs set early_closed=true where id=${fixedEarly}`;
    await completePlan(fixedEarly,versionedRow);
    assert.equal((await getWorkdays(fixedEarly)).amount,575);
    await sql.unsafe('reset role; set local role authenticated');
    await checkpoint('early_browser_write',()=>sql`update public.benefit_meal_runs set early_closed=true where id=${januaryRun.id}`,/permission denied/);
    await sql.unsafe('reset role');
    passed.push('early closing computes available schedule and fixed-base amounts, keeps overlapping rows pending, records the actual cutoff and preserves the original preview');

    await sql`delete from public.employees where id=${employee}`;
    const [historical] = await sql`select employee_name,employee_id,snapshot_employee_id from public.benefit_meal_rows where run_id=${first}`;
    assert.equal(historical.employee_name, "Nome no snapshot"); assert.equal(historical.employee_id, null); assert.equal(historical.snapshot_employee_id, employee);
    assert.equal((await sql`select count(*)::int n from public.benefit_meal_events where run_id=${first}`)[0].n, 1);
    passed.push("RH-only reads, no browser writes/RPC, no anon access and history survives employee removal");
    throw rollback;
  });
} catch (error) { if (error !== rollback) throw error; }
finally { await db.end({ timeout: 2 }); }
console.log(JSON.stringify({ passed, result: "Rolled back isolated QA transaction; no production connection" }, null, 2));
