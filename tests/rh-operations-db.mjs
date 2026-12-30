// This suite uses a dedicated disposable PostgreSQL server on loopback.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import postgres from "postgres";

const db=postgres("postgres://postgres@127.0.0.1:55452/postgres",{max:1,onnotice:()=>{}});
const rollback=new Error("RH_OPERATIONS_QA_ROLLBACK");
const actor="10000000-0000-4000-8000-000000000001";
const viewer="10000000-0000-4000-8000-000000000002";
const employee="10000000-0000-4000-8000-000000000003";
const cpf="52998224725",month="2026-12-01";

try{
  await db.begin(async sql=>{
    await sql.unsafe(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema auth to authenticated,service_role;
      alter default privileges in schema public grant all on tables to service_role;
      alter default privileges in schema public grant usage,select on sequences to service_role;
      create table public.profiles(id uuid primary key,full_name text,status text,role text);
      create table public.employees(id uuid primary key,full_name text,cpf text,status text,admission_date date,termination_date date);
      create table public.payroll_imports(id uuid primary key,competence text);
      create table public.payroll_sources(id uuid primary key,payroll_import_id uuid,label text,file_name text,file_hash text,updated_at timestamptz);
      create function public.is_rh_or_admin() returns boolean language sql stable security definer set search_path=''
        as $$ select exists(select 1 from public.profiles where id=auth.uid() and status='ATIVO' and role in ('RH','ADMINISTRADOR')) $$;
      grant select on public.profiles to authenticated;
    `);
    for(const file of [
      "20260922233000_benefit_aggregation.sql",
      "20260924080000_benefit_maintenance_days.sql",
      "20261009114000_benefit_unique_medical_days.sql",
      "20261016153134_benefit_plan_bases.sql",
      "20261106195751_frota_manutencao_agregamento.sql",
      "20261106203110_proteger_competencia_frota.sql",
      "20261109181644_benefit_meal_period_snapshots.sql",
      "20261110132307_benefit_meal_daily_rates.sql",
      "20261110143715_benefit_meal_editable_rates.sql",
      "20261118160838_benefit_meal_quark_details.sql",
      "20261119110433_benefit_meal_apprentices.sql",
      "20261127112537_rh_schedule_snapshots.sql",
      "20261127151433_benefit_meal_planned_work_days.sql",
      "20261207150720_benefit_aggregation_maintenance_history.sql",
      "20261208143913_rh_operations.sql",
    ]){
      const migration=await readFile(new URL(`../supabase/migrations/${file}`,import.meta.url),"utf8");
      await sql.unsafe(migration.replace(/^(?:begin|commit);\s*$/gmi,"").replace("CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA extensions;",""));
    }

    await sql`insert into public.profiles values (${actor},'RH Teste','ATIVO','RH'),(${viewer},'Consulta','ATIVO','CONSULTA')`;
    await sql`insert into public.employees values (${employee},'Pessoa de Teste',${cpf},'ATIVO',null,null)`;
    const [{id:baseId}]=await sql`insert into public.benefit_aggregation_base(cpf,employee_name,company,city,base_value)
      values(${cpf},'Pessoa de Teste','VNA','NATAL',1000) returning id`;
    await sql`insert into public.payroll_imports values (${employee},'12/2026')`;
    await sql`insert into public.payroll_sources values (${actor},${employee},'VNA','folha-teste.xlsx',repeat('a',64),now())`;
    await sql`insert into public.rh_schedule_snapshots values (${month}, '[{"city":"natal","sector":"vt","people":[{"login":"Z123"}]}]',1,now(),${actor})`;

    const role=async(name,id)=>{
      await sql.unsafe("reset role");
      await sql.unsafe(`set local role ${name}`);
      await sql`select set_config('request.jwt.claim.sub',${id??""},true)`;
    };
    const reject=async(operation,pattern)=>{
      await sql.unsafe("savepoint failed_request");
      try{await assert.rejects(operation,pattern);}
      finally{await sql.unsafe("rollback to savepoint failed_request");await sql.unsafe("release savepoint failed_request");}
    };
    const start=async()=> (await sql`insert into public.benefit_aggregation_sync_runs
      (competence,triggered_by,triggered_by_name,checkpoint_version,status,started_at)
      values(${month},${actor},'RH Teste',true,'RUNNING',clock_timestamp()) returning id`)[0].id;
    const finish=async(run,partial)=>sql`select public.finish_benefit_aggregation_quark_run(${run},${actor},'[]','[]','',${partial})`;
    const draft=async()=> (await sql`select public.get_benefit_aggregation_draft(${month}) draft`)[0].draft;

    await role("service_role");
    const first=await start();
    await reject(start,{code:"23505"});
    await finish(first,false);
    const partial=await start();
    await finish(partial,true);
    assert.equal((await sql`select status from public.benefit_aggregation_sync_runs where id=${partial}`)[0].status,"PARTIAL");

    await role("authenticated",actor);
    const original=await draft();
    assert.equal(original.rows[0].amount_due,1000);
    await sql`select public.confirm_benefit_aggregation_maintenance(${month},${baseId},5)`;
    await reject(()=>sql`select public.change_benefit_aggregation_closing(${month},${original.signature},null)`,/apuração mudou/i);
    const adjusted=await draft();
    assert.equal(adjusted.rows[0].maintenance_vehicle_days,5);
    const [{id:official}]=await sql`select public.change_benefit_aggregation_closing(${month},${adjusted.signature},null) id`;
    await reject(()=>sql`select public.change_benefit_aggregation_closing(${month},${adjusted.signature},null)`,/Já existe/);
    await reject(()=>sql`update public.benefit_aggregation_closings set snapshot_rows='[]'`,{code:"42501"});
    const [closed]=await sql`select snapshot_rows,sources from public.benefit_aggregation_closings where id=${official}`;
    assert.deepEqual(closed.snapshot_rows,adjusted.rows);
    assert.equal(closed.sources.quark_run.id,first);
    assert.equal(closed.sources.quark_attempt.status,"PARTIAL");
    assert.equal(closed.sources.payroll_sources[0].file_name,"folha-teste.xlsx");
    await sql`select public.change_benefit_aggregation_closing(${month},null,${official})`;
    await sql`select public.confirm_benefit_aggregation_maintenance(${month},${baseId},0)`;
    const changed=await draft();
    await sql`select public.change_benefit_aggregation_closing(${month},${changed.signature},null)`;
    assert.deepEqual((await sql`select snapshot_rows from public.benefit_aggregation_closings where id=${official}`)[0].snapshot_rows,adjusted.rows);
    assert.deepEqual((await sql`select public.get_aggregation_overview(${month}) overview`)[0].overview,{rows:1,differences:0,approvedRevision:2});
    console.log("Fechamento, reabertura, controle de versão e preservação da apuração parcial verificados.");

    await sql`select public.save_rh_schedule_employee_link(${month},1,' z123 ',${employee},null)`;
    await reject(()=>sql`select public.save_rh_schedule_employee_link(${month},1,'Z123',null,null)`,/vínculo mudou/i);
    await reject(()=>sql`select public.save_rh_schedule_employee_link(${month},1,'desconhecido',${employee},null)`,/precisa aparecer/);
    const [link]=await sql`select schedule_login,employee_id from public.rh_schedule_employee_links`;
    assert.deepEqual(link,{schedule_login:"Z123",employee_id:employee});

    const plan=async(effective,copart,amount,only=false)=>sql`select public.save_benefit_plan_base('health',${effective},${sql.json([{
      cpf,name:"Pessoa de Teste",value:amount,plan:"UNIMED",metadata:copart===undefined?{}:{coparticipation:copart,coparticipationMonth:"2026-12",...(only?{coparticipationOnly:true}:{})}
    }])})`;
    await plan("2026-09-01",undefined,100);
    await plan("2026-12-01",undefined,130);
    await plan("2026-12-01",12,130,true);
    await plan("2026-10-01",undefined,120);
    await plan("2026-10-01",25,120,true);
    assert.deepEqual((await sql`select revision from public.list_benefit_plan_candidates('health',null) order by revision`).map(row=>row.revision),[4,5]);
    assert.deepEqual((await sql`select revision from public.list_benefit_plan_candidates('health',${month}) order by revision`).map(row=>row.revision),[2,3,5]);

    await role("service_role");
    await sql`select public.save_benefit_meal_workday(${month},${employee},0,${actor})`;
    await sql`select public.save_benefit_meal_workday(${month},${employee},22,${actor})`;
    await sql`select public.save_benefit_meal_workday(${month},${employee},null,${actor})`;
    const [rate]=await sql`select id from public.get_benefit_meal_rates(${month}) where city='NATAL' and rate_group='TECNICO'`;
    await sql`select public.save_benefit_meal_rates(${actor},'NATAL',${month},
      ${sql.json([{group:"TECNICO",dailyCents:2750,expectedId:rate.id,fixedDays:null}])},'Reajuste teste')`;
    await role("authenticated",actor);
    const audit=await sql`select kind,previous_value,new_value,actor_name from public.benefit_adjustments_feed order by changed_at,id`;
    assert.deepEqual(audit.filter(row=>row.kind==="MEAL_DAYS").map(row=>[row.previous_value,row.new_value]),[[null,0],[0,22],[22,null]]);
    assert.deepEqual(audit.filter(row=>row.kind==="HEALTH_COPART").map(row=>[row.previous_value,row.new_value]),[[null,12],[12,25]]);
    assert.deepEqual(audit.find(row=>row.kind==="MEAL_RATE")?.new_value,{daily_value:27.5,fixed_days:null});
    assert.equal(audit.filter(row=>row.kind==="CLOSING_REOPENED").length,1);
    assert.ok(audit.every(row=>row.actor_name==="RH Teste"));
    await sql.unsafe("reset role");
    const legacyMonth="2026-10-01",fleetMonth="2026-11-01";
    await sql`alter table public.benefit_aggregation_monthly_overrides disable trigger benefit_aggregation_record_manual_maintenance`;
    await sql`insert into public.benefit_aggregation_monthly_overrides(competence,aggregation_id,maintenance_vehicle_days,updated_by)
      values(${legacyMonth},${baseId},4,${actor})`;
    await sql`alter table public.benefit_aggregation_monthly_overrides enable trigger benefit_aggregation_record_manual_maintenance`;
    await sql`insert into public.benefit_aggregation_monthly(competence,aggregation_id,employee_name,cpf,base_value,employment_status)
      values(${fleetMonth},${baseId},'Pessoa de Teste',${cpf},1000,'ATIVO')`;
    await sql.unsafe(`create or replace function rh_frota_private.fetch_days(p_competence date) returns jsonb
      language sql as $$select jsonb_build_object('rows',jsonb_build_array(jsonb_build_object('cpf','${cpf}',
        'days',current_setting('qa.fleet_days')::int)),'blocked_cpfs','[]'::jsonb,'unlinked_count',0,'as_of',p_competence)$$`);
    const sync=async (days,competence=fleetMonth)=>{
      await sql`select set_config('qa.fleet_days',${String(days)},true)`;
      const [{result}]=await sql`select public.sync_benefit_frota_maintenance(${competence}) as result`;
      assert.equal(result.ok,true,result.error);
    };
    await role("authenticated",actor);
    await sync(1);
    const beforeHistory=await sql`select maintenance_vehicle_days,amount_due from public.benefit_aggregation_monthly where competence=${fleetMonth}`;
    await sql.unsafe("reset role");
    const origins=await readFile(new URL("../supabase/migrations/20261228195703_aggregation_maintenance_origins.sql",import.meta.url),"utf8");
    for(let i=0;i<2;i++)await sql.unsafe(origins.replace(/^(?:begin|commit);\s*$/gmi,""));
    await role("authenticated",actor);
    assert.deepEqual(await sql`select maintenance_vehicle_days,amount_due from public.benefit_aggregation_monthly where competence=${fleetMonth}`,beforeHistory);
    const maintenance=async()=>Array.from(await sql`select event_kind,previous_days,new_days,recorded_by_name,manual_preserved
      from public.benefit_aggregation_maintenance_history where competence=${fleetMonth} order by recorded_at,id`);
    assert.deepEqual(await maintenance(),[
      {event_kind:"INICIAL_FROTA",previous_days:null,new_days:1,recorded_by_name:"RH Teste",manual_preserved:false},
    ]);
    const [legacy]=await sql`select event_kind,new_days,recorded_by_name from public.benefit_aggregation_maintenance_history where competence=${legacyMonth}`;
    assert.deepEqual(legacy,{event_kind:"INICIAL_MANUAL",new_days:4,recorded_by_name:"RH Teste"});
    assert.equal((await sql`select count(*)::int n from public.benefit_aggregation_maintenance_history where competence=${month}`)[0].n,2);
    await sync(1);
    assert.equal((await maintenance()).length,1);
    await sync(2);
    await sql`select public.confirm_benefit_aggregation_maintenance(${fleetMonth},${baseId},0)`;
    await sync(3);
    assert.equal((await sql`select maintenance_vehicle_days from public.benefit_aggregation_monthly where competence=${fleetMonth}`)[0].maintenance_vehicle_days,0);
    await sql`select public.use_benefit_frota_maintenance(${fleetMonth},${baseId})`;
    assert.deepEqual((await maintenance()).slice(1).map(h=>[h.event_kind,h.previous_days,h.new_days,h.manual_preserved]),[
      ["FROTA",1,2,false],["MANUAL",2,0,false],["FROTA",2,3,true],["USAR_FROTA",0,3,false],
    ]);
    await sync(0);
    assert.equal((await maintenance()).at(-1).new_days,0);
    await sync(1,"2026-09-01");
    const [firstFleet]=await sql`select event_kind,previous_source,previous_days,new_days,recorded_by_name
      from public.benefit_aggregation_maintenance_history where competence='2026-09-01' and aggregation_id=${baseId}`;
    assert.deepEqual(firstFleet,{event_kind:"FROTA",previous_source:"SEM_AJUSTE",previous_days:0,new_days:1,recorded_by_name:"RH Teste"});
    const feed=await sql`select subject from public.benefit_adjustments_feed where kind='MAINTENANCE' and competence=${fleetMonth}`;
    assert.equal(feed.length,2);
    assert.ok(feed.some(row=>row.subject.includes("Usar Frota")));
    await reject(()=>sql`delete from public.benefit_aggregation_maintenance_history`,{code:"42501"});
    console.log("Origens recuperadas, mudanças da Frota, ajuste preservado, retorno e atualização sem duplicatas verificados.");
    await sql.unsafe("reset role");
    const km=await readFile(new URL("../supabase/migrations/20261229124230_benefit_km_weekly.sql",import.meta.url),"utf8");
    await sql.unsafe(km.replace(/^(?:begin|commit);\s*$/gmi,""));
    await role("authenticated",actor);
    await sql`insert into public.benefit_km_base(employee_id,plate,active) values(${employee},'ABC1D23',true)`;
    const [kmEntry]=await sql`select employee_id, plate, updated_by from public.benefit_km_base`;
    assert.deepEqual(kmEntry,{employee_id:employee,plate:"ABC1D23",updated_by:actor});
    await sql.unsafe("reset role");
    const kmPeriods=await readFile(new URL("../supabase/migrations/20261229183239_benefit_km_liters_period.sql",import.meta.url),"utf8");
    await sql.unsafe(kmPeriods.replace(/^(?:begin|commit);\s*$/gmi,""));
    await role("authenticated",actor);
    const [beforeLiters]=await sql`select liters from public.benefit_km_base where employee_id=${employee}`;
    assert.equal(beforeLiters.liters,null);
    await sql`update public.benefit_km_base set liters=30.125 where employee_id=${employee}`;
    assert.equal(Number((await sql`select liters from public.benefit_km_base`)[0].liters),30.125);
    await reject(()=>sql`update public.benefit_km_base set liters=0`,{code:"23514"});
    await reject(()=>sql`select public.get_benefit_km_fleet(current_date-1,current_date-8)`,{code:"22023"});
    await reject(()=>sql`update public.benefit_km_base set plate='abc'`,{code:"23514"});
    await reject(()=>sql`insert into public.benefit_km_base(employee_id,plate) values(${employee},'DEF1234')`,{code:"23505"});
    await reject(()=>sql`update public.benefit_km_base set updated_by=${viewer}`,{code:"42501"});
    await sql`update public.benefit_km_base set plate='XYZ7654',active=false where employee_id=${employee}`;
    await reject(()=>sql`select public.get_benefit_km_fleet(current_date)`,/Cadastre/);
    await role("authenticated",viewer);
    await reject(()=>sql`select public.get_benefit_km_fleet(current_date)`,{code:"42501"});
    await reject(()=>sql`select public.get_benefit_km_fleet(current_date-1,current_date-6)`,{code:"42501"});
    assert.deepEqual(await sql`update public.benefit_km_base set liters=100 returning liters`.then(rows=>[...rows]),[]);
    for(const table of ["benefit_km_base","benefit_adjustments_feed","benefit_aggregation_maintenance_history","benefit_aggregation_closings","rh_schedule_employee_links"]){
      assert.equal((await sql.unsafe(`select count(*)::int n from public.${table}`))[0].n,0);
    }
    await reject(()=>sql`select public.change_benefit_aggregation_closing(${month},null,${official})`,/Acesso negado/);
    await reject(()=>sql`select * from public.benefit_aggregation_quark_units`,{code:"42501"});
    console.log("Vínculos, vigências de planos, antes/depois e permissões verificados.");
    throw rollback;
  });
}catch(error){if(error!==rollback)throw error;}
finally{await db.end();}
