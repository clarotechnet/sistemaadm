import { formatCpf } from "../../utils/cpf";
import { normalizeText } from "../../utils/text";

export const premiacaoHeaders = ["CNPJ", "NOME COMPLETO", "CPF", "PREMIACAO VIRTUAL (R$)"] as const;

export type PremiacaoRecord = {
  id: string;
  competence: string;
  cpf: string;
  amountCents: number;
};

export type PremiacaoEmployee = {
  cpf: string;
  full_name: string;
  external_unit_id: string | null;
  external_unit_name: string | null;
};

export type PremiacaoCompany = { id: string; name: string; cnpj: string };
export type PremiacaoRow = PremiacaoRecord & { fullName: string; companyName: string; cnpj: string };
export type PremiacaoFilters = { competence: string; name: string; cpf: string; cnpj: string };

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const nameOrder = new Intl.Collator("pt-BR");
export const premiacaoCpfDigits = (cpf: string) => cpf.replace(/[.\s-]/g, "");
const cnpjText = (cnpj: string) => cnpj.toUpperCase().replace(/[.\s/-]/g, "");
export const formatPremiacaoCnpj = (cnpj: string) => cnpj.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, "$1.$2.$3/$4-$5");
export const formatPremiacaoCpf = (cpf: string, maskCpf: boolean) => /^\d{11}$/.test(cpf) ? formatCpf(cpf, maskCpf) : "";
export const formatPremiacaoAmount = (cents: number) => brl.format(cents / 100);
export const premiacaoTotalCents = (rows: readonly PremiacaoRow[]) => rows.reduce((total, row) => total + row.amountCents, 0);
export const premiacaoMonthLabel = (month: string) => month.split("-").reverse().join("/");

export function buildPremiacaoRows(records: readonly PremiacaoRecord[], employees: readonly PremiacaoEmployee[], companies: readonly PremiacaoCompany[]): PremiacaoRow[] {
  const byCpf = new Map(employees.map(employee => [employee.cpf, employee]));
  const byUnit = new Map(companies.map(company => [company.id, company]));
  return records.map(record => {
    const cpf = premiacaoCpfDigits(record.cpf);
    const employee = byCpf.get(cpf);
    const company = employee?.external_unit_id ? byUnit.get(employee.external_unit_id) : undefined;
    return {
      ...record,
      cpf,
      fullName: employee?.full_name ?? "",
      companyName: company?.name || employee?.external_unit_name || "",
      cnpj: company?.cnpj ?? "",
    };
  });
}

export function filterPremiacaoRows(rows: readonly PremiacaoRow[], filters: PremiacaoFilters) {
  const name = normalizeText(filters.name);
  const cpf = premiacaoCpfDigits(filters.cpf);
  const cnpj = cnpjText(filters.cnpj);
  return rows.filter(row => row.competence === filters.competence
    && normalizeText(row.fullName).includes(name) && row.cpf.includes(cpf) && row.cnpj.includes(cnpj))
    .sort((a, b) => nameOrder.compare(a.fullName, b.fullName));
}
