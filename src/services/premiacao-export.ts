import {
  formatPremiacaoAmount, formatPremiacaoCnpj, formatPremiacaoCpf, premiacaoHeaders,
  premiacaoMonthLabel, premiacaoTotalCents, type PremiacaoRow,
} from "../modules/premiacao/report";
import { downloadFile } from "../utils/download";

export type PremiacaoFormat = "pdf" | "xlsx";
type Report = { competence: string; rows: readonly PremiacaoRow[]; maskCpf: boolean };

export async function buildPremiacaoWorkbook(report: Report) {
  const XLSX = await import("xlsx");
  const workbook = XLSX.utils.book_new();
  workbook.Props = { Author: "RH TechNET", Company: "TechNET", Title: "Relatório de premiações", Subject: premiacaoMonthLabel(report.competence) };
  const sheet = XLSX.utils.aoa_to_sheet([
    [...premiacaoHeaders],
    ...report.rows.map(row => [formatPremiacaoCnpj(row.cnpj), row.fullName, formatPremiacaoCpf(row.cpf, report.maskCpf), row.amountCents / 100]),
  ]);
  sheet["!cols"] = [23, 53, 19, 28].map(wch => ({ wch }));
  sheet["!autofilter"] = { ref: `A1:D${report.rows.length + 1}` };
  for (let index = 2; index <= report.rows.length + 1; index++) {
    sheet[`A${index}`].z = "@";
    sheet[`C${index}`].z = "@";
    sheet[`D${index}`].z = '"R$" #,##0.00;[Red]-"R$" #,##0.00';
  }
  XLSX.utils.book_append_sheet(workbook, sheet, "Premiação");
  return workbook;
}

export async function buildPremiacaoPdf(report: Report, logo: Uint8Array) {
  const [pdfModule, fontModule] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  const pdfmake = pdfModule.default;
  pdfmake.addVirtualFileSystem(fontModule.default);
  let binary = "";
  for (const byte of logo) binary += String.fromCharCode(byte);
  const logoUrl = "data:image/png;base64," + btoa(binary);

  const groups = new Map<string, PremiacaoRow[]>();
  for (const row of report.rows) {
    const key = `${row.cnpj}|${row.companyName}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const tables = [...groups.values()].sort((a, b) => a[0].companyName.localeCompare(b[0].companyName, "pt-BR")).map(rows => ({
    margin: [0, 16, 0, 0],
    table: {
      headerRows: 2,
      keepWithHeaderRows: 1,
      dontBreakRows: true,
      widths: [109, "*", 83, 120],
      body: [
        [{ colSpan: 4, text: rows[0].companyName || "Empresa sem vínculo", bold: true, fontSize: 11, color: "#8f191c", fillColor: "#fdf1f1" }, {}, {}, {}],
        premiacaoHeaders.map((text, index) => ({ text, bold: true, fontSize: 8, alignment: index === 3 ? "right" : "left", fillColor: "#f2f4f7", color: "#374151" })),
        ...rows.map(row => [
          { text: formatPremiacaoCnpj(row.cnpj) || "—", noWrap: true },
          { text: row.fullName || "Colaborador não localizado" },
          { text: formatPremiacaoCpf(row.cpf, report.maskCpf) || "—", noWrap: true },
          { text: formatPremiacaoAmount(row.amountCents), alignment: "right", bold: true, noWrap: true },
        ]),
      ],
    },
    layout: {
      hLineWidth: () => 0.5, hLineColor: () => "#dfe3e8", vLineWidth: () => 0,
      paddingLeft: () => 9, paddingRight: () => 9, paddingTop: () => 7, paddingBottom: () => 7,
      fillColor: (row: number) => row > 1 && row % 2 === 1 ? "#fafbfc" : null,
    },
  }));

  return pdfmake.createPdf({
    pageSize: "A4",
    pageMargins: [35, 109, 35, 39],
    defaultStyle: { font: "Roboto", fontSize: 9, color: "#17212c", lineHeight: 1.12 },
    info: { title: "Relatório de premiações", author: "RH TechNET", subject: premiacaoMonthLabel(report.competence) },
    header: () => ({
      margin: [35, 23, 35, 0],
      stack: [
        { columns: [
          { width: 51, image: logoUrl, fit: [43, 43], margin: [0, 4, 0, 0] },
          { width: "*", stack: [
            { text: "TechNET", bold: true, fontSize: 10, color: "#a61b24", characterSpacing: 0.6 },
            { text: "Relatório de premiações", bold: true, fontSize: 22, margin: [0, 2, 0, 4] },
            { text: `Competência · ${premiacaoMonthLabel(report.competence)}`, color: "#526173", fontSize: 9 },
          ] },
        ] },
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: 525, y2: 0, lineWidth: 1.5, lineColor: "#ce232b" }], margin: [0, 10, 0, 0] },
      ],
    }),
    footer: (page: number, pages: number) => ({
      margin: [35, 11, 35, 0], columns: [
        { text: "RH TechNET", color: "#64748b", fontSize: 8 },
        { text: `Página ${page} de ${pages}`, alignment: "right", color: "#64748b", fontSize: 8 },
      ],
    }),
    content: [
      { columns: [
        { stack: [{ text: "REGISTROS", color: "#526173", fontSize: 8, bold: true }, { text: report.rows.length.toLocaleString("pt-BR"), fontSize: 14, bold: true, margin: [0, 4, 0, 0] }] },
        { alignment: "right", stack: [{ text: "TOTAL DA PREMIAÇÃO", color: "#526173", fontSize: 8, bold: true }, { text: formatPremiacaoAmount(premiacaoTotalCents(report.rows)), fontSize: 14, bold: true, margin: [0, 4, 0, 0] }] },
      ] },
      ...tables,
    ],
  }).getBlob();
}

export async function exportPremiacaoReport(report: Report, format: PremiacaoFormat) {
  if (!report.rows.length) throw new Error("Nenhuma premiação nos filtros selecionados.");
  const filename = `Relatorio_premiacoes_${report.competence}.${format}`;
  if (format === "xlsx") {
    const workbook = await buildPremiacaoWorkbook(report);
    const XLSX = await import("xlsx");
    downloadFile(XLSX.write(workbook, { type: "array", bookType: "xlsx", compression: true }), filename, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  } else {
    const response = await fetch("/logo-empresa-ui.png");
    if (!response.ok) throw new Error("Não foi possível carregar o logotipo do relatório.");
    const file = await buildPremiacaoPdf(report, new Uint8Array(await response.arrayBuffer()));
    downloadFile(file, filename, "application/pdf");
  }
}
