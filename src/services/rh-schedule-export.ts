import { scheduleScopeLabel, type ScheduleReportRow } from "../modules/schedules/report";
import { downloadFile } from "../utils/download";

const summaryHeaders = [
  "Nome", "Login", "Cidade", "Frente", "Dias no período", "Dias trabalhados", "Dias com atividade",
  "M.2 descontados", "Folgas", "Férias/Licença", "Faltas", "Atestados (AT)", "Sem escala",
  "Plantões dom./feriados", "Folgas na semana", "Data inicial", "Data final", "Escala fixa",
];
const dailyHeaders = [
  "Data", "Nome", "Login", "Código", "Classificação", "Conta como dia trabalhado?", "Domingo/Feriado",
  "Regra M.2", "Cidade", "Frente", "Plantão",
];
const dateLabel = (date: string) => date.split("-").reverse().join("/");
const yesNo = (value: boolean) => value ? "Sim" : "Não";

export async function buildRhScheduleWorkbook(rows: readonly ScheduleReportRow[], month: string) {
  if (!rows.length) throw new Error("Nenhum colaborador nos filtros para exportar.");
  const XLSX = await import("xlsx");
  const workbook = XLSX.utils.book_new();
  const competence = dateLabel(month);
  workbook.Props = { Author: "RH Controle", Title: `Relatório de Escalas · ${competence}` };

  const summary = rows.map(row => [
    row.name, row.login, scheduleScopeLabel(row.city), scheduleScopeLabel(row.sector), row.days.length,
    row.workedDays, row.activityDays, row.m2Days, row.daysOff, row.leaveDays, row.absences, row.certificates,
    row.unassigned, row.onCall, row.weekdayRest, dateLabel(row.days[0].date), dateLabel(row.days[row.days.length - 1].date),
    [row.workCycle, row.fixedRest].filter(Boolean).join(" · ") || "Não informada",
  ]);
  const daily = rows.flatMap(row => row.days.map(day => [
    dateLabel(day.date), row.name, row.login, day.code, day.classification, yesNo(day.worked), day.specialDate,
    day.excludedM2 ? "Não conta como dia trabalhado" : "", scheduleScopeLabel(row.city), scheduleScopeLabel(row.sector),
    yesNo(day.onCall),
  ]));

  function addSheet(name: string, intro: string[][], headers: string[], entries: (string | number)[][], widths: number[]) {
    const sheet = XLSX.utils.aoa_to_sheet([...intro, headers, ...entries]);
    const lastColumn = headers.length - 1;
    const headerRow = intro.length;
    if (intro.length) {
      sheet["!merges"] = intro.flatMap((cells, row) => cells.length ? [{ s: { r: row, c: 0 }, e: { r: row, c: lastColumn } }] : []);
    }
    sheet["!cols"] = widths.map(wch => ({ wch }));
    sheet["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: headerRow, c: 0 }, e: { r: headerRow + entries.length, c: lastColumn } }) };
    XLSX.utils.book_append_sheet(workbook, sheet, name);
  }

  const summaryIntro = [
    ["Relatório de Escalas · Resumo por colaborador"],
    [`Competência ${competence} · M.2 em MDU, Construção e Desconexão conta como atividade e fica fora dos dias trabalhados.`],
    [],
  ];
  addSheet("Resumo por colaborador", summaryIntro, summaryHeaders, summary, [40, 14, 19, 21, 17, 19, 20, 18, 11, 18, 10, 17, 13, 24, 19, 14, 14, 32]);
  addSheet("Detalhamento diário", [], dailyHeaders, daily, [14, 40, 14, 20, 24, 29, 38, 32, 19, 21, 13]);
  return new Uint8Array(XLSX.write(workbook, { type: "array", bookType: "xlsx", compression: true }));
}

export async function downloadRhScheduleReport(rows: readonly ScheduleReportRow[], month: string) {
  const bytes = await buildRhScheduleWorkbook(rows, month);
  downloadFile(bytes, `Relatorio_escalas_${month}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}
