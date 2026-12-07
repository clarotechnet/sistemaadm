// Run against a disposable PostgreSQL cluster listening only on loopback.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import postgres from "postgres";

const db = postgres("postgres://postgres@127.0.0.1:55449/postgres", { max: 1, onnotice: () => {} });
const rollback = new Error("ROLLBACK_AGGREGATION_QA");
const actor = "11111111-1111-4111-8111-111111111111";
const viewer = "22222222-2222-4222-8222-222222222222";
const aggregate = "33333333-3333-4333-8333-333333333333";
const legacy = "44444444-4444-4444-8444-444444444444";
const admin = "55555555-5555-4555-8555-555555555555";
const month = "2026-11-01";

try {
  await db.begin(async sql => {
    await sql.unsafe(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable
        as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated;
      create table public.profiles(id uuid primary key,full_name text,status text,role text);
      create table public.employees(id uuid primary key, cpf text);
      create function public.is_rh_or_admin() returns boolean language sql security definer set search_path=''
        as $$select exists(select 1 from public.profiles where id=auth.uid() and status='ATIVO' and role in ('RH','ADMINISTRADOR'))$$;
    `);
    async function applyMigration(file) {
      const migration = await readFile(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8");
      await sql.unsafe(migration.replace(/^(?:begin|commit);\s*$/gmi, "")
        .replace("CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA extensions;", ""));
    }
    for (const file of [
      "20260922233000_benefit_aggregation.sql",
      "20260924080000_benefit_maintenance_days.sql",
      "20261106195751_frota_manutencao_agregamento.sql",
      "20261106203110_proteger_competencia_frota.sql",
    ]) await applyMigration(file);

    await sql`insert into public.profiles values(${actor},'RH Teste','ATIVO','RH'),
      (${viewer},'Consulta Teste','ATIVO','CONSULTA'),(${admin},'Admin Teste','ATIVO','ADMINISTRADOR')`;
    await sql`insert into public.benefit_aggregation_base(id,employee_name,cpf,base_value)
      values(${aggregate},'Ana Teste','00000000001',1000),(${legacy},'Rui Teste','00000000002',1000)`;
    await sql`insert into public.benefit_aggregation_monthly_overrides(competence,aggregation_id,maintenance_vehicle_days,updated_by)
      values(${month},${legacy},4,${actor})`;
    await sql`insert into public.benefit_aggregation_monthly(competence,aggregation_id,employee_name,cpf,base_value,employment_status)
      select ${month},id,employee_name,cpf,base_value,'ATIVO' from public.benefit_aggregation_base`;

    await applyMigration("20261207150720_benefit_aggregation_maintenance_history.sql");
    await sql.unsafe(`create or replace function rh_frota_private.fetch_days(p_competence date) returns jsonb
      language sql as $$select '{"rows":[{"cpf":"00000000001","days":2}],"blocked_cpfs":[],"unlinked_count":0,"as_of":"2026-11-30"}'::jsonb$$;`);

    async function startSession(id) {
      await sql.unsafe("set local role authenticated");
      await sql`select set_config('request.jwt.claim.sub',${id},true)`;
    }
    const history = async () => Array.from(await sql`select previous_days,new_days,previous_source,recorded_by_name
      from public.benefit_aggregation_maintenance_history order by recorded_at,id`);
    const currentDays = async () => (await sql`select maintenance_vehicle_days from public.benefit_aggregation_monthly
      where competence=${month} and aggregation_id=${aggregate}`)[0].maintenance_vehicle_days;

    await startSession(actor);
    assert.deepEqual(await history(), [], "Legacy adjustments are not attributed retroactively");
    const [fleet] = await sql`select public.sync_benefit_frota_maintenance(${month}) as result`;
    assert.equal(fleet.result.ok, true);
    assert.equal(await currentDays(), 2);
    assert.deepEqual(await history(), [], "Automatic sync does not record a manual adjustment");

    const [saved] = await sql`select public.confirm_benefit_aggregation_maintenance(${month},${aggregate},5) as result`;
    assert.equal(saved.result.ok, true);
    assert.equal(await currentDays(), 5);
    await sql`select public.confirm_benefit_aggregation_maintenance(${month},${aggregate},5)`;
    assert.equal((await history()).length, 1, "Retrying the same adjustment does not duplicate the entry");
    await startSession(admin);
    await sql`select public.set_benefit_aggregation_maintenance(${month},${aggregate},0)`;
    assert.equal(await currentDays(), 0);
    assert.deepEqual(await history(), [
      { previous_days: 2, new_days: 5, previous_source: "FROTA", recorded_by_name: "RH Teste" },
      { previous_days: 5, new_days: 0, previous_source: "MANUAL", recorded_by_name: "Admin Teste" },
    ]);
    await sql`select public.use_benefit_frota_maintenance(${month},${aggregate})`;
    assert.equal(await currentDays(), 2);
    assert.equal((await history()).length, 2, "Returning to fleet leaves the manual history available");

    await startSession(viewer);
    assert.deepEqual(await history(), []);
    await sql.unsafe("savepoint denied_edit");
    await assert.rejects(sql`select public.confirm_benefit_aggregation_maintenance(${month},${aggregate},6)`, /Acesso negado/);
    await sql.unsafe("rollback to savepoint denied_edit");
    await startSession(actor);
    const [grants] = await sql`select has_table_privilege('public.benefit_aggregation_maintenance_history','INSERT,UPDATE,DELETE') as can_write`;
    assert.equal(grants.can_write, false);
    assert.equal((await history()).length, 2);
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log("Manual confirmation, author history, idempotent save, role restrictions and automatic fleet sync passed.");
} finally {
  await db.end();
}
