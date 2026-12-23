import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import { buildScheduleReport, scheduleMonthDates } from "../src/modules/schedules/report";
import { buildRhScheduleWorkbook } from "../src/services/rh-schedule-export";
import { readOfficialSchedules } from "../supabase/functions/_shared/rh-schedules";
import { mealDaysFromSchedules } from "../supabase/functions/_shared/meal-schedule-days";

const month = "2026-12";
const source = {
  city: "fortaleza", sector: "desconexao", schedule_month: `${month}-01`, updated_at: "2026-11-20T11:00:00Z",
  payload: {
    dates: ["2026-12-06", "2026-12-04", "2026-12-25", "2026-12-01"],
    people: [
      { name: "COLABORADORA FICTÍCIA", login: "00019", jobTitle: "Técnica", fixedRest: "SÁBADO", assignments: {
        "2026-11-30": "T1", "2026-12-01": "T1", "2026-12-02": "F", "2026-12-03": "FE", "2026-12-04": "AT",
        "2026-12-05": "Falta", "2026-12-06": "M.2", "2026-12-07": "LIC", "2026-12-25": "Plantão", "2027-01-01": "T1",
      } },
      { name: "=TEXTO DE TESTE", assignments: { "2026-12-01": "M.2", "2026-12-06": "BH" } },
    ],
  },
};

test("canonical snapshot compares official schedules by content and rejects partial or invalid shapes", () => {
  const adjusted = structuredClone(source);
  adjusted.updated_at = "2026-11-27T12:00:00Z";
  adjusted.payload.dates.reverse();
  adjusted.payload.people.reverse();
  Object.assign(adjusted.payload.people[1].assignments, { "2026-12-08": " " });
  const canonical = readOfficialSchedules([source], month);
  assert.deepEqual(readOfficialSchedules([adjusted], month), canonical);
  Object.assign(adjusted.payload.people[1].assignments, { "2026-12-25": "Folga" });
  assert.notDeepEqual(readOfficialSchedules([adjusted], month), canonical);
  assert.deepEqual(readOfficialSchedules([], month), []);
  assert.throws(() => readOfficialSchedules(undefined, month));
  assert.throws(() => readOfficialSchedules([source], "2026-11"));
  assert.throws(() => readOfficialSchedules([source, source], month));
  Object.assign(adjusted.payload.people[1].assignments, { "2026-12-32": "T1" });
  assert.throws(() => readOfficialSchedules([adjusted], month));
});

test("monthly summary keeps the Supervisores distinction between M.2, work, plantões and days off", () => {
  const normalFront = { ...source, sector: "vt" };
  const report = buildScheduleReport(readOfficialSchedules([source, normalFront], month), month);
  const row = report.find(item => item.login === "00019" && item.sector === "desconexao")!;
  assert.equal(row.days.length, 31);
  assert.equal(row.workedDays, 2);
  assert.equal(row.activityDays, 3);
  assert.equal(row.m2Days, 1);
  assert.equal(row.daysOff, 1);
  assert.equal(row.weekdayRest, 1);
  assert.equal(row.leaveDays, 2);
  assert.equal(row.absences, 1);
  assert.equal(row.certificates, 1);
  assert.equal(row.onCall, 2);
  assert.equal(row.unassigned, 23);
  assert.deepEqual(row.days[5], {
    date: "2026-12-06", code: "M.2", kind: "work", classification: "Trabalho / turno", worked: false,
    specialDate: "Domingo", excludedM2: true, onCall: true,
  });
  const vtRow = report.find(item => item.login === "00019" && item.sector === "vt")!;
  assert.equal(vtRow.workedDays, 3);
  assert.equal(vtRow.days[5].excludedM2, false);
  assert.equal(report.find(item => item.name.startsWith("=") && item.sector === "desconexao")?.weekdayRest, 0);
});

test("export has the summary and full daily entries with numeric counts and literal employee fields", async () => {
  const rows = buildScheduleReport(readOfficialSchedules([source], month), month);
  const workbook = XLSX.read(await buildRhScheduleWorkbook(rows, month), { type: "array" });
  assert.deepEqual(workbook.SheetNames, ["Resumo por colaborador", "Detalhamento diário"]);
  const summary = workbook.Sheets[workbook.SheetNames[0]];
  const daily = workbook.Sheets[workbook.SheetNames[1]];
  assert.equal(summary.A5.v, "=TEXTO DE TESTE");
  assert.equal(summary.A5.f, undefined);
  assert.equal(summary.B6.v, "00019");
  assert.equal(summary.F6.v, 2);
  assert.equal(summary.N6.v, 2);
  assert.equal(summary.R4.v, "Escala fixa");
  assert.equal(summary.R5.v, "Não informada");
  assert.equal(summary.R6.v, "SÁBADO");
  assert.equal(summary["!autofilter"]?.ref, "A4:R6");
  assert.equal(daily["!autofilter"]?.ref, "A1:K63");
  assert.equal(daily.D38.v, "M.2");
  assert.equal(daily.F38.v, "Não");
  assert.equal(daily.K38.v, "Sim");
});

test("fixed schedule in Excel uses the source tabs for the cycle and the saved weekday for the rest day", async () => {
  const withCycle = (source_sheet: string) => readOfficialSchedules([{ ...source, source_sheet }], month)[0];
  const schedule = withCycle("Desconexão 2026-12 - 5X2 | Desconexão · Equipe 2 - 5×2");
  assert.equal(schedule.workCycle, "5×2");
  assert.equal(withCycle("Escala - 6X1").workCycle, "6×1");
  assert.equal(withCycle("Escala - 5X2 | Escala - 6X1").workCycle, undefined);
  assert.equal(withCycle("Escala - 5X2 | Dezembro").workCycle, undefined);

  const rows = buildScheduleReport([schedule], month);
  const workbook = XLSX.read(await buildRhScheduleWorkbook(rows, month), { type: "array" });
  assert.equal(workbook.Sheets["Resumo por colaborador"].R5.v, "5×2");
  assert.equal(workbook.Sheets["Resumo por colaborador"].R6.v, "5×2 · SÁBADO");
});

test("schedule and meal reports use the city of each uniquely identified RH employee across all fronts", async () => {
  const competence = "2027-01";
  const dates = scheduleMonthDates(competence);
  const assignments = Object.fromEntries(dates.map((date, index) => [date, index < 20 ? "M. 1" : "Folga"]));
  const person = (name: string, login = "") => ({ name, login, jobTitle:"Vendedor", fixedRest:"", assignments });
  const sameName = { id:"sales-1", full_name:"Vendedor Teste", cpf:"52998224725", external_unit_name:"RDT TELECOM LTDA - JOAO PESSOA", mapped_city:"João Pessoa" };
  const confirmed = { id:"tech-1", full_name:"Pessoa do RH", cpf:"12345678901", external_unit_name:"Empresa - Recife", mapped_city:"Recife" };
  const schedules = [{ city:"fortaleza", sector:"comercial-rdt", dates, people:[person("VENDEDOR TESTE")] },
    { city:"natal", sector:"instalacao", dates, people:[person("Nome abreviado", "Z123"), person("Vaga ainda não cadastrada")] }];
  const registry = { employees:[sameName, confirmed], links:[{schedule_login:"Z123",employee_id:confirmed.id}] };
  const original = structuredClone(schedules);
  const report = buildScheduleReport(schedules, competence, registry);
  const sales = report.find(row=>row.name==="VENDEDOR TESTE")!;
  assert.equal(sales.city,"joao-pessoa"); assert.equal(sales.sourceCity,"fortaleza"); assert.equal(sales.workedDays,20);
  const linked = report.find(row=>row.login==="Z123")!;
  assert.equal(linked.city,"recife"); assert.equal(linked.workedDays,20);
  const unmatched = report.find(row=>row.name==="Vaga ainda não cadastrada")!;
  assert.equal(unmatched.city,"natal"); assert.equal(unmatched.registryCity,null);
  assert.deepEqual(schedules,original);
  const days = mealDaysFromSchedules(registry.employees,schedules,competence,registry.links);
  assert.deepEqual(days,[{employee_id:sameName.id,days:20},{employee_id:confirmed.id,days:20}]);
  const workbook=XLSX.read(await buildRhScheduleWorkbook(report,competence),{type:"array"});
  const summary=XLSX.utils.sheet_to_json<string[]>(workbook.Sheets["Resumo por colaborador"],{header:1});
  const daily=XLSX.utils.sheet_to_json<string[]>(workbook.Sheets["Detalhamento diário"],{header:1});
  assert.equal(summary.find(row=>row[0]===sales.name)?.[2],"João Pessoa");
  const salesDays=daily.filter(row=>row[1]===sales.name);
  assert.equal(salesDays.length,31);
  assert.ok(salesDays.every(row=>row[8]==="João Pessoa"));
});
