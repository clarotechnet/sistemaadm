import { KM_WEEK_DAYS, kmDate, kmRange, type KmReportRow } from "../modules/benefits/km";
import type { KmWeek } from "../../supabase/functions/_shared/km-week";
import { downloadFile } from "../utils/download";

// Modelo de Natal: manter os cinco cabeçalhos e preencher apenas B e C.
export async function buildKmPaymentWorkbook(rows: KmReportRow[]) {
  if (!rows.length || rows.some(row => row.amountCents == null || !/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(row.plate))) {
    throw new Error("Confira as placas e os valores antes de exportar o pagamento.");
  }
  const XLSX = await import("xlsx");
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["NUMERO_DO_CARTAO", "PLACA", "VALOR", "Data de Validade", "Codigo Identificador"],
    ...rows.map(row => [null, row.plate, row.amountCents! / 100]),
  ]);
  sheet["!cols"] = [21.42578125, 9.85546875, 10.140625, 16.140625, 19.28515625].map(width => ({ width }));
  for (let i = 2; i <= rows.length + 1; i++) sheet["C" + i].z = '"R$"\\ #,##0.00;[Red]\\-"R$"\\ #,##0.00';
  XLSX.utils.book_append_sheet(book, sheet, "Planilha1");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "biff8" }));
}

export async function buildKmWorkbook(rows: KmReportRow[], week: KmWeek, cents: number) {
  if (!rows.length || cents <= 0 || rows.some(row => row.amountCents == null || row.paidLiters == null)) {
    throw new Error("Confira as pendências antes de exportar o pagamento.");
  }
  const XLSX = await import("xlsx");
  const book = XLSX.utils.book_new();
  const title = [
    ["RH TechNET · KM semanal", "Referência", kmDate(week.reference)],
    ["Rotas", kmRange(week.next), "Conferência", kmRange(week.previous)],
  ];
  const summary = XLSX.utils.aoa_to_sheet([...title,
    ["Nome", "Placa", "Litros previstos", "Atestados", "Faltas", "Frota", "Dias descontados",
      "Semana fixa", "Rotas previstas", "Rotas a pagar", "Preço por litro", "Valor a receber", "Litros a receber"],
    ...rows.map(row => [
      row.employee.name, row.plate, row.liters, row.certificates, row.absences, row.fleet, row.discounts,
      KM_WEEK_DAYS, row.routes, row.paid, cents / 100, row.amountCents! / 100, row.paidLiters,
    ]),
  ]);
  summary["!cols"] = [40, 24, 18, 24, 12, 12, 20, 16, 18, 16, 18, 20, 20].map(wch => ({ wch }));
  summary["!autofilter"] = { ref: "A3:M" + (rows.length + 3) };
  for (let index = 4; index <= rows.length + 3; index++) {
    for (const col of ["K", "L"]) summary[col + index].z = '"R$" #,##0.00';
  }
  XLSX.utils.book_append_sheet(book, summary, "KM semanal");
  const detail = XLSX.utils.aoa_to_sheet([
    ["Nome", "Placa", "Período", "Data", "Escala", "Ocorrências", "Resultado"],
    ...rows.flatMap(row => [row.review, row.planned].flatMap((dates, index) => dates.map(day => [
      row.employee.name, row.plate, index ? "Previsão" : "Conferência", kmDate(day.date),
      day.schedule, day.reasons.join(", "), day.result,
    ]))),
  ]);
  detail["!cols"] = [40, 14, 18, 15, 18, 35, 24].map(wch => ({ wch }));
  detail["!autofilter"] = { ref: detail["!ref"]! };
  XLSX.utils.book_append_sheet(book, detail, "Por dia");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx", compression: true }));
}

export async function downloadKmReport(rows: KmReportRow[], week: KmWeek, cents: number, format: "payment" | "detail") {
  const period = week.periods.routeStart + "_" + week.periods.routeEnd;
  if (format === "payment") {
    downloadFile(await buildKmPaymentWorkbook(rows), "KM_Pagamento_" + period + ".xls", "application/vnd.ms-excel");
    return;
  }
  const bytes = await buildKmWorkbook(rows, week, cents);
  downloadFile(bytes, "KM_" + period + ".xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}
