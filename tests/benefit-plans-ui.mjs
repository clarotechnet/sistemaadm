// Optional local browser check. All Supabase requests use fictional responses.
// Run Vite's Hostinger config with VITE_SUPABASE_URL=https://benefits-preview.supabase.co.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import * as XLSX from "xlsx";

const { chromium } = process.env.PLAYWRIGHT_PATH
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_PATH).href)
  : await import("playwright");
const baseUrl = process.env.BENEFITS_TEST_URL ?? "http://127.0.0.1:5174";
const userId = "11111111-1111-4111-8111-111111111111";
const user = { id: userId, aud: "authenticated", role: "authenticated", email: "rh@example.invalid", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const profile = { id: userId, full_name: "RH de Teste", email: user.email, department: "RH", job_title: "Analista", role: "ADMINISTRADOR", status: "ATIVO" };
const expires = Math.floor(Date.now() / 1000) + 3600;
const token = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: userId, exp: expires, iat: expires - 3600 })).toString("base64url")}.fictional-signature`;
const session = { access_token: token, refresh_token: "fictional-refresh", expires_at: expires, expires_in: 3600, token_type: "bearer", user };
const months = [
  { id: "october", competence: "10/2026", file_name: "folha-teste-outubro.xlsx", record_count: 1, updated_at: "2026-10-01T12:00:00Z", imported_by_name: profile.full_name, file_size: 100, logs: [] },
  { id: "september", competence: "09/2026", file_name: "folha-teste-setembro.xlsx", record_count: 1, updated_at: "2026-09-01T12:00:00Z", imported_by_name: profile.full_name, file_size: 100, logs: [] },
  { id: "august", competence: "08/2026", file_name: "folha-teste-agosto.xlsx", record_count: 1, updated_at: "2026-08-01T12:00:00Z", imported_by_name: profile.full_name, file_size: 100, logs: [] },
];
const comparison = kind => ({
  id: `saved-${kind}`, reference_file_name: `referencia-${kind}.xlsx`, tolerance: 0.01, processed_by_name: profile.full_name, processed_at: "2026-10-02T12:00:00Z",
  total_count: 1, ok_count: kind === "dental" ? 1 : 0, divergent_count: kind === "health" ? 1 : 0, missing_count: 0, difference_total: kind === "health" ? 10 : 0,
  payroll_comparison_rows: [{ cpf: "52998224725", name: "Funcionário Fictício", payroll_value: kind === "health" ? 110 : 20, reference_value: kind === "health" ? 90 : 20, difference: kind === "health" ? 20 : 0, liquid: 3000, column_count: 1, status: kind === "health" ? "DIVERGENTE" : "OK" }],
});
const errors = [], unexpectedHosts = [], deleted = [];
const baseSaves = [], comparisonSaves = [];
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM });

async function createFixture(viewport, hasPayroll = true, baseMode = "normal", options = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const actor={...user,id:options.actorId??userId};
  const actorProfile={...profile,id:actor.id,full_name:options.actorId?"Outra pessoa do RH":profile.full_name};
  const actorToken=`${token.split(".")[0]}.${Buffer.from(JSON.stringify({sub:actor.id,exp:expires,iat:expires-3600})).toString("base64url")}.fictional-signature`;
  const actorSession={...session,user:actor,access_token:actorToken};
  const saved = options.shared?.saved ?? { health: comparison("health"), dental: comparison("dental") };
  const base = options.shared?.base ?? ["health","dental"].map(kind=>({id:`base-${kind}`,kind,cpf:"52998224725",employee_name:"Funcionário Fictício",company:"Empresa teste",city:"Cidade teste",department:"RH",plan_name:kind==="health"?"HV":"Plano teste",discount_value:kind==="health"?100:20,status:"ATIVO",notes:"",metadata:{},effective_from:"2026-09-01",revision:1,source:"Base teste",created_at:"2026-09-01T12:00:00Z",created_by_name:profile.full_name}));
  await context.addCookies([{ name: "sb-benefits-preview-auth-token", value: "base64-" + Buffer.from(JSON.stringify(actorSession)).toString("base64url"), url: baseUrl }]);
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === baseUrl) { await route.continue(); return; }
    if (url.hostname !== "benefits-preview.supabase.co") {
      unexpectedHosts.push(url.hostname);
      await route.abort();
      return;
    }
    const table = url.pathname.split("/").at(-1);
    let body = [];
    if (url.pathname === "/auth/v1/user") body = actor;
    else if (table === "profiles") body = actorProfile;
    else if (table === "system_settings") body = { mask_cpf: false, file_retention: "NONE", financial_tolerance: 0.01 };
    else if (table === "employees") body = options.employees ?? [];
    else if (options.km && table === "benefit_km_base") {
      if(request.method()==="POST"){
        const member=request.postDataJSON();
        assert.ok(["ABC1D23","DEF5678"].includes(member.plate));
        assert.equal(member.liters,30);
        options.km.members.push(member);
        body={employee_id:member.employee_id};
      } else if (request.method()==="PATCH") {
        Object.assign(options.km.members[0],request.postDataJSON());
        body={employee_id:options.km.members[0].employee_id};
      } else body=options.km.members;
    }
    else if (options.km && table === "get_benefit_km_fleet") {
      const {p_reference,p_start}=request.postDataJSON();
      assert.equal(p_reference,"2026-12-28");
      assert.equal(p_start,options.km.start ?? "2026-12-23");
      body={start:p_start,reference:p_reference,checked_at:"2026-12-29T15:00:00Z",unlinked:0,days:options.km.days};
    }
    else if (options.km && table === "sync-benefit-km") {
      const {ids,mode,reference,periods}=request.postDataJSON();
      assert.equal(reference,"2026-12-29");
      assert.deepEqual(periods,{reviewStart:options.km.start ?? "2026-12-23",reviewEnd:"2026-12-28",
        routeStart:"2027-01-04",routeEnd:options.km.end ?? "2027-01-10"});
      assert.deepEqual([...ids].sort(),options.km.members.map(member=>member.employee_id).sort());
      options.km.calls.push(mode);
      const events=mode==="ponto" && periods.reviewStart<="2026-12-24" ? [
        {employee_id:options.km.members[0].employee_id,event_type:"ATESTADO",start_date:"2026-12-24",end_date:"2026-12-24"},
      ] : [];
      body={events,issues:{},checked:ids};
    }
    else if (options.km && table === "rh_schedule_snapshots") {
      const month=url.searchParams.get("schedule_month").slice(3,10);
      const dates=Array.from({length:31},(_,index)=>month+"-"+String(index+1).padStart(2,"0"));
      const assignments=Object.fromEntries(dates.map(date=>[date,["2027-01-08","2027-01-09","2027-01-10"].includes(date)?"F":"T1"]));
      body={schedule_month:month+"-01",revision:1,synced_at:"2026-12-27T10:00:00Z",
        schedules:[{city:"Natal",sector:"Campo",dates,people:[{login:"Z012",name:"Pessoa Exemplo",assignments}]},
          {city:"Recife",sector:"Suporte",dates,people:[{login:"Z013",name:"Pessoa de Conferência",assignments}]}]};
    }
    else if (options.operations && table === "get_aggregation_overview") {
      const official=options.operations.closings.find(item=>!item.reopened_at);
      body={rows:1,differences:1,approvedRevision:official?.revision??null};
    }
    else if (options.operations && table === "get_benefit_aggregation_draft") body={rows:[options.operations.row],signature:"fixture-draft"};
    else if (options.operations && table === "benefit_aggregation_maintenance_history") {
      assert.equal(url.searchParams.get("aggregation_id"),"eq.base-test");
      assert.equal(url.searchParams.get("competence"),"eq.2026-10-01");
      body=options.operations.history;
    }
    else if (options.operations && table === "benefit_aggregation_fleet_sync_runs") {
      assert.equal(url.searchParams.get("id"),"eq.fleet-latest");
      body={triggered_by_name:"RH Atual",source_as_of:"2026-10-16"};
    }
    else if (options.operations && table === "rh_schedule_snapshots") {
      body=url.searchParams.get("schedule_month")==="eq.2026-10-01"?[options.operations.schedule]:[];
    }
    else if (options.operations && table === "rh_schedule_employee_links") body=options.operations.links;
    else if (options.operations && table === "save_rh_schedule_employee_link") {
      const args=request.postDataJSON();
      assert.equal(args.p_revision,1);
      options.operations.links=[{schedule_login:args.p_login,employee_id:args.p_employee}];
      body=null;
    }
    else if (options.operations && table === "benefit_adjustments_feed") body=[{
      id:"audit-1",competence:"2026-10-01",kind:"MEAL_DAYS",subject:"Dias previstos manuais",employee_name:"Pessoa de Teste",
      previous_value:20,new_value:22,actor_name:actorProfile.full_name,changed_at:"2026-10-15T14:00:00Z",
    }];
    else if (options.operations && table === "benefit_aggregation_closings") {
      const id=url.searchParams.get("id");
      body=id?options.operations.closings.find(item=>"eq."+item.id===id):options.operations.closings;
    }
    else if (options.operations && table === "change_benefit_aggregation_closing") {
      const args=request.postDataJSON();
      options.operations.writes.push(args);
      if(args.p_reopen_id){
        const prior=options.operations.closings.find(item=>item.id===args.p_reopen_id);
        prior.reopened_at="2026-10-15T14:00:00Z";
        prior.reopened_by_name=actorProfile.full_name;
        body=prior.id;
      }else{
        const id=crypto.randomUUID();
        options.operations.closings.unshift({
          id,revision:options.operations.closings.length+1,row_count:1,
          approved_at:"2026-10-15T13:00:00Z",approved_by_name:actorProfile.full_name,reopened_at:null,
          snapshot_rows:[{...options.operations.row}],sources:{payroll_sources:[{file_name:"folha-teste-outubro.xlsx"}]},
        });
        body=id;
      }
    }
    else if (table === "benefit_plan_base_versions" || table === "list_benefit_plan_candidates") {
      if(baseMode==="error"){await route.fulfill({status:403,contentType:"application/json",body:JSON.stringify({code:"42501",message:"Acesso à base negado"})});return;}
      const args=table==="list_benefit_plan_candidates"?request.postDataJSON():null;
      const cpf=url.searchParams.get("cpf");
      body=baseMode==="empty"?[]:base.filter(row=>(args?row.kind===args.p_kind:"eq."+row.kind===url.searchParams.get("kind"))
        &&(!cpf||"eq."+row.cpf===cpf)
        &&(!args?.p_month||row.effective_from<=args.p_month||row.metadata?.coparticipationMonth===args.p_month.slice(0,7)));
    }
    else if (table === "save_benefit_plan_base") {
      const args=request.postDataJSON();baseSaves.push(args);
      for(const row of args.p_records)base.push({id:crypto.randomUUID(),kind:args.p_kind,cpf:row.cpf,employee_name:row.name,company:row.company,city:row.city,department:row.department,plan_name:row.plan,discount_value:row.value,status:row.status,notes:row.notes,metadata:row.metadata,effective_from:args.p_effective_from,revision:base.filter(item=>item.kind===args.p_kind&&item.cpf===row.cpf).length+1,source:args.p_source,created_at:new Date().toISOString(),created_by_name:profile.full_name});
      body={rows:args.p_records.length};
    } else if (table === "save_payroll_comparison") {
      const args=request.postDataJSON();comparisonSaves.push(args);const rows=args.p_rows;
      saved[args.p_kind]={...comparison(args.p_kind),reference_file_name:args.p_reference_file_name,payroll_comparison_rows:rows,total_count:rows.length,ok_count:rows.filter(r=>r.status==="OK").length,divergent_count:rows.filter(r=>r.status==="DIVERGENTE").length,missing_count:rows.filter(r=>r.status.includes("NÃO LOCALIZADO")).length,difference_total:rows.reduce((s,r)=>s+(r.difference??0),0)};
      body={ok:true};
    } else if (table === "benefit_aggregation_sync_runs") body = url.searchParams.get("competence")==="eq.2026-10-01"?{id:"run-test",status:url.searchParams.has("status")?"SUCCESS":"ERROR",started_at:"2026-10-15T12:00:00Z",completed_at:"2026-10-15T12:30:00Z",triggered_by_name:profile.full_name,processed_count:1,warning_message:null}:null;
    else if (table === "payroll_imports") body = !hasPayroll ? (url.searchParams.has("competence") ? null : []) : url.searchParams.has("competence") ? months.find(month => "eq." + month.competence === url.searchParams.get("competence")) : months;
    else if (table === "payroll_records") body = [{ cpf: "52998224725", name: "Funcionário Fictício", liquid: 3000, health_total: url.searchParams.get("payroll_import_id")==="eq.september"?100:110, dental_total: 20, health_columns: 1, dental_columns: 1, source_sheet: "Folha de teste" }];
    else if (table === "payroll_comparisons") body = url.searchParams.get("payroll_import_id") === "eq.october" ? saved[url.searchParams.get("kind").replace("eq.", "")] : null;
    else if (table === "delete_payroll_comparison") {
      const args = request.postDataJSON();
      assert.equal(args.p_payroll_import_id, "october");
      deleted.push(args.p_kind);
      saved[args.p_kind] = null;
      body = null;
    } else if (table === "user_presence") body = {};
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body ?? null) });
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(baseUrl + "/benefits");
  await page.getByRole("heading", { name: "Benefícios", exact: true }).first().waitFor();
  return { context, page, base, saved };
}

async function planWorkbook(page, headers, rows) {
  const bytes=await page.evaluate(async ({headers,rows})=>{
    const XLSX=await import("/node_modules/xlsx/xlsx.mjs"),book=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([headers,...rows]),"Base");
    return [...new Uint8Array(XLSX.write(book,{type:"array",bookType:"xlsx"}))];
  },{headers,rows});
  return {name:"base-planos-teste.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:Buffer.from(bytes)};
}

async function selectBaseFilter(page, label, values, selector=".plan-base-filters") {
  await page.locator(selector).getByRole("button",{name:label,exact:true}).click();
  const popup=page.getByRole("dialog",{name:`Filtrar por ${label}`,exact:true});
  await popup.getByRole("button",{name:"Mostrar todas",exact:true}).click();
  for(const value of values)await popup.getByRole("checkbox",{name:value,exact:true}).check();
  await popup.getByRole("button",{name:"Concluir",exact:true}).click();
}

async function selectPlanPeriod(page, month) {
  await page.getByLabel("Vigência do plano",{exact:true}).selectOption(month);
  await page.locator('.plan-base-table[aria-busy="false"]').waitFor();
}

async function showPlanHistory(page, enabled) {
  await page.getByLabel("Mostrar histórico de versões").setChecked(enabled);
  await page.locator('.plan-base-table[aria-busy="false"]').waitFor();
}

try {
  const { context, page } = await createFixture({ width: 1366, height: 768 });
  const modules = page.locator(".benefit-module-tabs");
  assert.deepEqual(await modules.locator("strong").allTextContents(), ["Agregamento", "Vale Alimentação", "Plano de Saúde", "Plano Odontológico", "KM"]);
  const km={members:[],days:[],calls:[]};
  const kmId="10000000-0000-4000-8000-000000000007";
  const weekly=await createFixture({width:1280,height:820},true,"normal",{km,employees:[
    {id:kmId,full_name:"Pessoa Exemplo",cpf:"52998224725",department:"Campo",status:"ATIVO",mapped_city:"Natal",external_id:"qa",external_unit_id:"unidade"},
    {id:"outro",full_name:"Pessoa de Conferência",cpf:"11144477735",department:"Suporte",status:"ATIVO",
      mapped_city:"Recife",external_id:"qa2",external_unit_id:"unidade"},
    {id:"sem-cpf",full_name:"Ana Teste",cpf:null,department:"Apoio",status:"ATIVO"},
    {id:"inativo",full_name:"Fora da equipe",status:"DESLIGADO"},
  ]});
  const screen=weekly.page;
  await screen.clock.setFixedTime(new Date("2026-12-29T12:00:00Z"));
  await screen.getByRole("button",{name:/^KM/}).click();
  const kmCardColors=()=>screen.locator(".km-benefit .panel").evaluateAll(cards=>cards.map(card=>getComputedStyle(card).backgroundColor));
  await screen.getByRole("button",{name:"Ativar tema escuro",exact:true}).click();
  await screen.locator(".km-benefit .km-empty h3").waitFor();
  const darkCards=await kmCardColors();
  const darkSurface=await screen.locator(".km-benefit .tabs").evaluate(node=>getComputedStyle(node).backgroundColor);
  assert.notEqual(darkSurface,"rgb(255, 255, 255)");
  assert.deepEqual(darkCards,[darkSurface,darkSurface]);
  await screen.getByRole("button",{name:"Abrir base de dados"}).click();
  assert.deepEqual(await kmCardColors(),[darkSurface]);
  const directory=screen.getByRole("group",{name:"Funcionários encontrados"});
  assert.equal(await directory.getByRole("button").count(),3);
  const plateInput=screen.getByLabel("Placa do veículo");
  const kmSearch=screen.getByPlaceholder("Digite o nome ou CPF");
  const addMember=screen.getByRole("button",{name:"Adicionar ao KM",exact:true});
  assert.ok(await plateInput.isEnabled() && await addMember.isEnabled());
  await plateInput.fill("abc-1d23");
  await kmSearch.fill("pessoa");
  await addMember.click();
  await screen.getByRole("alert").filter({hasText:/Selecione um funcionário/}).waitFor();
  assert.equal(km.members.length,0);
  await kmSearch.fill("conferencia");
  await kmSearch.press("Enter");
  assert.equal(await plateInput.inputValue(),"ABC1D23");
  await screen.getByRole("button",{name:"Trocar",exact:true}).click();
  await directory.getByRole("button",{name:/Ana Teste/}).click();
  await screen.getByRole("button",{name:"Salvar como inativo"}).waitFor();
  await screen.getByRole("button",{name:"Cancelar",exact:true}).click();
  await screen.getByRole("button",{name:"Ativar tema claro",exact:true}).click();
  assert.notEqual((await kmCardColors())[0],darkSurface);
  await kmSearch.fill("529.982.247-25");
  assert.equal(await directory.getByRole("button").count(),1);
  await screen.getByRole("button",{name:/Pessoa Exemplo/}).click();
  await plateInput.fill("abc-1");
  await addMember.click();
  await screen.getByRole("alert").filter({hasText:/Confira a placa/}).waitFor();
  await plateInput.fill("abc-1d23");
  await addMember.click();
  await screen.getByRole("alert").filter({hasText:/Informe os litros/}).waitFor();
  const litersInput=screen.getByLabel("Litros",{exact:true});
  await litersInput.fill("30");
  await addMember.click();
  await screen.getByRole("cell",{name:"ABC1D23"}).waitFor();
  await screen.getByRole("cell",{name:"30",exact:true}).waitFor();
  await screen.getByRole("button",{name:/Editar KM de/}).click();
  assert.equal(await litersInput.inputValue(),"30");
  await litersInput.fill("25,5");
  await screen.getByRole("button",{name:"Salvar alterações"}).click();
  await screen.getByRole("cell",{name:"25,5",exact:true}).waitFor();
  await screen.getByRole("button",{name:/Editar KM de/}).click();
  await litersInput.fill("30");
  await screen.getByRole("button",{name:"Salvar alterações"}).click();
  await screen.getByRole("cell",{name:"30",exact:true}).waitFor();
  assert.equal(await directory.getByRole("button",{name:/Pessoa Exemplo/}).count(),0);
  await directory.getByRole("button",{name:/Pessoa de Conferência/}).click();
  await plateInput.fill("def5678");
  await litersInput.fill("30");
  await addMember.click();
  await screen.getByRole("cell",{name:"DEF5678"}).waitFor();
  const kmFilters=screen.getByRole("group",{name:"Filtros do KM"});
  const memberPlates=screen.locator(".km-members tbody td:nth-child(5)");
  await selectBaseFilter(screen,"Setor",["Campo","Suporte"],".km-filters");
  assert.equal(await memberPlates.count(),2);
  await selectBaseFilter(screen,"Cidade",["Recife"],".km-filters");
  await kmFilters.getByLabel("Nome",{exact:true}).fill("conferencia");
  await kmFilters.getByLabel("CPF",{exact:true}).fill("111.444.777-35");
  assert.deepEqual(await memberPlates.allTextContents(),["DEF5678"]);
  await kmFilters.getByLabel("Placa",{exact:true}).fill("abc");
  assert.equal(await memberPlates.count(),0);
  await kmFilters.getByRole("button",{name:"Limpar filtros"}).click();
  assert.equal(await memberPlates.count(),2);
  await screen.getByRole("button",{name:"Relatório semanal"}).click();
  await screen.getByLabel("Data de referência").fill("2026-12-29");
  const generateKm=screen.getByRole("button",{name:"Gerar relatório",exact:true});
  assert.equal(await generateKm.isDisabled(),true);
  await screen.getByLabel(/Preço por litro/).fill("6,29");
  assert.equal(await screen.getByLabel("Início da conferência").inputValue(),"2026-12-23");
  assert.equal(await screen.getByLabel("Fim da conferência").inputValue(),"2026-12-28");
  assert.equal(await screen.getByLabel("Início das rotas").inputValue(),"2027-01-04");
  assert.equal(await screen.getByLabel("Fim das rotas").inputValue(),"2027-01-10");
  await screen.getByLabel("Fim da conferência").fill("2026-12-29");
  assert.ok(await generateKm.isDisabled());
  await screen.getByLabel("Fim da conferência").fill("2026-12-28");
  await screen.getByRole("button",{name:"Ativar tema escuro",exact:true}).click();
  await generateKm.click();
  const kmTable=screen.getByRole("table",{name:"Relatório semanal de KM"});
  await kmTable.getByText(/113,22/).waitFor();
  const people=kmTable.locator("tr.km-person");
  const kmTotal=screen.locator(".km-total strong");
  assert.equal(await people.count(),2);
  assert.match(await kmTotal.innerText(),/264,18/);
  await selectBaseFilter(screen,"Setor",["Campo"],".km-filters");
  await selectBaseFilter(screen,"Cidade",["Natal"],".km-filters");
  await kmFilters.getByLabel("Nome",{exact:true}).fill("exemplo");
  await kmFilters.getByLabel("CPF",{exact:true}).fill("982.247");
  assert.equal(await people.count(),1);
  assert.match(await kmTotal.innerText(),/113,22/);
  await kmFilters.getByLabel("Placa",{exact:true}).fill("def5678");
  assert.equal(await people.count(),0);
  assert.equal(await screen.getByRole("button",{name:/Exportar pagamento/}).isDisabled(),true);
  await kmFilters.getByLabel("Placa",{exact:true}).fill("abc-1d");
  const predictedLiters=kmTable.locator('td[data-label="Litros previstos"]');
  const paidLiters=kmTable.locator('td[data-label="Litros a receber"]');
  assert.equal(await predictedLiters.innerText(),"30");
  assert.equal(await kmTable.locator('td[data-label="Atestados"]').innerText(),"1");
  assert.equal(await kmTable.locator('td[data-label="Semana fixa"]').innerText(),"5");
  assert.equal(await kmTable.locator('td[data-label="Rotas previstas"]').innerText(),"4");
  assert.equal(await kmTable.locator('td[data-label="Rotas a pagar"]').innerText(),"3");
  assert.equal(await paidLiters.innerText(),"18 L");
  assert.deepEqual(await kmCardColors(),[darkSurface,darkSurface]);
  assert.deepEqual(km.calls,["ponto","ferias"]);
  km.days.push({employee_id:kmId,day:"2026-12-28",conflict:false});
  km.days.push({employee_id:kmId,day:"2026-12-24",conflict:false});
  await screen.getByRole("button",{name:"Atualizar Frota",exact:true}).click();
  await kmTable.getByText(/75,48/).waitFor();
  assert.match(await kmTotal.innerText(),/75,48/);
  assert.equal(await kmTable.locator('td[data-label="Dias descontados"]').innerText(),"2");
  assert.equal(await predictedLiters.innerText(),"30");
  assert.equal(await paidLiters.innerText(),"12 L");
  const detailsDownload=screen.waitForEvent("download");
  await screen.getByRole("button",{name:/Excel detalhado/}).click();
  const details=await detailsDownload;
  const kmDetails=XLSX.read(await readFile(await details.path()),{type:"buffer"}).Sheets["KM semanal"];
  assert.equal(kmDetails.C4.v,30);
  assert.deepEqual([kmDetails.H4.v,kmDetails.I4.v,kmDetails.J4.v],[5,4,2]);
  assert.equal(kmDetails.M4.v,12);
  assert.equal(kmDetails.L4.v,75.48);
  assert.equal(kmDetails.A5,undefined);
  const kmDownload=screen.waitForEvent("download");
  await screen.getByRole("button",{name:/Exportar pagamento/}).click();
  const file=await kmDownload;
  assert.equal(file.suggestedFilename(),"KM_Pagamento_2027-01-04_2027-01-10.xls");
  const kmPayment=XLSX.read(await readFile(await file.path()),{type:"buffer"}).Sheets.Planilha1;
  assert.equal(kmPayment.B2.v,"ABC1D23");
  assert.equal(kmPayment.C2.v,75.48);
  assert.equal(kmPayment.A2,undefined);
  assert.equal(kmPayment.B3,undefined);
  await kmTable.getByRole("button",{name:/Conferir dias/}).click();
  assert.match(await kmTable.locator(".km-formula").innerText(),/30 L ÷ 5 dias × 2 rotas = 12 L.*75,48/);
  assert.equal(await kmTable.locator("time").count(),13);
  await kmFilters.getByRole("button",{name:"Limpar filtros"}).click();
  assert.equal(await people.count(),2);
  assert.match(await kmTotal.innerText(),/226,44/);
  assert.deepEqual(km.calls,["ponto","ferias"]);
  await screen.getByLabel("Início da conferência").fill("2026-12-25");
  assert.equal(await kmTable.count(),0);
  km.start="2026-12-25";
  km.end="2027-01-07";
  km.days=km.days.filter(day=>day.day>=km.start);
  await screen.getByLabel("Fim das rotas").fill(km.end);
  await generateKm.click();
  await kmTable.getByText(/113,22/).waitFor();
  await kmFilters.getByLabel("Nome",{exact:true}).fill("exemplo");
  assert.equal(await paidLiters.innerText(),"18 L");
  await screen.setViewportSize({width:390,height:844});
  assert.ok(await screen.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
  await weekly.context.close();
  await modules.getByRole("button", { name: /Plano de Saúde/ }).click();
  await page.locator(".benefit-inner-tabs").getByRole("button", { name: "Conferência mensal", exact: true }).click();
  await page.getByRole("heading", { name: "Resultado · Plano de Saúde", exact: true }).waitFor();
  const competence = page.locator(".page-heading select");
  assert.equal(await competence.inputValue(), "2026-10");
  const live=page.locator(".plan-live-result");
  assert.equal(await live.getByRole("columnheader", { name: "Saúde Folha", exact: true }).count(), 1);
  assert.equal(await page.locator(".plan-monthly-comparison input[type=file]").count(),0);
  assert.match(await live.locator("tbody").textContent(),/100,00/);
  assert.doesNotMatch(await live.locator("tbody").textContent(),/90,00/);
  assert.equal(comparisonSaves.length,0,"Opening the automatic comparison must not overwrite saved history");
  assert.equal(await page.getByRole("button",{name:/Atualizar resultado salvo|Salvar conferência/}).count(),0);
  if(process.env.BENEFIT_SCREENSHOT)await page.screenshot({path:process.env.BENEFIT_SCREENSHOT,fullPage:true});
  await page.getByLabel("Pesquisar conferência por nome ou CPF").fill("nome inexistente");
  await live.getByText("Nenhum registro corresponde aos filtros aplicados.",{exact:true}).waitFor();
  await page.getByLabel("Pesquisar conferência por nome ou CPF").fill("");
  await page.locator(".filter-pills").getByRole("button", { name: "OK", exact: true }).click();
  await page.getByText("Nenhum registro corresponde aos filtros aplicados.", { exact: true }).waitFor();
  await page.locator(".filter-pills").getByRole("button", { name: "DIVERGENTES", exact: true }).click();
  assert.equal(await live.locator("tbody tr").count(), 1);
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Gerar Excel", exact: true }).click();
  assert.equal((await downloadEvent).suggestedFilename(), "Comparativo_health_10-2026.xlsx");
  await modules.getByRole("button", { name: /Plano Odontológico/ }).click();
  await page.locator(".benefit-inner-tabs").getByRole("button", { name: "Conferência mensal", exact: true }).click();
  await page.getByRole("heading", { name: "Resultado · Plano Odontológico", exact: true }).waitFor();
  assert.equal(await live.getByRole("columnheader", { name: "Odonto Folha", exact: true }).count(), 1);
  assert.match(await live.locator("tbody").textContent(),/20,00.*20,00.*OK/);
  assert.equal(await page.locator(".dropzone").count(), 0);
  await modules.getByRole("button", { name: /Plano de Saúde/ }).click();
  await page.locator(".benefit-inner-tabs").getByRole("button", { name: "Conferência mensal", exact: true }).click();
  await page.getByRole("heading", { name: "Resultado · Plano de Saúde", exact: true }).waitFor();
  await competence.selectOption("2026-09");
  await page.getByRole("heading", { name: "Resultado · Plano de Saúde", exact: true }).waitFor();
  assert.match(await live.locator("tbody").textContent(),/100,00.*100,00.*OK/);
  assert.equal(await page.locator(".plan-saved-result").count(),0);
  await competence.selectOption("2026-08");
  await page.getByRole("heading", { name: "Resultado · Plano de Saúde", exact: true }).waitFor();
  assert.match(await live.locator("tbody").textContent(),/110,00.*100,00.*DIVERGENTE/);
  assert.match(await page.locator(".plan-base-comparison").textContent(),/mesmo que a data da base seja diferente da folha/);
  await modules.getByRole("button",{name:/Plano Odontológico/}).click();
  await page.locator(".benefit-inner-tabs").getByRole("button",{name:"Conferência mensal",exact:true}).click();
  await page.getByRole("heading",{name:"Resultado · Plano Odontológico",exact:true}).waitFor();
  assert.match(await live.locator("tbody").textContent(),/20,00.*20,00.*OK/);
  await modules.getByRole("button",{name:/Plano de Saúde/}).click();
  await page.locator(".benefit-inner-tabs").getByRole("button",{name:"Conferência mensal",exact:true}).click();
  await competence.selectOption("2026-10");
  await page.getByRole("heading", { name: "Resultado · Plano de Saúde", exact: true }).waitFor();
  await page.locator(".plan-saved-result summary").click();
  assert.match(await page.locator(".plan-saved-result tbody").textContent(),/90,00/);
  await page.getByRole("button", { name: "Excluir resultado salvo", exact: true }).click();
  await page.locator(".modal").getByRole("button", { name: "Excluir resultado salvo", exact: true }).click();
  await page.getByText("Resultado salvo excluído",{exact:true}).waitFor();
  assert.equal(await live.locator("tbody tr").count(),1,"Deleting a snapshot must not hide the automatic comparison");
  assert.equal(comparisonSaves.length,0);
  assert.deepEqual(deleted, ["health"]);
  await page.locator(".control-sidebar nav").getByRole("button", { name: "Dados da Folha", exact: true }).click();
  assert.deepEqual(await page.locator(".control-content > .tabs > button").allTextContents(), ["Visão geral", "Importações"]);
  await page.locator(".control-content > .tabs").getByRole("button", { name: "Importações", exact: true }).click();
  await page.getByRole("heading", { name: "Importar Folha de Pagamento", exact: true }).waitFor();
  await context.close();

  const empty = await createFixture({ width: 1366, height: 768 }, false);
  await empty.page.locator(".benefit-module-tabs").getByRole("button", { name: /Plano de Saúde/ }).click();
  await empty.page.locator(".benefit-inner-tabs").getByRole("button", { name: "Conferência mensal", exact: true }).click();
  await empty.page.getByRole("heading", { name: "A Folha de Pagamento é obrigatória", exact: true }).waitFor();
  await empty.page.getByRole("button", { name: "Importar Folha de Pagamento", exact: true }).click();
  await empty.page.getByRole("heading", { name: "Importar Folha de Pagamento", exact: true }).waitFor();
  assert.equal(new URL(empty.page.url()).pathname, "/payroll");
  await empty.context.close();

  for(const mode of ["empty","error"]){
    const unavailable=await createFixture({width:1366,height:768},true,mode);
    await unavailable.page.locator(".benefit-module-tabs").getByRole("button",{name:/Plano de Saúde/}).click();
    await unavailable.page.locator(".benefit-inner-tabs").getByRole("button",{name:"Conferência mensal",exact:true}).click();
    if(mode==="empty")await unavailable.page.getByRole("heading",{name:"Nenhum cadastro na Base de dados deste plano",exact:true}).waitFor();
    else await unavailable.page.getByRole("alert").getByText("Acesso à base negado",{exact:true}).waitFor();
    assert.equal(await unavailable.page.locator(".plan-live-result").count(),0,"Unavailable base must not show a misleading saved result as the current calculation");
    await unavailable.context.close();
  }

  for (const width of [1024, 390]) {
    const mobile = await createFixture({ width, height: 844 });
    await mobile.page.locator(".benefit-module-tabs").getByRole("button", { name: /Plano Odontológico/ }).click();
  await mobile.page.locator(".benefit-inner-tabs").getByRole("button", { name: "Conferência mensal", exact: true }).click();
    await mobile.page.getByRole("heading", { name: "Resultado · Plano Odontológico", exact: true }).waitFor();
    await mobile.page.getByRole("button", { name: "Ativar tema escuro", exact: true }).click();
    assert.equal(await mobile.page.evaluate(() => document.documentElement.dataset.theme), "dark");
    assert.ok(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Benefit cards must not cause horizontal page overflow");
    await mobile.context.close();
  }
  const registry=await createFixture({width:1366,height:768});
  const colleague=await createFixture({width:1366,height:768},true,"normal",{shared:registry,actorId:"22222222-2222-4222-8222-222222222222"});
  await colleague.page.locator(".benefit-module-tabs").getByRole("button",{name:/Plano de Saúde/}).click();
  await colleague.page.locator(".benefit-inner-tabs").getByRole("button",{name:"Conferência mensal",exact:true}).click();
  await colleague.page.getByRole("heading",{name:"Resultado · Plano de Saúde",exact:true}).waitFor();
  assert.match(await colleague.page.locator(".plan-live-result tbody").textContent(),/100,00/);
  await colleague.page.getByLabel("Pesquisar conferência por nome ou CPF").fill("Funcionário");
  await registry.page.locator(".benefit-module-tabs").getByRole("button",{name:/Plano de Saúde/}).click();
  await registry.page.getByRole("heading",{name:"Base de dados · Plano de Saúde",exact:true}).waitFor();
  await selectPlanPeriod(registry.page,"2026-10");
  await registry.page.getByRole("button",{name:"Editar Funcionário Fictício",exact:true}).click();
  const editor=registry.page.getByRole("dialog",{name:"Cadastro do plano",exact:true});
  await editor.getByLabel("Desconto mensal (R$)",{exact:true}).fill("130,00");
  await editor.getByLabel("FATURA (R$) · opcional",{exact:true}).fill("140,80");
  await editor.getByLabel("OBS · observações (opcional)",{exact:true}).fill("Atualização do RH");
  await editor.getByRole("button",{name:"Salvar cadastro",exact:true}).click();
  await editor.waitFor({state:"hidden"});
  assert.equal(baseSaves.at(-1).p_records[0].value,130);
  assert.equal(baseSaves.at(-1).p_records[0].metadata.invoice,140.8);
  assert.equal(baseSaves.at(-1).p_records[0].notes,"Atualização do RH");
  assert.deepEqual(registry.base[0].metadata,{},"Editing creates a new version without changing the original invoice or notes");
  assert.equal(baseSaves.at(-1).p_effective_from,"2026-10-01");
  await colleague.page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await colleague.page.locator(".plan-live-result tbody td").filter({hasText:/130,00/}).waitFor();
  assert.equal(await colleague.page.getByLabel("Pesquisar conferência por nome ou CPF").inputValue(),"Funcionário","Background refresh must preserve work in the current screen");
  assert.equal(comparisonSaves.length,0,"Another user sees the updated base without anyone saving a comparison");
  await colleague.page.locator(".control-sidebar nav").getByRole("button",{name:"Dashboard",exact:true}).click();
  assert.match((await colleague.page.locator(".dashboard-review").textContent()).replace(/\u00a0/g," "),/diferença -R\$\s*20,00/);
  await colleague.context.close();
  await registry.page.locator(".benefit-inner-tabs").getByRole("button",{name:"Conferência mensal",exact:true}).click();
  await registry.page.getByRole("heading",{name:"Resultado · Plano de Saúde",exact:true}).waitFor();
  assert.match(await registry.page.locator(".plan-live-result tbody").textContent(),/130,00/);
  assert.match(await registry.page.locator(".plan-saved-result tbody").textContent(),/90,00/);
  assert.equal(comparisonSaves.length,0,"Editing the base recalculates the view without overwriting a snapshot");
  await registry.page.getByLabel("Tolerância da conferência pela base").fill("20,00");
  assert.match(await registry.page.locator(".plan-live-result tbody").textContent(),/OK/);
  await registry.page.getByLabel("Tolerância da conferência pela base").fill("-1");
  await registry.page.getByRole("alert").getByText("Informe uma tolerância válida, maior ou igual a zero.",{exact:true}).waitFor();
  assert.equal(await registry.page.locator(".plan-live-result").count(),0);
  await registry.page.getByLabel("Tolerância da conferência pela base").fill("0,00");
  assert.match(await registry.page.locator(".plan-live-result tbody").textContent(),/DIVERGENTE/);
  assert.equal(await registry.page.getByRole("button",{name:/Atualizar resultado salvo|Salvar conferência/}).count(),0);
  assert.equal(comparisonSaves.length,0);
  await registry.page.locator(".benefit-inner-tabs").getByRole("button",{name:"Base de dados",exact:true}).click();
  await registry.page.getByRole("button",{name:"Editar Funcionário Fictício",exact:true}).click();
  await editor.getByLabel("Situação do plano",{exact:true}).selectOption("INATIVO");
  await editor.getByLabel("Válido a partir de",{exact:true}).fill("2026-11");
  await editor.getByRole("button",{name:"Salvar cadastro",exact:true}).click();
  await editor.waitFor({state:"hidden"});
  await selectPlanPeriod(registry.page,"2026-09");
  assert.match(await registry.page.locator(".plan-base-table tbody").textContent(),/100,00/);
  await selectPlanPeriod(registry.page,"2026-11");
  assert.match(await registry.page.locator(".plan-base-table tbody").textContent(),/INATIVO/);
  await showPlanHistory(registry.page,true);
  assert.equal(await registry.page.locator(".plan-base-table tbody tr").count(),3);
  await showPlanHistory(registry.page,false);
  await registry.page.getByRole("button",{name:"Excluir Funcionário Fictício da base",exact:true}).click();
  await registry.page.getByRole("dialog").getByRole("button",{name:"Excluir da base",exact:true}).click();
  await registry.page.getByText("Cadastro excluído da base",{exact:true}).waitFor();
  await selectPlanPeriod(registry.page,"2026-09");
  assert.match(await registry.page.locator(".plan-base-table tbody").textContent(),/100,00/);
  await showPlanHistory(registry.page,true);
  assert.equal(await registry.page.locator(".plan-base-table tbody tr").count(),4);
  assert.match(await registry.page.locator(".plan-base-table tbody").textContent(),/EXCLUIDO/);
  await registry.page.locator(".benefit-module-tabs").getByRole("button",{name:/Agregamento/}).click();
  await registry.page.locator(".benefit-inner-tabs").getByRole("button",{name:"Agregamentos mensal",exact:true}).click();
  await registry.page.getByLabel("Competência do Agregamento", {exact:true}).selectOption("2026-10");
  await registry.page.getByText(/Última consulta salva pelo QuarkRH/).waitFor();
  const quarkNotice=registry.page.locator(".benefit-sync-notice").filter({hasText:"Última consulta salva pelo QuarkRH"});
  assert.match(await quarkNotice.textContent(),/15\/10\/2026/);
  assert.match(await quarkNotice.textContent(),/falhou/);
  await registry.context.close();

  const healthLocations = [
    { cpf:"52998224725", employee_name:"Pessoa de Natal", company:"VNA NAT", city:"", directoryCity:"Natal", unit:"VNA TELECOM LTDA - NATAL" },
    { cpf:"11144477735", employee_name:"Pessoa de Mossoró", company:"VNA MOS", city:"", directoryCity:"Mossoró", unit:"VNA TELECOM LTDA - Mossoró" },
    { cpf:"12345678909", employee_name:"Pessoa de Fortaleza", company:"", city:"", directoryCity:"Fortaleza", unit:"RDT TELECOM LTDA - FORTALEZA" },
    { cpf:"39053344705", employee_name:"Pessoa de Recife", company:"DMV RECIFE", city:"Recife", directoryCity:"Recife", unit:"DMV DINIZ - RECIFE" },
  ];
  const healthBase = healthLocations.map(({cpf,employee_name,company,city},index)=>({
    id:`health-location-${index}`,kind:"health",cpf,employee_name,company,city,department:"RH",plan_name:"Unimed",
    discount_value:100,status:"ATIVO",notes:"",metadata:{},effective_from:"2026-09-01",revision:1,source:"Base teste",
    created_at:"2026-09-01T12:00:00Z",created_by_name:profile.full_name,
  }));
  const locationFixture = await createFixture({width:1366,height:900},true,"normal",{
    shared:{base:healthBase},
    employees:healthLocations.map(item=>({cpf:item.cpf,mapped_city:item.directoryCity,external_unit_name:item.unit})),
  });
  const locationPage = locationFixture.page;
  const savesBeforeLocationFilter = baseSaves.length;
  await locationPage.locator(".benefit-module-tabs").getByRole("button",{name:/Plano de Saúde/}).click();
  await selectPlanPeriod(locationPage,"2026-11");
  const locationRows = locationPage.locator(".plan-base-table tbody tr");
  await locationRows.filter({hasText:"Pessoa de Fortaleza"}).getByText("Fortaleza",{exact:true}).waitFor();
  assert.match(await locationRows.filter({hasText:"Pessoa de Fortaleza"}).locator('[data-label="Empresa / cidade"]').textContent(),/RDT\s*Fortaleza/);
  await selectBaseFilter(locationPage,"Cidade",["Fortaleza","Mossoró","Natal","Recife"]);
  assert.equal(await locationRows.count(),4);
  await selectBaseFilter(locationPage,"Empresa",["VNA"]);
  assert.equal(await locationRows.count(),2,"VNA branch names share one company filter");
  await selectBaseFilter(locationPage,"Cidade",["Mossoró"]);
  assert.equal(await locationRows.count(),1);
  assert.match(await locationRows.textContent(),/Pessoa de Mossoró/);
  const locationsDownloadPromise=locationPage.waitForEvent("download");
  await locationPage.getByRole("button",{name:"Exportar base para fatura (.xlsx)",exact:true}).click();
  const locationsDownload=await locationsDownloadPromise;
  const locationsWorkbook=XLSX.read(await readFile(await locationsDownload.path()),{type:"buffer"});
  const exportedLocations=XLSX.utils.sheet_to_json(locationsWorkbook.Sheets.Base,{defval:null});
  assert.deepEqual(exportedLocations.map(row=>[row.EMPRESA,row.CIDADE]),[["VNA MOS","Mossoró"]]);
  await locationPage.getByRole("button",{name:"Limpar filtros",exact:true}).click();
  await selectBaseFilter(locationPage,"Empresa",["DMV","RDT"]);
  assert.equal(await locationRows.count(),2);
  assert.equal(baseSaves.length,savesBeforeLocationFilter);
  assert.equal(healthBase[1].city,"");
  await locationFixture.context.close();

  for(const kind of ["health","dental"]){
    const imported=await createFixture({width:1366,height:900}),p=imported.page;
    await p.locator(".benefit-module-tabs").getByRole("button",{name:kind==="health"?/Plano de Saúde/:/Plano Odontológico/}).click();
    await selectPlanPeriod(p,"2026-10");
    const file=await planWorkbook(p,["NOME","CPF","DESC FOLHA","PLANO","EMPRESA","CIDADE","SETOR","FATURA","OBS","COPARTICIPACAO","COMPETENCIA COPARTICIPACAO"],[
      ["Funcionário Fictício","52998224725",100,"Unimed","VNA","Natal","Técnica","124,50","Conferido pelo RH",12.5,"10/2026"],
      ["Pessoa de Recife","11144477735",20,"HV","DMV","Recife","RH",0,"",0,"10/2026"],
      ["Pessoa de Natal","12345678909",30,"Unimed","VNA","Natal","RH","","Observação detalhada para a equipe. ".repeat(6),"","10/2026"],
      ["Pessoa sem CPF","",10,"Unimed","VNA","Natal","RH",15,"Informar CPF","",""],
    ]);
    await p.locator(".plan-base-actions input[type=file]").setInputFiles(file);
    await p.getByText(/CPF não informado; cadastro não importado/).waitFor();
    await p.getByRole("button",{name:"Confirmar importação",exact:true}).click();
    await p.getByText("Base importada",{exact:true}).waitFor();
    const table=p.locator(".plan-base-table"),rows=table.locator("tbody tr");
    await rows.nth(2).waitFor();
    assert.equal(await rows.count(),3);
    assert.equal(await table.getByRole("columnheader",{name:"FATURA",exact:true}).count(),1);
    assert.equal(await table.getByRole("columnheader",{name:"OBS",exact:true}).count(),1);
    const first=rows.filter({hasText:"Funcionário Fictício"});
    assert.match(await first.locator('[data-label="FATURA"]').textContent(),/124,50/);
    assert.equal(await first.locator('[data-label="OBS"]').textContent(),"Conferido pelo RH");
    assert.match(await rows.filter({hasText:"Pessoa de Recife"}).locator('[data-label="FATURA"]').textContent(),/0,00/);
    assert.equal(await rows.filter({hasText:"Pessoa de Natal"}).locator('[data-label="FATURA"]').textContent(),"—");
    assert.match(await first.locator('[data-label="Coparticipação"]').textContent(),/12,50/);
    await first.getByRole("button",{name:/Editar coparticipação/}).click();
    const copartForm=p.getByRole("dialog",{name:"Editar coparticipação mensal",exact:true});
    await copartForm.getByLabel("Coparticipação mensal (R$)",{exact:true}).fill("34,90");
    await copartForm.getByRole("button",{name:"Salvar coparticipação",exact:true}).click();
    await copartForm.waitFor({state:"hidden"});
    assert.equal(baseSaves.at(-1).p_records[0].metadata.coparticipationOnly,true);
    assert.equal(baseSaves.at(-1).p_records[0].metadata.coparticipationMonth,"2026-10");
    assert.match(await first.locator('[data-label="Coparticipação"]').textContent(),/34,90/);
    assert.match(await first.locator('[data-label="Desconto previsto"]').textContent(),/100,00/);
    assert.equal(await rows.count(),3,"Monthly detail must not replace or duplicate registrations");
    await selectPlanPeriod(p,"2026-11");
    assert.match(await first.locator('[data-label="Coparticipação"]').textContent(),/^—/);
    const financialRow=imported.base.find(row=>row.kind===kind&&row.cpf==="52998224725"&&!row.metadata.coparticipationOnly);
    imported.base.push({...financialRow,id:`future-${kind}`,discount_value:160,effective_from:"2026-12-01",revision:imported.base.filter(row=>row.kind===kind&&row.cpf==="52998224725").length+1,metadata:{invoice:124.5}});
    await first.getByRole("button",{name:/Editar coparticipação/}).click();
    await copartForm.getByLabel("Coparticipação mensal (R$)",{exact:true}).fill("15,40");
    await copartForm.getByRole("button",{name:"Salvar coparticipação",exact:true}).click();
    await copartForm.waitFor({state:"hidden"});
    assert.equal(baseSaves.at(-1).p_records[0].value,160,"Read the current tariff before saving detail from an older displayed month");
    assert.equal(baseSaves.at(-1).p_effective_from,"2026-12-01","Keep the registration effective date for compatibility with older clients");
    assert.match(await first.locator('[data-label="Coparticipação"]').textContent(),/15,40/);
    await selectPlanPeriod(p,"2026-10");
    assert.match(await first.locator('[data-label="Coparticipação"]').textContent(),/34,90/);
    await p.getByRole("button",{name:"Editar Funcionário Fictício",exact:true}).click();
    const fullCopartForm=p.getByRole("dialog",{name:"Cadastro do plano",exact:true});
    await fullCopartForm.getByLabel("Coparticipação (R$) · opcional",{exact:true}).fill("35,70");
    await fullCopartForm.getByRole("button",{name:"Salvar cadastro",exact:true}).click();
    await fullCopartForm.waitFor({state:"hidden"});
    assert.equal(baseSaves.at(-1).p_records[0].metadata.coparticipationOnly,true,"Editing only monthly detail in the main editor must not replace the financial base either");
    assert.match(await first.locator('[data-label="Coparticipação"]').textContent(),/35,70/);
    assert.match(await first.locator('[data-label="Desconto previsto"]').textContent(),/100,00/);
    await p.locator(".benefit-inner-tabs").getByRole("button",{name:"Conferência mensal",exact:true}).click();
    const currentResult=p.locator(".plan-live-result tbody tr").filter({hasText:"Funcionário Fictício"});
    await currentResult.waitFor();
    assert.match(await currentResult.locator("td").nth(3).textContent(),/160,00/,"Monthly detail does not replace the latest tariff or get added to DESC FOLHA");
    await p.locator(".benefit-inner-tabs").getByRole("button",{name:"Base de dados",exact:true}).click();
    await selectBaseFilter(p,"Cidade",["Natal"]);assert.equal(await rows.count(),2);
    await selectPlanPeriod(p,"2026-08");
    assert.equal(await rows.count(),0);
    assert.equal(await p.locator(".plan-base-filters").getByRole("button",{name:"Cidade",exact:true}).textContent(),"Natal","A selected city stays visible when the displayed month has no entries");
    await selectPlanPeriod(p,"2026-10");
    await selectBaseFilter(p,"Setor",["RH"]);assert.equal(await rows.count(),1);
    assert.match(await rows.textContent(),/Pessoa de Natal/);
    await selectBaseFilter(p,"Plano",["HAPVIDA"]);assert.equal(await rows.count(),0);
    await p.getByRole("button",{name:"Limpar filtros",exact:true}).click();assert.equal(await rows.count(),3);
    await selectBaseFilter(p,"Cidade",["Natal","Recife"]);
    await selectBaseFilter(p,"Setor",["Técnica","RH"]);
    await selectBaseFilter(p,"Plano",["Unimed"]);assert.equal(await rows.count(),2,"OR within each filter and AND across filters");
    const baseDownloadPromise=p.waitForEvent("download");
    await p.getByRole("button",{name:"Exportar base para fatura (.xlsx)",exact:true}).click();
    const baseDownload=await baseDownloadPromise;
    assert.equal(baseDownload.suggestedFilename(),`Base_${kind==="health"?"Plano_de_Saude":"Plano_Odontologico"}_2026-10.xlsx`);
    const exported=XLSX.read(await readFile(await baseDownload.path()),{type:"buffer"});
    const exportedRows=XLSX.utils.sheet_to_json(exported.Sheets.Base,{defval:null});
    assert.equal(exportedRows.length,2);assert.equal(exportedRows[0].PLANO,"Unimed");
    assert.equal(exportedRows[0]["DESC FOLHA"],100);assert.equal(exportedRows[0].COPARTICIPACAO,35.7);
    assert.equal(exportedRows[0].FATURA,124.5);assert.equal(exportedRows[0].OBS,"Conferido pelo RH");
    assert.equal(exportedRows[0]["COMPETENCIA COPARTICIPACAO"],"10/2026");
    const modelDownloadPromise=p.waitForEvent("download");
    await p.getByRole("button",{name:"Baixar modelo de importação (.xlsx)",exact:true}).click();
    const modelDownload=await modelDownloadPromise;
    const model=XLSX.read(await readFile(await modelDownload.path()),{type:"buffer"});
    assert.equal(model.Sheets.Base.A2,undefined);assert.equal(model.Sheets.Base.I1.v,"COPARTICIPACAO");
    assert.ok(model.SheetNames.includes("Como importar"));
    await showPlanHistory(p,true);
    assert.equal(await p.getByRole("button",{name:"Exportar base para fatura (.xlsx)",exact:true}).isDisabled(),true);
    await showPlanHistory(p,false);
    await p.getByRole("button",{name:"Limpar filtros",exact:true}).click();
    await p.getByLabel("Pesquisar cadastro do plano",{exact:true}).fill("Conferido pelo RH");assert.equal(await rows.count(),1);
    await p.getByRole("button",{name:"Limpar filtros",exact:true}).click();
    const update=await planWorkbook(p,["NOME","CPF","DESC FOLHA"],[["Funcionário Fictício","52998224725",105]]);
    await p.locator(".plan-base-actions input[type=file]").setInputFiles(update);
    await p.getByRole("button",{name:"Confirmar importação",exact:true}).click();
    await p.getByRole("region",{name:"Conferir importação da base"}).waitFor({state:"hidden"});
    const savedRow=baseSaves.at(-1).p_records[0];
    assert.deepEqual([savedRow.city,savedRow.department,savedRow.plan,savedRow.metadata.invoice,savedRow.notes],["Natal","Técnica","Unimed",124.5,"Conferido pelo RH"]);
    assert.equal(savedRow.value,105);assert.equal(await rows.count(),3,"Importing one CPF must preserve employees omitted from the file");
    assert.match(await first.locator('[data-label="Coparticipação"]').textContent(),/35,70/,"A mass adjustment without COPART preserves that month's detail");
    await p.getByRole("button",{name:"Editar Funcionário Fictício",exact:true}).click();
    const form=p.getByRole("dialog",{name:"Cadastro do plano",exact:true});
    assert.equal(await form.getByLabel("FATURA (R$) · opcional",{exact:true}).inputValue(),"124,50");
    await form.getByLabel("FATURA (R$) · opcional",{exact:true}).fill("");
    await form.getByLabel("OBS · observações (opcional)",{exact:true}).fill("Observação revisada");
    await form.getByRole("button",{name:"Salvar cadastro",exact:true}).click();
    await form.waitFor({state:"hidden"});
    assert.equal(baseSaves.at(-1).p_records[0].metadata.invoice,null);assert.equal(baseSaves.at(-1).p_records[0].value,105);
    assert.equal(await first.locator('[data-label="FATURA"]').textContent(),"—");
    assert.equal(await first.locator('[data-label="OBS"]').textContent(),"Observação revisada");
    if(kind==="health"){
      if(process.env.BENEFIT_BASE_SCREENSHOT)await p.screenshot({path:process.env.BENEFIT_BASE_SCREENSHOT,fullPage:true});
      for(const width of [1366,1024,390]){
        await p.setViewportSize({width,height:900});
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Base filters and table fit the page at ${width}px`);
        assert.ok(await p.locator(".plan-base-scroll").evaluate(el=>el.scrollWidth<=el.clientWidth+1),`All base fields fit without horizontal scrolling at ${width}px`);
        if(process.env.BENEFIT_BASE_SCREENSHOT&&width!==1366)await p.screenshot({path:process.env.BENEFIT_BASE_SCREENSHOT.replace(/\.png$/,`-${width}.png`),fullPage:true});
      }
      await p.getByRole("button",{name:"Ativar tema escuro",exact:true}).click();
      await selectBaseFilter(p,"Cidade",["Recife"]);assert.equal(await rows.count(),1);
      assert.equal(await p.locator(".plan-base-filters").getByRole("button",{name:"Cidade",exact:true}).textContent(),"Recife");
      if(process.env.BENEFIT_BASE_SCREENSHOT)await p.screenshot({path:process.env.BENEFIT_BASE_SCREENSHOT.replace(/\.png$/,"-dark-mobile.png"),fullPage:true});
    }
    await imported.context.close();
  }
  for(const [kind,file,expected] of [["health",process.env.BENEFIT_HEALTH_FILE,127],["dental",process.env.BENEFIT_DENTAL_FILE,209]])if(file){
    const imported=await createFixture({width:1366,height:768});
    await imported.page.locator(".benefit-module-tabs").getByRole("button",{name:kind==="health"?/Plano de Saúde/:/Plano Odontológico/}).click();
    await selectPlanPeriod(imported.page,"2026-09");
    await imported.page.locator(".plan-base-actions input[type=file]").setInputFiles(file);
    await imported.page.getByRole("button",{name:"Confirmar importação",exact:true}).click();
    await imported.page.getByText("Base importada",{exact:true}).waitFor();
    const request=baseSaves.at(-1);assert.equal(request.p_kind,kind);assert.equal(request.p_records.length,expected);assert.equal(request.p_effective_from,"2026-09-01");
    const pending=request.p_records.filter(row=>row.status==="PENDENTE");assert.equal(pending.length,kind==="dental"?1:0);
    if(kind==="dental"){assert.equal(pending[0].value,null);assert.deepEqual(pending[0].metadata.sourceConflicts.map(row=>row.value),[13.86,55.44]);}
    await imported.context.close();
  }
  const operations={
    row:{id:"row-test",competence:"2026-10-01",aggregation_id:"base-test",employee_id:"employee-test",cpf:"52998224725",
      employee_name:"Pessoa de Teste",company:"VNA",city:"NATAL",base_value:1000,employment_status:"ATIVO",
      admission_date:null,termination_date:null,absence_days:0,medical_days:0,vacation_days:0,maintenance_vehicle_days:5,
      employment_days:30,payable_days:25,amount_due:833.35,calculation_note:"",synced_at:"2026-10-15T12:30:00Z",
      maintenance_is_manual:true,fleet_maintenance_days:2,fleet_run_id:"fleet-latest",fleet_synced_at:"2026-10-16T12:30:00Z"},
    history:[
      {id:"sync",event_kind:"FROTA",previous_days:1,new_days:2,previous_source:"FROTA",manual_preserved:true,
        fleet_run_id:"fleet-2",source_as_of:"2026-10-15",recorded_by_name:"RH Sincronização",recorded_at:"2026-10-15T12:00:00Z"},
      {id:"edit",event_kind:"MANUAL",previous_days:1,new_days:5,previous_source:"FROTA",
        recorded_by_name:"RH Ajuste",recorded_at:"2026-10-14T12:00:00Z"},
      {id:"legacy",event_kind:"INICIAL_FROTA",previous_days:null,new_days:1,previous_source:null,
        fleet_run_id:"fleet-1",source_as_of:"2026-10-13",recorded_by_name:"RH Inicial",recorded_at:"2026-10-13T12:30:00Z"},
    ],
    closings:[],writes:[],links:[],
    schedule:{schedule_month:"2026-10-01",revision:1,synced_at:"2026-10-15T12:30:00Z",schedules:[{
      city:"natal",sector:"vt",dates:["2026-10-01"],people:[{
        name:"Nome na escala",login:"Z123",jobTitle:"Técnico",fixedRest:"",assignments:{"2026-10-01":"M. 1"},
      }],
    }]},
  };
  const employeeId="10000000-0000-4000-8000-000000000003";
  const closingFixture=await createFixture({width:1366,height:900},true,"normal",{
    operations,employees:[{id:employeeId,full_name:"Pessoa de Teste",cpf:"52998224725",mapped_city:"Natal",department:"Técnica",status:"ATIVO"}],
  });
  const closing=closingFixture.page;
  await closing.goto(baseUrl+"/");
  await closing.getByRole("button",{name:"Revisar Agregamento",exact:true}).click();
  assert.match(closing.url(),/revisar=aggregation&mes=2026-10/);
  assert.equal(await closing.getByLabel("Competência do Agregamento",{exact:true}).inputValue(),"2026-10");
  const monthlyTable=closing.getByRole("table",{name:"Apuração mensal do Agregamento"});
  await monthlyTable.getByText("Pessoa de Teste",{exact:true}).waitFor();
  assert.equal(await monthlyTable.getByText("Manual",{exact:true}).count(),1);
  const maintenance=closing.getByRole("dialog",{name:"Histórico de manutenção"});
  await monthlyTable.getByRole("button",{name:/Histórico de manutenção/}).click();
  await maintenance.getByText("Ajuste manual por RH Ajuste",{exact:true}).waitFor();
  assert.equal(await maintenance.locator("dd").allTextContents().then(values=>values.join(" · ")),"5 dias · Ajuste manual");
  const events=await maintenance.getByRole("listitem").allTextContents();
  assert.equal(events.length,4);
  assert.match(events[0],/Sincronizado no RH por RH Atual/);
  assert.match(events[1],/1 → 2 dias.*ajuste manual foi mantido/);
  assert.match(events[2],/1 → 5 dias/);
  assert.match(events[3],/1 diaSincronizado no RH por RH Inicial/);
  assert.doesNotMatch(events[3],/→/);
  await maintenance.getByRole("button",{name:"Fechar"}).click();
  const automatic=await createFixture({width:390,height:844},true,"normal",{operations:{
    ...operations,history:operations.history.slice(-1),
    row:{...operations.row,maintenance_is_manual:false,maintenance_vehicle_days:1,fleet_maintenance_days:1,
      fleet_run_id:"fleet-1",fleet_synced_at:"2026-10-13T12:30:00Z"},
  }});
  await automatic.page.goto(baseUrl+"/");
  await automatic.page.getByRole("button",{name:"Revisar Agregamento",exact:true}).click();
  await automatic.page.getByRole("button",{name:/Histórico de manutenção/}).click();
  const fleetOnly=automatic.page.getByRole("dialog",{name:"Histórico de manutenção"});
  await fleetOnly.getByText("Sincronizado no RH por RH Inicial",{exact:true}).waitFor();
  assert.deepEqual(await fleetOnly.locator("dd").allTextContents(),["1 dia","Frota"]);
  assert.equal(await fleetOnly.getByRole("listitem").count(),1);
  assert.equal(await fleetOnly.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
  await automatic.context.close();
  const sidebarToggle=closing.getByRole("button",{name:"Recolher ou expandir menu lateral",exact:true});
  const monthlyToolbar=closing.locator(".aggregation-toolbar-monthly");
  for(const width of [1440,1280]){
    await closing.setViewportSize({width,height:900});
    for(const sidebar of ["aberto","recolhido"]){
      const toolbar=await monthlyToolbar.evaluate(node=>{
        const search=node.querySelector(".search-box").getBoundingClientRect();
        const actions=node.querySelector(".aggregation-monthly-actions");
        const controls=[...actions.querySelectorAll(":scope > button, .month-picker-control")].map(item=>item.getBoundingClientRect());
        return {
          searchLeft:search.left,searchBottom:search.bottom,
          actionsLeft:actions.getBoundingClientRect().left,
          bottoms:controls.map(item=>item.bottom),
          right:Math.max(...controls.map(item=>item.right)),
          boundary:node.getBoundingClientRect().right,
        };
      });
      const scope=`${width}px com menu ${sidebar}`;
      assert.ok(Math.max(...toolbar.bottoms)-Math.min(...toolbar.bottoms)<=2,`Competência e ações na mesma linha em ${scope}`);
      assert.ok(toolbar.right<=toolbar.boundary+1,`Ações dentro da barra em ${scope}`);
      if(Math.abs(toolbar.searchBottom-toolbar.bottoms[0])>2){
        assert.ok(Math.abs(toolbar.actionsLeft-toolbar.searchLeft)<=1,`Segunda linha alinhada à esquerda em ${scope}`);
      }
      await sidebarToggle.click();
    }
  }
  for(const view of [{width:1366,height:900},{width:390,height:844}]){
    await closing.setViewportSize(view);
    const dimensions=await monthlyTable.evaluate(node=>({
      table:node.getBoundingClientRect().width,available:node.parentElement.clientWidth,page:document.documentElement.scrollWidth,
    }));
    assert.ok(dimensions.table<=dimensions.available+1);
    assert.ok(dimensions.page<=view.width+1);
  }
  await closing.getByRole("button",{name:"Aprovar fechamento",exact:true}).click();
  await closing.getByRole("dialog").getByRole("button",{name:"Confirmar aprovação",exact:true}).click();
  await closing.getByRole("heading",{name:"Fechamento aprovado · Versão 1",exact:true}).waitFor();
  assert.equal(operations.writes[0].p_signature,"fixture-draft");
  assert.equal(await closing.getByRole("button",{name:"Atualizar pelo QuarkRH",exact:true}).isDisabled(),true);
  operations.row.amount_due=950;
  operations.row.maintenance_vehicle_days=1;
  const downloaded=closing.waitForEvent("download");
  await closing.getByRole("button",{name:"Baixar Excel aprovado",exact:true}).click();
  const savedFile=await downloaded;
  assert.equal(savedFile.suggestedFilename(),"pagamento_agregamento_2026-10_v1.xlsx");
  const workbook=XLSX.read(await readFile(await savedFile.path()));
  assert.equal(workbook.Sheets.VNA.B2.v,833.35);
  await closing.getByRole("button",{name:"Reabrir fechamento",exact:true}).click();
  await closing.getByRole("dialog").getByRole("button",{name:"Confirmar reabertura",exact:true}).click();
  await monthlyTable.getByText(/950,00/).waitFor();
  await closing.getByText("Versões aprovadas",{exact:true}).click();
  const historyDownload=closing.waitForEvent("download");
  await closing.getByRole("button",{name:"Baixar versão 1",exact:true}).click();
  const archived=XLSX.read(await readFile(await (await historyDownload).path()));
  assert.equal(archived.Sheets.VNA.B2.v,833.35);
  await closing.setViewportSize({width:1366,height:900});
  await closing.goto(baseUrl+"/escalas");
  await closing.getByLabel("Competência da escala",{exact:true}).selectOption("2026-10");
  await closing.getByRole("button",{name:"Vínculos com o RH",exact:true}).click();
  const links=closing.getByRole("dialog",{name:"Vínculos com o cadastro do RH",exact:true});
  await links.getByRole("button",{name:"Vincular",exact:true}).click();
  await links.getByLabel("Funcionário do RH",{exact:true}).fill("Pessoa de Teste");
  await links.getByRole("radio",{name:/Pessoa de Teste/}).check();
  await links.getByRole("button",{name:"Confirmar vínculo",exact:true}).click();
  await links.getByRole("cell",{name:"Pessoa de Teste",exact:true}).waitFor();
  assert.deepEqual(operations.links,[{schedule_login:"Z123",employee_id:employeeId}]);
  await closing.goto(baseUrl+"/history");
  await closing.getByRole("button",{name:"Ajustes de benefícios",exact:true}).click();
  const history=closing.getByRole("region",{name:"Ajustes de benefícios",exact:true});
  await history.getByRole("cell",{name:"22",exact:true}).waitFor();
  await history.getByRole("cell",{name:"RH de Teste",exact:true}).waitFor();
  await closingFixture.context.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpectedHosts, []);
  console.log("Benefits UI passed: plan reconciliation, coparticipation, imports, responsive Agregamento, closing approval, reopening and the archived Excel.");
} catch(error) {
  for(const context of browser.contexts())for(const page of context.pages())if(!page.isClosed())console.log(JSON.stringify({url:page.url(),dialogs:await page.getByRole("dialog").allTextContents(),labels:await page.locator(".plan-base-editor label").allTextContents(),pageErrors:errors}));
  throw error;
} finally {
  await browser.close();
}
