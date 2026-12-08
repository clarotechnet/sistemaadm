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
    await role("authenticated",viewer);
    for(const table of ["benefit_adjustments_feed","benefit_aggregation_closings","rh_schedule_employee_links"]){
      assert.equal((await sql.unsafe(`select count(*)::int n from public.${table}`))[0].n,0);
    }
    await reject(()=>sql`select public.change_benefit_aggregation_closing(${month},null,${official})`,/Acesso negado/);
    await reject(()=>sql`select * from public.benefit_aggregation_quark_units`,{code:"42501"});
    console.log("Vínculos, vigências de planos, antes/depois e permissões verificados.");
    throw rollback;
  });
}catch(error){if(error!==rollback)throw error;}
finally{await db.end();}
