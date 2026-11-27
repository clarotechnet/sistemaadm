import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import { buildScheduleReport } from "../src/modules/schedules/report";
import { buildRhScheduleWorkbook } from "../src/services/rh-schedule-export";
import { readOfficialSchedules } from "../supabase/functions/_shared/rh-schedules";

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
