import { createSupabaseBrowserClient } from "../lib/supabase/client";
import { isScheduleMonth, type RhScheduleSnapshot, type RhScheduleSyncStatus } from "../../supabase/functions/_shared/rh-schedules";
import type { ScheduleEmployeeLink, ScheduleRegistry, ScheduleRegistryEmployee } from "../../supabase/functions/_shared/meal-schedule-days";
import type { Employee } from "../types";
import { listEmployees } from "./employee-documents";

export function scheduleRegistryEmployees(employees: readonly Employee[]): ScheduleRegistryEmployee[] {
  return employees.map(employee => ({ id: employee.id, full_name: employee.name, cpf: employee.cpf, external_unit_name: employee.externalUnitName, mapped_city: employee.city }));
}

export async function loadScheduleRegistry(): Promise<ScheduleRegistry> {
  const [employees, links] = await Promise.all([listEmployees(), listScheduleEmployeeLinks(true)]);
  return { employees: scheduleRegistryEmployees(employees), links };
}

export async function listScheduleEmployeeLinks(allowMissing = false): Promise<ScheduleEmployeeLink[]> {
  const client = createSupabaseBrowserClient();
  const result: ScheduleEmployeeLink[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await client.from("rh_schedule_employee_links")
      .select("schedule_login,employee_id").order("schedule_login").range(offset, offset+499);
    if (error?.code === "PGRST205" || error?.code === "42P01") {
      if (allowMissing) return [];
      throw new Error("Os vínculos de Escalas aguardam a atualização do banco do RH.");
    }
    if (error) throw new Error(error.message);
    result.push(...(data??[]));
    if (!data || data.length < 500) return result;
  }
}

export async function saveScheduleEmployeeLink(snapshot: RhScheduleSnapshot, login: string, employeeId: string|null, previous: string|null) {
  const { error } = await createSupabaseBrowserClient().rpc("save_rh_schedule_employee_link", {
    p_month: snapshot.schedule_month, p_revision: snapshot.revision, p_login: login, p_employee: employeeId, p_previous_employee: previous,
  });
  if (error) throw new Error(error.message);
}

export async function loadRhScheduleSnapshot(month: string): Promise<RhScheduleSnapshot | null> {
  if (!isScheduleMonth(month)) throw new Error("Informe uma competência válida.");
  const { data, error } = await createSupabaseBrowserClient().from("rh_schedule_snapshots")
    .select("schedule_month,schedules,revision,synced_at")
    .eq("schedule_month", `${month}-01`).maybeSingle();
  if (error) {
    if (["42P01", "PGRST205"].includes(error.code)) {
      throw new Error("A tabela de escalas ainda precisa ser instalada no Supabase RH.");
    }
    throw new Error("Não foi possível abrir a escala salva no RH.");
  }
  return data as RhScheduleSnapshot | null;
}

export async function syncRhSchedules(month: string): Promise<RhScheduleSyncStatus> {
  if (!isScheduleMonth(month)) throw new Error("Informe uma competência válida.");
  const { data, error } = await createSupabaseBrowserClient().functions.invoke<{ status: RhScheduleSyncStatus }>(
    "sync-rh-schedules", { body: { month } },
  );
  if (error) {
    const response: unknown = error.context;
    if (response instanceof Response) {
      if (response.status === 404) throw new Error("A função de atualização de escalas ainda precisa ser publicada no Supabase RH.");
      const payload = await response.clone().json().catch(() => null) as { error?: unknown } | null;
      if (typeof payload?.error === "string") throw new Error(payload.error);
    }
    throw new Error("Não foi possível atualizar a escala. Tente novamente.");
  }
  const status = data?.status;
  if (status === "updated" || status === "unchanged" || status === "missing") return status;
  throw new Error("A atualização retornou uma resposta inesperada.");
}
