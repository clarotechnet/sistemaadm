import assert from "node:assert/strict";
import test from "node:test";
import { read, utils, write } from "xlsx";
import { buildPremiacaoRows, filterPremiacaoRows, premiacaoTotalCents } from "../src/modules/premiacao/report";
import { buildPremiacaoWorkbook } from "../src/services/premiacao-export";

const rows = buildPremiacaoRows([
  { id: "one", competence: "2026-11", cpf: "012.345.678-90", amountCents: 22005 },
  { id: "two", competence: "2026-12", cpf: "98765432100", amountCents: 30000 },
  { id: "three", competence: "2027-01", cpf: "01234567890", amountCents: 0 },
  { id: "four", competence: "2026-12", cpf: "11111111111", amountCents: 30000 },
], [
  { cpf: "01234567890", full_name: "João de Teste", external_unit_id: "101", external_unit_name: "Unidade antiga" },
  { cpf: "98765432100", full_name: "João de Teste", external_unit_id: "102", external_unit_name: "Unidade Centro" },
], [
  { id: "101", name: "Unidade Norte", cnpj: "01234567000189" },
  { id: "102", name: "Unidade Centro", cnpj: "12345678000195" },
]);

test("premiações cruzam o CPF completo e o ID da unidade, inclusive com nomes iguais e zeros à esquerda", () => {
  assert.deepEqual(rows.map(row => [row.fullName, row.companyName, row.cnpj]), [
    ["João de Teste", "Unidade Norte", "01234567000189"],
    ["João de Teste", "Unidade Centro", "12345678000195"],
    ["João de Teste", "Unidade Norte", "01234567000189"],
    ["", "", ""],
  ]);
  const filters = { competence: "2026-11", name: "joao", cpf: "012.345", cnpj: "01.234.567/0001-89" };
  assert.deepEqual(filterPremiacaoRows(rows, filters).map(row => row.id), ["one"]);
  const peopleInDecember = filterPremiacaoRows(rows, { ...filters, competence: "2026-12", cpf: "", cnpj: "" });
  assert.deepEqual(peopleInDecember.map(row => row.id), ["two"]);
  assert.equal(premiacaoTotalCents(peopleInDecember), 30000);
});

test("o Excel gravado usa as quatro colunas do modelo, documentos textuais e valores numéricos", async () => {
  const report = { competence: "2026-11", rows: [rows[0], { ...rows[0], id: "zero", amountCents: 0 }], maskCpf: false };
  const book = await buildPremiacaoWorkbook(report);
  assert.equal(book.Props?.Subject, "11/2026");
  const sheet = read(write(book, { type: "buffer", bookType: "xlsx" }), { type: "buffer", cellNF: true }).Sheets["Premiação"];
  assert.deepEqual(utils.sheet_to_json(sheet, { header: 1 }), [
    ["CNPJ", "NOME COMPLETO", "CPF", "PREMIACAO VIRTUAL (R$)"],
    ["01.234.567/0001-89", "João de Teste", "012.345.678-90", 220.05],
    ["01.234.567/0001-89", "João de Teste", "012.345.678-90", 0],
  ]);
  assert.equal(sheet.A2.t, "s");
  assert.equal(sheet.C2.t, "s");
  assert.match(sheet.D2.z, /R\$/);
  const masked = await buildPremiacaoWorkbook({ ...report, maskCpf: true });
  assert.equal(masked.Sheets["Premiação"].C2.v, "***.345.678-**");
});
