import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import type { Employee } from "../src/types";
import { calculateKm, emptyKmFilters, filterKmMembers, kmRateCents, kmSchedules, parseKmLiters } from "../src/modules/benefits/km";
import { buildKmPaymentWorkbook, buildKmWorkbook } from "../src/services/benefit-km-export";
import { kmQuarkPeriods, kmWeek, type KmFleet, type KmOccurrence } from "../supabase/functions/_shared/km-week";
import { kmQuarkBatch } from "../supabase/functions/sync-benefit-km/quark";

const now = new Date("2027-01-10T12:00:00Z");
const week = kmWeek("2026-12-29", now);
const employee = { id: "a", name: "Pessoa Exemplo", cpf: "52998224725", department: "Campo", city: "Natal" } as Employee;
const member = { plate: "ABC1D23", employee, active: true, liters: 30 };
const registry = { employees: [{ id:"a", full_name:"Pessoa Exemplo", cpf:employee.cpf, external_unit_name:"Natal", mapped_city:"Natal" }], links: [] };
const vehicles: KmFleet = { start:week.periods.reviewStart, reference:week.periods.reviewEnd, checked_at:"2026-12-29T13:00:00Z", days:[], unlinked:0 };
const event = (event_type: KmOccurrence["event_type"], start_date: string, end_date = start_date) =>
  ({ employee_id: "a", event_type, start_date, end_date });
function compute(events: KmOccurrence[] = [], fleet = vehicles, changes: Record<string,string> = {}, liters: number | null = 30, rate = "5,29") {
  const assignments: Record<string,string> = Object.fromEntries([...week.previous,...week.next].map(date=>[date,"T1"]));
  Object.assign(assignments, { "2026-12-27":"F", "2027-01-09":"F", "2027-01-10":"Folga", ...changes });
  const snapshots = week.months.map(month => ({
    schedule_month:month+"-01", synced_at:"2026-12-28T12:00:00Z", revision:1,
    schedules:[{ city:"Natal", sector:"Instalação", dates:Object.keys(assignments).filter(date=>date.startsWith(month)),
      people:[{ name:"Pessoa Exemplo", login:"A123", jobTitle:"", fixedRest:"", assignments }] }],
  }));
  return calculateKm({ ...member, liters }, week, kmRateCents(rate), kmSchedules(registry,snapshots), { events, issues:{} }, fleet);
}

test("KM exclui o dia de referência e sugere a próxima segunda a domingo, inclusive na virada de ano", () => {
  assert.deepEqual(week.months, ["2026-12","2027-01"]);
  assert.equal(week.previous[0],"2026-12-23");
  assert.equal(week.previous.length,6);
  assert.equal(week.previous[5],"2026-12-28");
  assert.deepEqual(week.next,["2027-01-04","2027-01-05","2027-01-06","2027-01-07","2027-01-08","2027-01-09","2027-01-10"]);
  const friday = kmWeek("2027-01-01",now);
  assert.deepEqual(friday.next,week.next);
  assert.equal(kmWeek("2027-01-03",now).next[0],"2027-01-04");
  assert.equal(kmWeek("2027-01-04",now).next[0],"2027-01-11");
  assert.throws(()=>kmWeek("2027-01-11",now));
  assert.throws(()=>kmWeek("2026-11-31",now));
  for(const invalid of ["0","5,291","-5","5abc","1e6",""]) assert.equal(kmRateCents(invalid),0);
  assert.equal(kmRateCents("5.29"),529);
  assert.equal(kmRateCents("5,2"),520);
});

test("KM aceita os dois intervalos manuais, valida o corte e carrega somente os meses selecionados", () => {
  const periods={reviewStart:"2026-11-27",reviewEnd:"2026-12-03",routeStart:"2027-01-31",routeEnd:"2027-02-01"};
  const selected=kmWeek(week.reference,now,periods);
  assert.deepEqual(kmQuarkPeriods(week.reference,now,periods),periods);
  assert.equal(kmQuarkPeriods(week.reference,now).reviewEnd,week.reference);
  assert.deepEqual(selected.months,["2026-11","2026-12","2027-01","2027-02"]);
  assert.equal(selected.previous.length,7);
  assert.deepEqual(selected.next,["2027-01-31","2027-02-01"]);
  for (const change of [{reviewEnd:"2026-12-29"},{reviewStart:"2026-11-26"},{routeEnd:""},
    {routeStart:"2027-02-02"},{routeStart:"2026-12-29",routeEnd:"2026-12-30"}]) {
    assert.throws(()=>kmWeek(week.reference,now,{...periods,...change}));
  }
});

test("KM combina nome, CPF, setores, cidades e placa com buscas parciais e sem acentos", () => {
  const other = { ...member, plate:"DEF5678", employee:{ ...employee, id:"b", name:"Maria de Sá",
    cpf:"111.444.777-35", department:"Instalação", city:"João Pessoa" } };
  const unknown = { ...member, employee:{ ...employee, id:"c", department:"", city:undefined } };
  const entries = [member,other,unknown];
  const criteria = { name:"maria de sa", cpf:"444.777", cities:["JOAO PESSOA"], departments:["INSTALACAO"], plate:"def-56" };
  assert.deepEqual(filterKmMembers(entries,criteria),[other]);
  assert.deepEqual(filterKmMembers(entries,{...criteria,departments:["CAMPO"]}),[]);
  assert.deepEqual(filterKmMembers(entries,{...emptyKmFilters,cpf:"11144477735"}),[other]);
  assert.deepEqual(filterKmMembers(entries,{...emptyKmFilters,cpf:"abc"}),[]);
  assert.deepEqual(filterKmMembers(entries,{...emptyKmFilters,departments:["CAMPO","INSTALACAO"],cities:["NATAL","JOAO PESSOA"]}),[member,other]);
  assert.deepEqual(filterKmMembers(entries,{...emptyKmFilters,departments:[""],cities:[""]}),[unknown]);
  assert.deepEqual(filterKmMembers(entries,emptyKmFilters),entries);
});

test("KM usa a cota de cinco dias, inclui plantão e exclui férias e folgas", () => {
  const full = compute();
  assert.deepEqual([full.routes,full.paid,full.amountCents],[5,5,15870]);
  const duty = compute([],vehicles,{"2027-01-10":"PLANTÃO"});
  assert.deepEqual([duty.routes,duty.paidLiters,duty.amountCents],[6,36,19044]);
  const holidays = compute([event("FERIAS","2026-12-22","2026-12-25"), event("FALTA","2026-12-24"),
    event("ATESTADO","2026-12-27"), event("FERIAS","2027-01-04","2027-01-05")]);
  assert.deepEqual([holidays.routes,holidays.discounts,holidays.paid],[3,0,3]);
  assert.deepEqual([holidays.paidLiters,holidays.amountCents],[18,9522]);
});

test("KM 5×2 paga 18 L e R$ 113,22 por 30 L a R$ 6,29 com um feriado e um dia descontado", () => {
  const fourRoutes = {"2027-01-08":"Feriado"};
  const full = compute([], vehicles, fourRoutes, 30, "6,29");
  assert.deepEqual([full.routes, full.paid, full.paidLiters, full.amountCents], [4, 4, 24, 15096]);
  for (const reason of ["ATESTADO", "FALTA"] as const) {
    const row = compute([event(reason,"2026-12-23")], vehicles, fourRoutes, 30, "6,29");
    assert.deepEqual([row.routes, row.discounts, row.paid, row.paidLiters, row.amountCents], [4, 1, 3, 18, 11322]);
  }
  const shorter = compute([], vehicles, {...fourRoutes,"2027-01-07":"F"}, 30, "6,29");
  assert.deepEqual([shorter.routes, shorter.paidLiters, shorter.amountCents], [3, 18, 11322]);
});

test("KM desconta as ocorrências da previsão e arredonda os litros e centavos só no fim", () => {
  const partial=compute([event("ATESTADO","2026-12-23","2026-12-24")],vehicles,{"2027-01-08":"F"});
  assert.deepEqual([partial.routes, partial.discounts, partial.paid, partial.paidLiters, partial.amountCents],[4,2,2,12,6348]);
  const fractional=compute([event("FALTA","2026-12-23")],vehicles,{"2027-01-08":"F"},30.001,"6,29");
  assert.deepEqual([fractional.paidLiters, fractional.amountCents],[18.001,11322]);
  const noRoutes=compute([event("FERIAS","2027-01-04","2027-01-10")]);
  assert.deepEqual([noRoutes.paidLiters,noRoutes.amountCents],[0,0]);
  const pending=compute([],vehicles,{},null);
  assert.deepEqual([pending.paidLiters,pending.amountCents],[null,null]);
  assert.equal(compute([],vehicles,{},27.5).amountCents,14548);
  assert.equal(parseKmLiters("27,500"),27.5);
  for(const value of ["0","-30","","3,5555","1e3","10000"]) assert.equal(parseKmLiters(value),null);
});

test("KM desconta uma única diária mesmo com fontes sobrepostas e limita o pagamento a zero", () => {
  const same = compute([event("ATESTADO","2026-12-23","2026-12-24"),event("FALTA","2026-12-23"),
    event("FALTA","2026-12-22"), event("FALTA","2026-12-30")], {
    ...vehicles, days:["2026-12-23","2026-12-23","2026-12-27","2026-12-28","2026-12-29"].map(day=>({employee_id:"a",day,conflict:false})),
  });
  assert.deepEqual([same.absences,same.certificates,same.fleet,same.discounts,same.paid,same.amountCents],[1,2,2,3,2,6348]);
  assert.equal(same.paidLiters,12);
  const allMissed=compute([event("FALTA",week.previous[0],week.reference)]);
  assert.deepEqual([allMissed.paidLiters,allMissed.amountCents],[0,0]);
  assert.equal(compute([],vehicles,{"2026-12-24":"AT","2026-12-25":"Falta","2026-12-26":"Férias"}).paid,3);
});

test("KM sinaliza vínculo, escala e devolução conflitantes antes de pagar", () => {
  const conflict = compute([], {...vehicles,days:[{employee_id:"a",day:"2026-12-24",conflict:true}]});
  assert.equal(conflict.paid,null);
  assert.equal(conflict.paidLiters,null);
  assert.match(conflict.issues.join(" "),/Frota/);
  assert.equal(compute([],vehicles,{"2027-01-04":""}).amountCents,null);
  assert.equal(compute([event("FALTA","2026-12-28")],vehicles,{"2026-12-28":""}).paid,null);
  assert.throws(()=>compute([],{...vehicles,start:"2026-12-22"}));
  assert.throws(()=>compute([],{...vehicles,reference:"2026-12-22"}));
  assert.equal(calculateKm(member,week,529,new Map(),{events:[],issues:{}},vehicles).paid,null);
});

test("KM consulta férias do QuarkRH nos dois períodos e marca pendência em consulta incompleta", async () => {
  const people = [{id:"a",external_id:"qa",external_unit_id:"unidade-teste"}];
  const result=await kmQuarkBatch(people,week.periods,"ferias",async () => ({ totalPages:1, content:[
    {inicio:"28/12/2026",fim:"03/01/2027"}, {inicio:"10/12/2026",fim:"20/12/2026"},
    {inicio:"29/12/2026",fim:"03/01/2027"}, {inicio:"10/01/2027",fim:"15/01/2027"},
  ] }));
  assert.deepEqual(result.events,[event("FERIAS","2026-12-28","2027-01-03"),event("FERIAS","2027-01-10","2027-01-15")]);
  const error=await kmQuarkBatch(people,week.periods,"ferias",async()=>{throw new Error("indisponível")});
  assert.ok(error.issues.a);
});

test("KM confirma as duas fontes da unidade e limita o espelho à semana de conferência", async () => {
  const people=[{id:"a",external_id:"qa",external_unit_id:"unidade"}];
  const result=await kmQuarkBatch(people,week.periods,"ponto",async path=>{
    if(path.includes("espelho-ponto"))return {totalPages:1,content:[
      {colaboradorId:"qa",dia:"22/12/2026",tipoDesconto:"FALTA",horasAusencia:"08:00"},
      {colaboradorId:"qa",dia:"23/12/2026",tipoDesconto:"FALTA",horasAusencia:"08:00"},
      {colaboradorId:"qa",dia:"30/12/2026",tipoDesconto:"FALTA",horasAusencia:"08:00"},
    ]};
    return {totalPages:1,content:[{colaboradorId:"qa",dataAtestado:"28/12/2026",dataTerminoAtestado:"30/12/2026"},
      {colaboradorId:"qa",dataAtestado:"29/12/2026",dataTerminoAtestado:"30/12/2026"}]};
  });
  assert.deepEqual(result.issues,{});
  assert.deepEqual(result.events.map(row=>[row.event_type,row.start_date]),[["FALTA","2026-12-23"],["ATESTADO","2026-12-28"]]);
  const pending=await kmQuarkBatch(people,week.periods,"ponto",async()=>{throw new Error("unidade indisponível")});
  assert.ok(pending.issues.a);
});

test("Pagamento segue o modelo XLS de Natal com dados apenas na placa e no valor, inclusive zero", async () => {
  const row=compute([event("ATESTADO","2026-12-23")],vehicles,{"2027-01-08":"F"},30,"6,29");
  const zero=compute([event("FALTA",week.previous[0],week.reference)]);
  const file=await buildKmPaymentWorkbook([row,{...zero,plate:"XYZ1234"}]);
  const book=XLSX.read(file,{type:"array",cellNF:true});
  assert.deepEqual(book.SheetNames,["Planilha1"]);
  const sheet=book.Sheets.Planilha1;
  assert.deepEqual(XLSX.utils.sheet_to_json(sheet,{header:1,defval:null}),[
    ["NUMERO_DO_CARTAO","PLACA","VALOR","Data de Validade","Codigo Identificador"],
    [null,member.plate,113.22,null,null], [null,"XYZ1234",0,null,null],
  ]);
  assert.equal(sheet.B2.t,"s");
  assert.equal(sheet.C2.t,"n");
  assert.match(sheet.C2.z,/R\$/);
  await assert.rejects(buildKmPaymentWorkbook([{...row,amountCents:null}]));
});

test("Excel detalhado mostra semana fixa, rotas previstas e a pagar, litros e valor", async () => {
  const row=compute([event("ATESTADO","2026-12-23")],vehicles,{"2027-01-08":"F"},30,"6,29");
  const file=await buildKmWorkbook([row],week,629);
  const book=XLSX.read(file,{type:"array"}), sheet=book.Sheets[book.SheetNames[0]];
  assert.equal(sheet.B4.v,member.plate);
  assert.equal(sheet.C4.v,30);
  assert.deepEqual([sheet.H3.v,sheet.I3.v,sheet.J3.v],["Semana fixa","Rotas previstas","Rotas a pagar"]);
  assert.deepEqual([sheet.H4.v,sheet.I4.v,sheet.J4.v],[5,4,3]);
  assert.equal(sheet.K4.v,6.29);
  assert.equal(sheet.L4.v,113.22);
  assert.equal(sheet.M3.v,"Litros a receber");
  assert.equal(sheet.M4.t,"n");
  assert.equal(sheet.M4.v,18);
  assert.equal(sheet.N4,undefined);
  assert.equal(sheet["!autofilter"]?.ref,"A3:M4");
  const detail=book.Sheets[book.SheetNames[1]];
  assert.equal(detail.D2.v,"23/12/2026");
  assert.equal(detail.D14.v,"10/01/2027");
  assert.equal(detail["!autofilter"]?.ref,"A1:G14");
  await assert.rejects(buildKmWorkbook([{...row,amountCents:null}],week,529));
});
