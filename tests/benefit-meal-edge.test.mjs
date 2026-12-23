// Execute the actual Edge handler under Node with its runtime/API boundaries mocked.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { mealRateDefinitions } from "../supabase/functions/_shared/meal-policy.ts";

test("Edge verifies active RH, validates dates, paginates the whole registry and saves missing sources as unknown", async () => {
  const path = process.env.MEAL_EDGE_ENTRY ?? new URL("../supabase/functions/sync-benefit-meal/index.ts", import.meta.url);
  let source = await readFile(path, "utf8");
  source = source.replace('import "jsr:@supabase/functions-js/edge-runtime.d.ts";', "").replace("npm:@supabase/supabase-js@2.114.0", import.meta.resolve("@supabase/supabase-js")).replace("../_shared/meal-domain.ts", new URL("../supabase/functions/_shared/meal-domain.ts", import.meta.url).href).replace("./quark.ts", new URL("../supabase/functions/sync-benefit-meal/quark.ts", import.meta.url).href);
  source = source.replace("../_shared/meal-policy.ts", new URL("../supabase/functions/_shared/meal-policy.ts", import.meta.url).href);
  source = source.replace("../_shared/meal-schedule-days.ts", new URL("../supabase/functions/_shared/meal-schedule-days.ts", import.meta.url).href);
  source = source.replace("./details.ts", new URL("../supabase/functions/sync-benefit-meal/details.ts", import.meta.url).href);
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  const oldFetch = globalThis.fetch, oldDeno = globalThis.Deno;
  const actor = "11111111-1111-4111-8111-111111111111", run = "22222222-2222-4222-8222-222222222222";
  const employees = Array.from({ length: 1005 }, (_, index) => ({ id: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`, full_name: `Pessoa teste ${index}`, cpf: String(index).padStart(11, "0"), department: "TECNICA", job_title: "Técnico", status: index % 2 ? "ATIVO" : "DESLIGADO", external_id: String(index), external_unit_id: "u1", external_unit_name: "Empresa - NATAL" }));
  Object.assign(employees[1004], { department: "RH", job_title: "Analista de RH", status: "ATIVO", external_unit_name: "Empresa - RECIFE" });
  const env = { SUPABASE_URL: "https://meal-edge.example.invalid", SUPABASE_ANON_KEY: "fictional-public", SUPABASE_SERVICE_ROLE_KEY: "fictional-service", QUARK_AUTH_TOKEN: "fictional-quark", QUARK_API_URL: "https://quark.example.invalid" };
  const rates = mealRateDefinitions.map((item, index) => ({ id: `55555555-5555-4555-8555-${String(index).padStart(12,'0')}`, revision:index+1, city:item.city,rate_group:item.group,effective_month:'2026-11-01',daily_value:item.initialCents/100,fixed_days:item.fixedDays,created_at:'2026-11-10T15:00:00Z',created_by_name:'Inicial',note:'' }));
  let handler, role = "RH", medicalFailure = false, missingRates = false, missingMapping = true, saved, rateChanges, insertedRun, latestSaved;
  let detailsRateLimited = false;
  const person = employees[2];
  const scheduled = employees[1];
  const commercial = Object.assign(employees[3], { department: "COMERCIAL PAP", job_title: "CONSULTOR DE VENDAS(A)", external_unit_name: "RDT TELECOM LTDA - JOAO PESSOA" });
  const assignments = Object.fromEntries(Array.from({length: 30}, (_, index) => [`2026-11-${String(index + 1).padStart(2, "0")}`, index < 19 ? "M. 1" : index < 23 ? "M. 2" : "F"]));
  const commercialAssignments = Object.fromEntries(Array.from({length: 30}, (_, index) => [`2026-11-${String(index + 1).padStart(2, "0")}`, index < 20 ? "M. 1" : "F"]));
  let savedOverride;
  const savedDetails = new Map();
  const calls = [];
  globalThis.Deno = { env: { get: key => env[key] }, serve: callback => { handler = callback; } };
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input)), method = options?.method ?? "GET";
    calls.push({ path: url.pathname, method, offset: url.searchParams.get("offset"), select: url.searchParams.get("select") });
    if (url.hostname === "meal-edge.example.invalid") {
      if (url.pathname === "/auth/v1/user") return Response.json({ id: actor, email: "rh@example.invalid" });
      if (url.pathname.endsWith("/profiles")) return Response.json({ full_name: "RH Teste", role, status: "ATIVO" });
      if (url.pathname.endsWith("/employees")) {
        if(url.searchParams.has("id")) return Response.json([{id:person.id,external_id:"2",external_unit_id:"9417839"}]);
        if (missingMapping && url.searchParams.get("select").includes("mapped_city")) return Response.json({ code: "42703", message: "column mapped_city does not exist" }, { status: 400 });
        const offset = Number(url.searchParams.get("offset") ?? 0); return Response.json(employees.slice(offset, offset + Number(url.searchParams.get("limit") ?? 1000)));
      }
      if (url.pathname.endsWith("/benefit_meal_rate_versions")) return missingRates ? Response.json({ code: "42P01", message: "not installed" }, { status: 404 }) : Response.json([]);
      if (url.pathname.endsWith("/get_benefit_meal_rates")) return Response.json(rates);
      if (url.pathname.endsWith("/rh_schedule_snapshots")) {
        assert.equal(url.searchParams.get("schedule_month"), "eq.2026-11-01");
        return Response.json([{ revision: 2, schedules: [{ city: "fortaleza", sector: "desconexao", people: [{ name: scheduled.full_name, assignments }] },
          { city: "fortaleza", sector: "comercial-rdt", people: [{ name: commercial.full_name, assignments: commercialAssignments }] }] }]);
      }
      if (url.pathname.endsWith("/rh_schedule_employee_links")) return Response.json([]);
      if (url.pathname.endsWith("/save_benefit_meal_workday")) {
        savedOverride = JSON.parse(options.body);
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith("/benefit_meal_workday_overrides")) {
        if (method === "POST") { savedOverride = JSON.parse(options.body); return new Response(null, { status: 201 }); }
        return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json([]);
      }
      if (url.pathname.endsWith("/save_benefit_meal_rates")) { rateChanges=JSON.parse(options.body); return Response.json({saved:1,effectiveMonth:'2027-01-01'}); }
      if (url.pathname.endsWith("/benefit_meal_runs")) {
        if(method==="GET")return url.searchParams.has("period_start") ? Response.json(latestSaved ? [latestSaved] : []) : Response.json({status:"SUCCESS",period_start:"2026-09-26",queried_through:"2026-10-25"});
        if(method==="POST")insertedRun=JSON.parse(options.body);
        return method==="POST"?Response.json({id:run},{status:201}):new Response(null,{status:204});
      }
      if (url.pathname.endsWith("/benefit_meal_rows")) {
        assert.equal(url.searchParams.get("run_id"),"eq."+run);
        if(method==="PATCH") {
          assert.equal(url.searchParams.get("snapshot_employee_id"),"eq."+person.id);
          const payload=JSON.parse(options.body);
          assert.deepEqual(Object.keys(payload),["quark_details"]);
          savedDetails.set(person.id,payload.quark_details);
          return Response.json([payload]);
        }
        const ids=url.searchParams.get("snapshot_employee_id");
        return Response.json(ids?.includes(person.id)?[{snapshot_employee_id:person.id,employee_id:person.id,quark_details:savedDetails.get(person.id)??null}]:[]);
      }
      if (url.pathname.endsWith("/complete_benefit_meal_planned_run")) {
        saved = JSON.parse(options.body);
        latestSaved = { ...insertedRun, id: run, status: saved.p_warnings.length ? "PARTIAL" : "SUCCESS", coverage: saved.p_coverage };
        return Response.json(run);
      }
    }
    if (url.hostname === "quark.example.invalid") {
      assert.equal(new Headers(options.headers).get("Auth-Token"), "fictional-quark");
      if (url.pathname.endsWith("espelho-ponto")) { const month = url.searchParams.get("inicio") === "01/09/2026" ? "09" : "10"; assert.equal(url.searchParams.get("inicio"), `01/${month}/2026`); assert.equal(url.searchParams.get("fim"), month === "09" ? "30/09/2026" : "31/10/2026"); return Response.json({ totalPages: 1, content: [] }); }
      if (url.pathname.endsWith("atestado-medico")) return medicalFailure ? new Response("unavailable", { status: 503 }) : Response.json({ totalPages: 1, content: [] });
      if (url.pathname === "/v1/beneficios/alimentacao/2") {
        assert.equal(new Headers(options.headers).get("Unidade-ID"),"9417839");
        if(detailsRateLimited)return new Response("rate limited",{status:429,headers:{"Retry-After":"60"}});
        return Response.json({dados:[
          {id:1,ativo:true,auxilioAlimentacao:{descricao:"VR 20",valorAlimentacao:20},valorBeneficioAplicado:17},
          {id:2,ativo:false,auxilioAlimentacao:{descricao:"VR 25"}},
        ]});
      }
      if (url.pathname === "/v1/ausencias/2") {
        assert.equal(url.searchParams.get("page"),"1");
        return Response.json({dados:[
          {id:1,colaboradorId:2,inicio:"03-07-2026",fim:"30-10-2026",tipo:{denominacao:"LICENÇA MATERNIDADE"},abonada:true,observacoes:"dado privado"},
          {id:2,colaboradorId:2,inicio:"2026-11-15",fim:"2026-11-20",tipo:{denominacao:"FORA DO PERÍODO"}},
        ]});
      }
    }
    throw new Error("Unexpected endpoint in offline Edge test: " + url.origin + url.pathname);
  };
  try {
    await import("data:text/javascript;base64," + Buffer.from(output).toString("base64"));
    const request = (body = { start: "2026-09-26", end: "2026-10-25" }, auth = true) => handler(new Request("https://meal-edge.example.invalid/functions/v1/sync-benefit-meal", { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer fictional-jwt" } : {}) }, body: JSON.stringify(body) }));
    assert.equal((await request(undefined, false)).status, 401);
    role = "CONSULTA"; assert.equal((await request()).status, 403); assert.equal(calls.some(call => call.path.endsWith("employees")), false);
    role = "RH";
    const capability = await handler(new Request("https://meal-edge.example.invalid/functions/v1/sync-benefit-meal", { headers: { Authorization: "Bearer fictional-jwt" } }));
    assert.equal((await capability.json()).calculationVersion, 2);
    assert.equal(calls.some(call => call.method !== "GET" || call.path.endsWith("employees")), false);
    missingRates = true;
    assert.equal((await handler(new Request("https://meal-edge.example.invalid/functions/v1/sync-benefit-meal", { headers: { Authorization: "Bearer fictional-jwt" } }))).status, 503);
    assert.equal(calls.some(call => call.method !== "GET" || call.path.includes("espelho-ponto")), false);
    missingRates = false;
    assert.equal((await request({ start: "2026-02-30", end: "2026-10-25" })).status, 400);
    assert.equal((await request({ start: "2099-01-01", end: "2099-01-25" })).status, 400);
    const response = await request(); assert.equal(response.status, 200); assert.equal((await response.json()).runId, run);
    assert.deepEqual(saved.p_schedule_days, [{ employee_id: scheduled.id, days: 19 }, { employee_id: commercial.id, days: 20 }]);
    assert.equal(saved.p_rows.find(row => row.employee_id === commercial.id).city, "JOÃO PESSOA");
    assert.equal(saved.p_rows.find(row => row.employee_id === commercial.id).daily_value, 20);
    assert.equal(saved.p_schedule_revision, 2);
    assert.equal(saved.p_actor, actor); assert.equal(saved.p_rows.length, 1005); assert.equal(saved.p_rows[0].absence_days, 0); assert.equal(saved.p_rows[0].medical_days, 0); assert.equal(saved.p_rows[0].amount_due, null);
    assert.equal(saved.p_rows[0].calculation_version,2); assert.ok(saved.p_rows[0].rate_version_id); assert.deepEqual(insertedRun.rate_version_ids,rates.map(item=>item.id));
    assert.equal(saved.p_rows[0].daily_value, 25); assert.equal(saved.p_rows[0].calculation_status, "PENDING");
    const fixed = saved.p_rows.find(row => row.employee_id === employees[1004].id);
    assert.equal(fixed.daily_value, 23); assert.equal(fixed.amount_due, 506); assert.equal(fixed.payable_days, 22); assert.equal(fixed.calculation_status, "READY");
    assert.ok(calls.some(call => call.path.endsWith("employees") && call.offset === "1000"));
    assert.equal(calls.filter(call => call.path.endsWith("employees")).length, 3);
    missingMapping = false;
    medicalFailure = true;
    assert.equal((await request()).status, 200);
    assert.equal(saved.p_rows[0].absence_days, 0); assert.equal(saved.p_rows[0].medical_days, null); assert.ok(saved.p_warnings.length);
    assert.equal(saved.p_rows.find(row => row.employee_id === employees[1004].id).amount_due, null);
    assert.equal(calls.some(call => call.path.includes("benefit_aggregation")), false);
    const sourceCalls=calls.filter(call=>/espelho-ponto|atestado-medico/.test(call.path)).length;
    env.QUARK_AUTH_TOKEN='';
    assert.equal((await request({ action: "save_workdays", month: "2026-11", employeeId: scheduled.id, days: 31 })).status, 400);
    assert.equal((await request({ action: "save_workdays", month: "2026-11", employeeId: scheduled.id, days: 0 })).status, 200);
    assert.equal(savedOverride.p_actor, actor);
    assert.equal(savedOverride.p_month, "2026-11-01");
    assert.equal(savedOverride.p_days, 0);
    assert.equal((await request({ action: "save_workdays", month: "2026-11", employeeId: scheduled.id, days: null })).status, 200);
    assert.equal((await request({action:'save_rates',actor:'spoofed',city:'NATAL',month:'2027-01',changes:[{group:'TECNICO',dailyCents:2700,fixedDays:null,expectedId:rates[0].id}],note:'Reajuste'})).status,200);
    assert.equal(rateChanges.p_actor,actor); assert.equal(rateChanges.p_month,'2027-01-01');
    assert.equal(calls.filter(call=>/espelho-ponto|atestado-medico/.test(call.path)).length,sourceCalls);
    role='CONSULTA'; assert.equal((await request({action:'save_rates',city:'NATAL',month:'2027-01',changes:[]})).status,403);
    env.QUARK_AUTH_TOKEN="fictional-quark";
    const lookup={action:"quark_details",runId:run,employeeIds:[person.id]};
    assert.equal((await request(lookup)).status,403);
    role="RH";
    assert.equal((await request({...lookup,employeeIds:[employees[3].id]})).status,400,"An employee must belong to the requested snapshot.");
    detailsRateLimited=true;
    const limited=await (await request(lookup)).json();
    assert.match(limited.paused,/limitou/);
    assert.equal(limited.rows[0].details.benefit,null);
    assert.equal(calls.filter(call=>call.path==="/v1/ausencias/2").length,0,"A long Retry-After must pause the batch.");
    detailsRateLimited=false;
    const enriched=await (await request(lookup)).json();
    assert.deepEqual(enriched.rows[0].details.benefit.options,["VR 20"]);
    assert.deepEqual(enriched.rows[0].details.absences.entries,[{type:"LICENÇA MATERNIDADE",start_date:"2026-07-03",end_date:"2026-10-30",excused:true}]);
    assert.equal(JSON.stringify(enriched).includes("dado privado"),false);
    const count=calls.filter(call=>call.path==="/v1/ausencias/2").length;
    await request(lookup);
    assert.equal(calls.filter(call=>call.path==="/v1/ausencias/2").length,count,"Reopening an enriched snapshot must reuse the consulted details.");

    medicalFailure=false;
    const early = { start: "2026-09-26", end: "2026-10-25", action: "close_early", closeThrough: "2026-10-23" };
    assert.equal((await request({...early,closeThrough:"2026-10-25"})).status,400);
    assert.equal((await request({...early,closeThrough:"2026-09-25"})).status,400);
    const closed = await (await request(early)).json();
    assert.equal(closed.earlyClosed,true); assert.equal(closed.queriedThrough,"2026-10-23");
    assert.equal(insertedRun.early_closed,true); assert.equal(insertedRun.period_end,"2026-10-25");
    assert.equal(insertedRun.benefit_month,"2026-11-01"); assert.equal(insertedRun.triggered_by,actor);
    assert.equal(saved.p_warnings.length,0);
    assert.equal(saved.p_rows.find(row=>row.employee_id===employees[1004].id).calculation_status,"READY");
    const refreshed = await (await request()).json();
    assert.equal(refreshed.earlyClosed,true); assert.equal(refreshed.queriedThrough,"2026-10-23");
    const reopened = await (await request({start:early.start,end:early.end,action:"reopen"})).json();
    assert.equal(reopened.earlyClosed,false); assert.equal(reopened.queriedThrough,"2026-10-25");
  } finally { globalThis.fetch = oldFetch; if (oldDeno === undefined) delete globalThis.Deno; else globalThis.Deno = oldDeno; }
});
