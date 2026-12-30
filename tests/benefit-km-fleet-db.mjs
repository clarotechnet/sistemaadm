// Same disposable, loopback-only PostgreSQL instance as rh-operations-db.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import postgres from "postgres";

const db=postgres("postgres://postgres@127.0.0.1:55452/postgres",{max:1,onnotice:()=>{}});
const rollback=new Error("ROLLBACK_KM_TEST");
try {
  await db.begin(async sql=>{
    await sql.unsafe(`
      create role anon; create role authenticated;
      create schema frota_rh_private;
      grant usage on schema frota_rh_private to anon;
      create table frota_rh_private.integration_auth(name text,enabled boolean,token_sha256 text);
      create table public.inspections(id int,vehicle_id int,technician_id int,captured_at timestamptz,
                                      actual_return_date date,inspection_type text,status text);
      insert into public.inspections values
        (1,11,10,'2026-12-04 12:00Z',null,'saida','enviada'),
        (2,11,20,'2026-12-10 18:00Z','2026-12-10','entrada','enviada'),
        (3,12,10,'2026-12-16 12:00Z',null,'saida','enviada'),
        (4,13,10,'2026-12-15 12:00Z',null,'saida','enviada'),
        (5,14,30,'2026-12-16 12:00Z',null,'saida','enviada');
      create function frota_rh_private.periods(p_until date)
      returns table (cpf text,start_day date,end_exclusive date,is_open boolean,has_conflict boolean,
        return_day date, technician_id int, inspection_id int, vehicle_id int)
      language sql as $$ values
        ('11111111111','2026-12-04'::date,'2026-12-10'::date,false,false,'2026-12-10'::date,10,1,11),
        ('11111111111','2026-12-16',p_until,true,false,null,10,3,12),
        ('11111111111','2026-12-15',p_until,true,false,null,10,4,13),
        ('22222222222','2026-12-16',p_until,true,false,null,30,5,14)
      $$;
      insert into frota_rh_private.integration_auth
        select 'rh_maintenance',true,encode(sha256(convert_to(repeat('a',64),'utf8')),'hex');
    `);
    const source=await readFile(new URL("../integrations/frota/supabase/migrations/20261229124344_export_km_weekly.sql",import.meta.url),"utf8");
    await sql.unsafe(source.replace(/^(?:begin|commit);\s*$/gmi,""));
    const periods=await readFile(new URL("../integrations/frota/supabase/migrations/20261229183239_export_km_period.sql",import.meta.url),"utf8");
    await sql.unsafe(periods.replace(/^(?:begin|commit);\s*$/gmi,""));
    await sql.unsafe("set local role anon");
    const run=async date=>(await sql`select public.fc_export_rh_km(${date},array['11111111111']) result`)[0].result;
    await assert.rejects(sql.savepoint(nested=>nested`select public.fc_export_rh_km('2026-12-10',array['11111111111'])`),{code:"42501"});
    await sql`select set_config('request.headers',jsonb_build_object('x-frota-integration-key',repeat('a',64))::text,true)`;
    const first=await run("2026-12-10");
    assert.equal(first.days.length,6);
    assert.equal(first.days[0].day,"2026-12-04");
    assert.equal(first.days[5].day,"2026-12-09");
    assert.ok(first.days.every(day=>day.conflict));
    const week=await run("2026-12-16");
    assert.deepEqual(week.days.map(entry=>entry.day),["2026-12-15","2026-12-16"]);
    assert.ok(week.days.every(day=>day.cpf==="11111111111" && !day.conflict));
    const limited=await run("2026-12-23");
    assert.equal(limited.days.length,7);
    assert.equal(limited.days[0].day,"2026-12-17");
    assert.equal(limited.days[6].day,"2026-12-23");
    const [subset]=await sql`select public.fc_export_rh_km('2026-12-22',array['11111111111'],'2026-12-20') result`;
    assert.equal(subset.result.start,"2026-12-20");
    assert.deepEqual(subset.result.days.map(row=>row.day),["2026-12-20","2026-12-21","2026-12-22"]);
    await assert.rejects(sql.savepoint(tx=>tx`select public.fc_export_rh_km('2026-12-22',array['11111111111'],'2026-12-15')`),{code:"22023"});
    throw rollback;
  });
} catch(error){ if(error!==rollback)throw error; }
finally{ await db.end(); }
console.log("Frota semanal · autorização, retorno divergente, corte de 7 dias, CPFs e sobreposição verificados.");
