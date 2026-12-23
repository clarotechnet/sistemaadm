import { mealCalculationNote, mealDailyRate, mealDays, mealGroupLabels, mealPlannedDaysLabel, mealPlannedDaysSourceLabel, mealQuarkLabels, type MealEvent, type MealRow } from "../../supabase/functions/_shared/meal-domain";
import { listMealEvents, type MealRun } from "./benefit-meal";
import type { MealRateVersion } from "../../supabase/functions/_shared/meal-policy";
import { isMealPreviewRun, mealPaymentDisplay, mealPaymentSummary } from "../modules/benefits/meal-preview";
import { formatCpf } from "../utils/cpf";
import { downloadFile } from "../utils/download";

const dateLabel = (value: string) => value.split("-").reverse().join("/");
const monthLabel = (value: string) => value.slice(0, 7).split("-").reverse().join("/");
const timeLabel = (value: string | null) => value ? new Date(value).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "Não concluída";
const money = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const rateReference = "Diária de referência pela regra atual; não registrada nesta consulta e sem recalcular dias ou totais salvos.";
const rowNotes = (row: MealRow, currentRates?: boolean, rates?: MealRateVersion[], month?: string, previewRun: MealRun | null = null) => {
  const source = mealPlannedDaysSourceLabel(row);
  const estimateNote = previewRun && mealPaymentDisplay(row, previewRun).estimated ? `Prévia com ocorrências consultadas até ${dateLabel(previewRun.queried_through)}.` : "";
  return [estimateNote, mealDailyRate(row, currentRates, rates, month).preview ? rateReference : "", source ? `Dias previstos · ${source}.` : "", mealCalculationNote(row), ...row.issues].filter(Boolean).join(" ");
};
function financialSummary(rows: MealRow[], previewRun: MealRun | null) {
  const summary = mealPaymentSummary(rows, previewRun);
  if (previewRun) return `PRÉVIA · ${summary.estimated} estimado(s) · ${summary.calculated} calculado(s) · ${summary.pending} pendente(s). Total estimado: ${summary.calculated + summary.estimated ? money(summary.total) : "Pendente"}. Ocorrências consultadas até ${dateLabel(previewRun.queried_through)}. Valores sujeitos à atualização até o fechamento.`;
  return `${summary.calculated} de ${rows.length} cálculo(s) concluído(s). Total calculado: ${money(summary.total)}. ${summary.pending} pendente(s); valores ausentes não são zero. Dias dos demais grupos ainda serão definidos pelo RH.`;
}
const headers = ["Funcionário", "CPF", "Setor / Equipe", "Cargo", "Faltas (dias)", "Atestados (dias)", "Dias para desconto", "Dias previstos", "Dias a pagar", "Valor diário (R$)", "Valor a receber (R$)", "Empresa / Unidade", "Cidade", "Situação", "Grupo", "Consulta até", "Observações", "Benefício no QuarkRH", "Tipo de afastamento", "Datas das faltas", "Datas dos atestados"];
const xml = (value: unknown) => Array.from(String(value ?? "")).filter(char => char.charCodeAt(0) >= 32 || [9, 10, 13].includes(char.charCodeAt(0))).join("").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const cellName = (column: number, row: number) => {
  let value = column + 1, name = "";
  while (value) { name = String.fromCharCode(65 + (value - 1) % 26) + name; value = Math.floor((value - 1) / 26); }
  return name + row;
};
const textCell = (ref: string, value: unknown, style: number) => `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
const numericCell = (ref: string, value: number | null, style: number) => value === null ? `<c r="${ref}" s="${style}"/>` : `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
const excelDate = (value: string) => (Date.parse(value + "T00:00:00Z") - Date.UTC(1899, 11, 30)) / 86400000;
export type MealReport = { run: MealRun; rows: MealRow[]; maskCpf: boolean; logo: Uint8Array; filters: string; currentRates?: boolean; rates?: MealRateVersion[]; preview?: boolean; events?: MealEvent[] };

function reportTitle(run: MealRun, preview: boolean) {
  return `TechNET - Vale Alimentação${run.early_closed ? " · FECHAMENTO ANTECIPADO" : preview ? " · PRÉVIA" : ""}`;
}

function reportPeriod(run: MealRun) {
  const end = run.early_closed ? run.queried_through : run.period_end;
  return `Benefício: ${monthLabel(run.benefit_month)} | Ocorrências: ${dateLabel(run.period_start)} a ${dateLabel(end)}${run.early_closed ? ` | Fim normal: ${dateLabel(run.period_end)}` : ""}`;
}

function occurrenceDateText(days: Set<string> | undefined, count: number | null) {
  const dates = [...(days ?? [])].sort().map(dateLabel);
  if (!dates.length) return count === null ? "Não consultado" : count > 0 ? "Datas indisponíveis" : "";
  const label = dates.join(", ");
  if (count === null) return `${label}\nConsulta incompleta`;
  return count === dates.length ? label : `${label}\nConferir datas`;
}

export async function buildMealReportXlsx(report: MealReport): Promise<Uint8Array> {
  const { run, rows, maskCpf, logo, filters, currentRates, rates } = report;
  const previewRun = report.preview && isMealPreviewRun(run) ? run : null;
  const columnHeaders = [...headers];
  if (previewRun) { columnHeaders[8] = "Dias estimados a pagar"; columnHeaders[10] = "Valor estimado (R$)"; }
  const month = run.benefit_month.slice(0, 7);
  if (!rows.length || !logo.length) throw new Error("O relatório precisa de funcionários e logotipo.");
  const included = new Set(rows.map(row => row.employee_id));
  const occurrenceDays = new Map<string, Record<MealEvent["event_type"], Set<string>>>();
  for (const event of report.events ?? []) {
    if (!included.has(event.employee_id)) continue;
    const own = occurrenceDays.get(event.employee_id) ?? { FALTA: new Set<string>(), ATESTADO: new Set<string>() };
    for (const day of mealDays(event.start_date, event.end_date, { start: run.period_start, end: run.queried_through })) own[event.event_type].add(day);
    occurrenceDays.set(event.employee_id, own);
  }
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip(), ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`);
  zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file("xl/workbook.xml", `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="Vale Alimentação" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'Vale Alimentação'!$10:$10</definedName></definedNames></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  const fonts = '<fonts count="4"><font><sz val="10"/><name val="Arial"/><color rgb="FF222222"/></font><font><b/><sz val="10"/><name val="Arial"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="16"/><name val="Arial"/><color rgb="FF991B1B"/></font><font><sz val="10"/><name val="Arial"/><color rgb="FF805900"/></font></fonts>';
  const fills = '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF991B1B"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF7E0"/><bgColor indexed="64"/></patternFill></fill></fills>';
  const style = (font = 0, fill = 0, num = 0, align = "left", wrap = true) => `<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" horizontal="${align}" wrapText="${wrap ? 1 : 0}"/></xf>`;
  zip.file("xl/styles.xml", `<styleSheet xmlns="${ns}"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;R$&quot; #,##0.00"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts>${fonts}${fills}<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9">${style()}${style(1, 2, 0, "center")}${style(2)}${style(0, 0, 0, "left", false)}${style()}${style(0, 0, 1, "right")}${style(0, 0, 164, "right")}${style(0, 0, 165, "right")}${style(3, 3)}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  const company = [...new Set(rows.map(row => row.company))].join("; ");
  const body = [
    '<row r="1" ht="12" customHeight="1"/>',
    `<row r="2" ht="24" customHeight="1">${textCell("B2", reportTitle(run, Boolean(previewRun)), 2)}</row>`,
    `<row r="3" ht="22" customHeight="1">${textCell("B3", company, 3)}</row>`,
    `<row r="4" ht="22" customHeight="1">${textCell("B4", reportPeriod(run), 3)}</row>`,
    `<row r="6" ht="22" customHeight="1">${textCell("A6", `Consulta: ${timeLabel(run.completed_at)} por ${run.triggered_by_name}. Dados até ${dateLabel(run.queried_through)}. Versão ${run.id}.`, 3)}</row>`,
    `<row r="7" ht="22" customHeight="1">${textCell("A7", `Filtros: ${filters}. ${rows.length} funcionário(s). Situação: ${run.status === "PARTIAL" ? "Consulta parcial" : "Consulta concluída"}.`, 3)}</row>`,
    `<row r="8" ht="28" customHeight="1">${textCell("A8", financialSummary(rows, previewRun) + " " + (rows.some(row => mealDailyRate(row, currentRates, rates, month).preview) ? rateReference + " " : "") + run.warnings.join(" "), 8)}</row>`,
    `<row r="10" ht="32" customHeight="1">${columnHeaders.map((header, column) => textCell(cellName(column, 10), header, 1)).join("")}</row>`,
  ];
  rows.forEach((row, index) => {
    const position = index + 11;
    const quark = mealQuarkLabels(row);
    const payment = mealPaymentDisplay(row, previewRun);
    const dates = occurrenceDays.get(row.employee_id);
    const absences = occurrenceDateText(dates?.FALTA, row.absence_days);
    const medical = occurrenceDateText(dates?.ATESTADO, row.medical_days);
    const values = [row.employee_name, formatCpf(row.cpf, maskCpf) || "CPF não informado", row.department, row.job_title, row.absence_days, row.medical_days, row.deduction_days, row.planned_work_days, payment.payableDays, mealDailyRate(row, currentRates, rates, month).value, payment.amount, row.company, row.city, row.employment_status, mealGroupLabels[row.rate_group] ?? row.rate_group, excelDate(run.queried_through), rowNotes(row, currentRates, rates, month, previewRun), quark.benefit, quark.absence, absences, medical];
    const dateHeight = (value: string) => 14 * value.split("\n").reduce((lines, part) => lines + Math.ceil(part.length / 35), 0) + 10;
    const height = Math.min(400, Math.max(42, 14 * Math.ceil(quark.absence.length / 40) + 10, 14 * Math.ceil(quark.benefit.length / 26) + 10, dateHeight(absences), dateHeight(medical)));
    body.push(`<row r="${position}" ht="${height}" customHeight="1">${values.map((value, column) => {
      const ref = cellName(column, position);
      if (column >= 4 && column <= 10) return numericCell(ref, value as number | null, column >= 9 ? 6 : 5);
      if (column === 15) return numericCell(ref, value as number, 7);
      return textCell(ref, value, column === 16 ? 8 : 4);
    }).join("")}</row>`);
  });
  const widths = [38, 18, 31, 31, 13, 15, 17, 15, 15, 17, 20, 38, 18, 16, 29, 17, 80, 30, 46, 44, 44];
  const lastCell = cellName(headers.length - 1, rows.length + 10);
  const merged = [[1, 2], [1, 3], [1, 4], [0, 6], [0, 7], [0, 8]].map(([first, row]) =>
    `<mergeCell ref="${cellName(first, row)}:${cellName(headers.length - 1, row)}"/>`).join("");
  zip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${lastCell}"/><sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane xSplit="2" ySplit="10" topLeftCell="C11" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols><sheetData>${body.join("")}</sheetData><autoFilter ref="A10:${lastCell}"/><mergeCells count="6">${merged}</mergeCells><pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/><drawing r:id="rId1"/></worksheet>`);
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>');
  zip.file("xl/drawings/drawing1.xml", '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>95250</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>47625</xdr:rowOff></xdr:from><xdr:ext cx="571500" cy="571500"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="Logotipo TechNET"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="571500" cy="571500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>');
  zip.file("xl/drawings/_rels/drawing1.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo.png"/></Relationships>');
  zip.file("xl/media/logo.png", logo);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

export async function buildMealReportPdf(report: MealReport): Promise<Blob> {
  const { run, rows, maskCpf, logo, filters, currentRates, rates } = report;
  const previewRun = report.preview && isMealPreviewRun(run) ? run : null;
  const title = reportTitle(run, Boolean(previewRun));
  const month = run.benefit_month.slice(0, 7);
  if (!rows.length || !logo.length) throw new Error("O relatório precisa de funcionários e logotipo.");
  const [pdfModule, fontModule] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  const pdfmake = pdfModule.default; pdfmake.addVirtualFileSystem(fontModule.default);
  let binary = ""; for (const byte of logo) binary += String.fromCharCode(byte);
  const logoUrl = "data:image/png;base64," + btoa(binary);
  const grouped = new Map<string, MealRow[]>();
  for (const row of rows) { const list = grouped.get(row.company) ?? []; list.push(row); grouped.set(row.company, list); }
  const content: unknown[] = [{ text: financialSummary(rows, previewRun), color: "#805900", fillColor: "#fff7e0", margin: [0, 0, 0, 10] }, { text: `Filtros: ${filters}. ${rows.length} funcionário(s).`, fontSize: 8, margin: [0, 0, 0, 8] }];
  if (rows.some(row => mealDailyRate(row, currentRates, rates, month).preview)) content.push({ text: "* " + rateReference, fontSize: 8, color: "#805900", margin: [0, 0, 0, 8] });
  if (run.warnings.length) content.push({ text: run.warnings.join(" "), color: "#805900", fontSize: 8, margin: [0, 0, 0, 8] });
  for (const [company, people] of grouped) {
    const tableHeaders = ["Funcionário", "CPF", "Setor / Equipe", "Cargo", "Faltas", "Atestados", "Dias desconto", "Dias previstos", previewRun ? "Dias estimados" : "Dias a pagar", "Diária", previewRun ? "Valor estimado" : "Valor a receber"];
    const body: unknown[][] = [[{ text: company, colSpan: 11, bold: true, color: "#991b1b", fillColor: "#f7eeee" }, ...Array.from({ length: 10 }, () => ({}))], tableHeaders.map(text => ({ text, color: "#ffffff", fillColor: "#991b1b", bold: true, fontSize: 8 }))];
    for (const person of people) {
      const daily = mealDailyRate(person, currentRates, rates, month);
      const payment = mealPaymentDisplay(person, previewRun);
      const quark = mealQuarkLabels(person);
      const detail = [
        { text: person.employee_name, bold: true },
        { text: `${person.employment_status} - ${person.city} - ${mealGroupLabels[person.rate_group] ?? person.rate_group}`, fontSize: 7, color: "#666666" },
        { text: `Benefício no QuarkRH: ${quark.benefit}`, fontSize: 7 },
        { text: `Tipo de afastamento: ${quark.absence}`, fontSize: 7 },
        { text: rowNotes(person, currentRates, rates, month, previewRun), fontSize: 7, color: "#805900" },
      ];
      body.push([
      { stack: detail },
      formatCpf(person.cpf, maskCpf) || "Não informado", person.department || "-", person.job_title || "-",
      person.absence_days === null ? "Não consultado" : String(person.absence_days), person.medical_days === null ? "Não consultado" : String(person.medical_days),
      person.deduction_days === null ? "Pendente" : String(person.deduction_days), String(mealPlannedDaysLabel(person)),
      payment.payableDays === null ? "Pendente" : String(payment.payableDays), daily.value === null ? "A definir" : money(daily.value) + (daily.preview ? "*" : ""),
      { text: payment.amount === null ? "Pendente" : money(payment.amount), color: payment.estimated || payment.amount === null ? "#805900" : "#222222" },
    ]);
    }
    content.push({ table: { headerRows: 2, dontBreakRows: true, widths: ["*", 64, 70, 70, 28, 40, 34, 34, 34, 48, 64], body }, layout: { hLineWidth: (index: number) => index < 3 ? 0.6 : 0.3, vLineWidth: () => 0, hLineColor: () => "#dddddd", paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 5, paddingBottom: () => 5 }, margin: [0, 0, 0, 14] });
  }
  return pdfmake.createPdf({ pageSize: "A4", pageOrientation: "landscape", pageMargins: [28, 105, 28, 34], defaultStyle: { font: "Roboto", fontSize: 8, lineHeight: 1.15 }, info: { title: `${previewRun ? "Prévia · " : ""}Vale Alimentação ${monthLabel(run.benefit_month)}`, author: "RH TechNET", subject: "Apuração de ocorrências, valores diários, cálculos e pendências por funcionário" },
    header: () => ({ margin: [28, 20, 28, 0], columns: [{ image: logoUrl, width: 42 }, { width: "*", stack: [{ text: title, fontSize: 16, bold: true, color: "#991b1b" }, { text: reportPeriod(run), fontSize: 10 }, { text: `Consulta em ${timeLabel(run.completed_at)} por ${run.triggered_by_name}. Dados até ${dateLabel(run.queried_through)}.`, fontSize: 8 }, { text: `${run.status === "PARTIAL" ? "Consulta parcial" : "Consulta concluída"}. Versão: ${run.id}`, fontSize: 7, color: "#666666" }] }], columnGap: 12 }),
    footer: (page: number, total: number) => ({ margin: [28, 10, 28, 0], columns: [{ text: "RH TechNET - Dados de funcionários. Consulte os cálculos e pendências desta versão.", fontSize: 7 }, { text: `Página ${page} de ${total}`, alignment: "right", fontSize: 8 }] }), content,
  }).getBlob();
}

export async function exportMealReport(run: MealRun, rows: MealRow[], maskCpf: boolean, kind: "pdf" | "xlsx", filters: string, currentRates = false, rates?: MealRateVersion[], preview = false) {
  const [response, events] = await Promise.all([fetch("/logo-empresa-ui.png"), kind === "xlsx" ? listMealEvents(run.id) : Promise.resolve(undefined)]);
  if (!response.ok) throw new Error("Não foi possível carregar o logotipo do relatório.");
  const isPreview = preview && isMealPreviewRun(run);
  const logo = new Uint8Array(await response.arrayBuffer()), report = { run, rows, maskCpf, logo, filters, currentRates, rates, preview: isPreview, events };
  const filename = `Vale_Alimentacao_${run.early_closed ? `ANTECIPADO_${run.queried_through}_` : isPreview ? "PREVIA_" : ""}${run.benefit_month.slice(0, 7)}_${run.period_start}_${run.period_end}.${kind}`;
  if (kind === "pdf") downloadFile(await buildMealReportPdf(report), filename, "application/pdf");
  else downloadFile(await buildMealReportXlsx(report), filename, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}
