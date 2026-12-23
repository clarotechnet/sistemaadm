import { createSupabaseBrowserClient } from "../lib/supabase/client";
import { listEmployees } from "./employee-documents";
import { buildMealRows, mealPeriod, type MealCoverage, type MealEvent, type MealPeriod, type MealQuarkDetails, type MealRow } from "../../supabase/functions/_shared/meal-domain";
import type { MealRateVersion } from "../../supabase/functions/_shared/meal-policy";
import { requireMealRateBackend } from "./meal-rates";

export type MealRun = { id: string; period_start: string; period_end: string; benefit_month: string; queried_through: string; early_closed?: boolean; status: "RUNNING" | "SUCCESS" | "PARTIAL" | "ERROR"; triggered_by_name: string; started_at: string; completed_at: string | null; employee_count: number; coverage: MealCoverage[]; warnings: string[]; error_message: string | null };
const runFields = "id,period_start,period_end,benefit_month,queried_through,status,triggered_by_name,started_at,completed_at,employee_count,coverage,warnings,error_message";
function readable(error: { code?: string; message: string }) {
  return new Error(["42P01", "PGRST205", "PGRST202"].includes(error.code ?? "") ? "A estrutura de Vale Alimentação ainda precisa ser instalada no Supabase RH. Nenhum dado foi alterado." : error.message);
}
export async function listMealRuns(period?: MealPeriod, offset = 0): Promise<MealRun[]> {
  const client = createSupabaseBrowserClient();
  const selectRuns = (fields: string) => {
    let query = client.from("benefit_meal_runs").select(fields);
    if (period) query = query.eq("period_start", period.start).eq("period_end", period.end).eq("benefit_month", period.benefitMonth + "-01");
    return query.order("started_at", { ascending: false }).order("id").range(offset, offset + 49).overrideTypes<MealRun[], { merge: false }>();
  };
  let { data, error } = await selectRuns(runFields + ",early_closed");
  if (error && ["42703", "PGRST204"].includes(error.code) && error.message.includes("early_closed")) {
    ({ data, error } = await selectRuns(runFields));
  }
  if (error) throw readable(error);
  return (data ?? []) as MealRun[];
}
export async function listMealRows(runId: string): Promise<MealRow[]> {
  const rows: MealRow[] = [];
  for (let offset = 0; offset < 50000; offset += 1000) {
    const { data, error } = await createSupabaseBrowserClient().from("benefit_meal_rows").select("*").eq("run_id", runId).order("employee_name").order("snapshot_employee_id").range(offset, offset + 999);
    if (error) throw readable(error);
    rows.push(...(data ?? []).map(row => ({ ...row, employee_id: row.snapshot_employee_id })) as MealRow[]);
    if (!data || data.length < 1000) return rows;
  }
  throw new Error("Resultado excede 50 mil funcionários; contate o suporte.");
}
export async function listMealEvents(runId: string, employeeId?: string): Promise<MealEvent[]> {
  const events: MealEvent[] = [];
  for (let offset = 0; ; offset += 1000) {
    let query = createSupabaseBrowserClient().from("benefit_meal_events").select("snapshot_employee_id,event_type,source_id,start_date,end_date,hours").eq("run_id", runId);
    if (employeeId !== undefined) query = query.eq("snapshot_employee_id", employeeId);
    const { data, error } = await query.order("start_date").order("id").range(offset, offset + 999);
    if (error) throw readable(error);
    events.push(...(data ?? []).map(row => ({ ...row, employee_id: row.snapshot_employee_id, hours: row.hours === null ? null : Number(row.hours) })) as MealEvent[]);
    if (!data || data.length < 1000) return events;
  }
}
export async function consultMealQuarkDetails(runId: string, employeeIds: string[]) {
  const { data, error } = await createSupabaseBrowserClient().functions.invoke<{
    rows: { employee_id: string; details: MealQuarkDetails | null }[];
    paused?: string;
  }>("sync-benefit-meal", { body: { action: "quark_details", runId, employeeIds } });
  if (error) {
    const response = (error as { context?: unknown }).context;
    const payload = response instanceof Response ? await response.clone().json().catch(() => null) as { error?: string } | null : null;
    const message = payload?.error;
    if (message === "Ação inválida.") throw new Error("Atualize a função sync-benefit-meal para habilitar benefícios e afastamentos.");
    throw new Error(message || "Não foi possível consultar os dados do QuarkRH.");
  }
  if (!Array.isArray(data?.rows)) throw new Error("A consulta de benefícios e afastamentos não retornou os dados esperados.");
  return data;
}
export async function currentMealEmployees(period: MealPeriod, rates?: MealRateVersion[]) {
  const employees = await listEmployees();
  return buildMealRows(employees.map(row => ({ id: row.id, full_name: row.name, cpf: row.cpf, department: row.department, job_title: row.jobTitle, status: row.status, external_id: row.externalId, external_unit_id: row.externalUnitId, external_unit_name: row.externalUnitName, mapped_city: row.city })), [], [], period, { rates, benefitMonth: period.benefitMonth });
}
export async function listMealWorkdayOverrides(month: string): Promise<Map<string, number> | null> {
  const adjustments = new Map<string, number>();
  const client = createSupabaseBrowserClient();
  for (let offset = 0; offset < 50000; offset += 1000) {
    const { data, error } = await client.from("benefit_meal_workday_overrides").select("employee_id,days")
      .eq("benefit_month", month + "-01").order("employee_id").range(offset, offset + 999);
    if (error?.code === "42P01" || error?.code === "PGRST205") return null;
    if (error) throw readable(error);
    for (const item of data ?? []) adjustments.set(item.employee_id, item.days);
    if (!data || data.length < 1000) return adjustments;
  }
  throw new Error("A quantidade de ajustes excede o limite de consulta.");
}

export async function saveMealWorkdayOverride(month: string, employeeId: string, days: number | null) {
  const { data, error } = await createSupabaseBrowserClient().functions.invoke("sync-benefit-meal", { body: { action: "save_workdays", month, employeeId, days } });
  if (error) {
    const context = (error as { context?: unknown }).context;
    const payload = context instanceof Response ? await context.clone().json().catch(() => null) as { error?: string } | null : null;
    if (payload?.error === "Ação inválida.") throw new Error("Atualize a função do Vale Alimentação para editar os dias previstos.");
    throw new Error(payload?.error || "Não foi possível salvar os dias previstos.");
  }
  if (!data?.ok) throw new Error("O ajuste de dias previstos não foi confirmado.");
}

export type MealSyncOptions = { retryFrom?: string; closeThrough?: string; reopen?: boolean };

export async function syncMealPeriod(period: MealPeriod, progress?: (message: string) => void, options: MealSyncOptions = {}) {
  mealPeriod(period.start, period.end);
  const client = createSupabaseBrowserClient();
  await requireMealRateBackend();
  progress?.(options.retryFrom ? "Consultando unidades pendentes..." : "Consultando faltas e atestados...");
  const body = { start: period.start, end: period.end, ...(options.retryFrom ? { retryFrom: options.retryFrom } : {}),
    ...(options.closeThrough ? { action: "close_early", closeThrough: options.closeThrough } : options.reopen ? { action: "reopen" } : {}) };
  const { data, error } = await client.functions.invoke("sync-benefit-meal", { body });
  if (error) {
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      const payload = await context.clone().json().catch(() => null) as { error?: string } | null;
      if (payload?.error === "Ação inválida." && (options.closeThrough || options.reopen)) throw new Error("Atualize a função sync-benefit-meal para habilitar o fechamento antecipado.");
      if (payload?.error) throw new Error(payload.error);
    }
    throw error;
  }
  const result = data as { ok?: boolean; runId?: string; rows?: number; error?: string; earlyClosed?: boolean; queriedThrough?: string };
  if (!result?.ok || !result.runId) throw new Error(result?.error ?? "A consulta não retornou uma versão salva.");
  if (options.closeThrough && (result.earlyClosed !== true || result.queriedThrough !== options.closeThrough)) throw new Error("O fechamento antecipado não foi confirmado. Recarregue a apuração.");
  return result as { ok: true; runId: string; rows: number; earlyClosed?: boolean; queriedThrough?: string };
}
