import { createSupabaseBrowserClient } from "../lib/supabase/client";
import { buildPremiacaoRows, premiacaoCpfDigits, type PremiacaoCompany, type PremiacaoEmployee, type PremiacaoRecord } from "../modules/premiacao/report";

export async function loadPremiacaoRows(records: readonly PremiacaoRecord[]) {
  const cpfs = [...new Set(records.map(record => premiacaoCpfDigits(record.cpf)).filter(cpf => /^\d{11}$/.test(cpf)))];
  const supabase = createSupabaseBrowserClient();
  const employees: PremiacaoEmployee[] = [];
  for (let offset = 0; offset < cpfs.length; offset += 100) {
    const { data, error } = await supabase.from("employees").select("cpf,full_name,external_unit_id,external_unit_name")
      .in("cpf", cpfs.slice(offset, offset + 100));
    if (error) throw new Error("Não foi possível consultar os colaboradores no RH.");
    employees.push(...(data ?? []));
  }

  let companies: PremiacaoCompany[] = [];
  let companyError = false;
  if (employees.some(employee => employee.external_unit_id)) {
    const { data, error } = await supabase.functions.invoke<{ companies: PremiacaoCompany[] }>("sync-quark-employees", {
      body: { action: "read_companies" },
    });
    if (error || !Array.isArray(data?.companies)) companyError = true;
    else companies = data.companies;
  }
  return { rows: buildPremiacaoRows(records, employees, companies), companyError };
}
