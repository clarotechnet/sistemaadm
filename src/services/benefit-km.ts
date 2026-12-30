import { createSupabaseBrowserClient } from "../lib/supabase/client";
import type { Employee } from "../types";
import { listEmployees } from "./employee-documents";
import { listScheduleEmployeeLinks, loadRhScheduleSnapshot, scheduleRegistryEmployees } from "./rh-schedules";
import { kmSchedules, type KmMember } from "../modules/benefits/km";
import { isMealDate } from "../../supabase/functions/_shared/meal-domain";
import type { KmFleet, KmQuarkResult, KmWeek } from "../../supabase/functions/_shared/km-week";

type Membership = { employee_id: string; plate: string; liters: number | null; active: boolean };
export type KmRegistry = { employees: Employee[]; members: KmMember[] };

async function listMemberships() {
  const db = createSupabaseBrowserClient();
  const rows: Membership[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from("benefit_km_base").select("employee_id,plate,liters,active")
      .order("employee_id").range(offset, offset + 499);
    if (error) {
      if (error.code === "PGRST205" || error.code === "42P01") throw new Error("Instale a base do KM no Supabase do RH.");
      throw new Error(error.message);
    }
    rows.push(...(data ?? []));
    if (!data || data.length < 500) return rows;
  }
}

export async function loadKmRegistry(): Promise<KmRegistry> {
  const [employees, memberships] = await Promise.all([listEmployees(), listMemberships()]);
  const byId = new Map(employees.map(person => [person.id, person]));
  const members = memberships.map(row => {
    const employee = byId.get(row.employee_id);
    if (!employee) throw new Error("Existe um participante do KM sem cadastro acessível no RH.");
    return { employee, plate: row.plate, liters: row.liters, active: row.active };
  }).sort((a,b) => a.employee.name.localeCompare(b.employee.name, "pt-BR"));
  return { employees, members };
}

export async function saveKmMember(member: KmMember, existing: boolean) {
  const db = createSupabaseBrowserClient();
  const fields = { plate: member.plate, liters: member.liters, active: member.active };
  const mutation = existing
    ? db.from("benefit_km_base").update(fields).eq("employee_id", member.employee.id)
    : db.from("benefit_km_base").insert({ ...fields, employee_id: member.employee.id });
  const { error } = await mutation.select("employee_id").single();
  if (error?.code === "23505") throw new Error("Este funcionário já está na base do KM. Edite o cadastro existente.");
  if (error) throw new Error(error.message);
}

export async function getKmFleet(week: KmWeek): Promise<KmFleet> {
  const { reviewStart, reviewEnd } = week.periods;
  const { data, error } = await createSupabaseBrowserClient().rpc("get_benefit_km_fleet", {
    p_start: reviewStart, p_reference: reviewEnd,
  });
  if (error) throw new Error(error.message);
  const fleet = data as KmFleet;
  if (fleet?.start !== reviewStart || fleet.reference !== reviewEnd || !Array.isArray(fleet.days) || !fleet.checked_at ||
    fleet.days.some(day => !week.previous.includes(day.day) || typeof day.conflict !== "boolean")) {
    throw new Error("A Frota não confirmou o período solicitado.");
  }
  return fleet;
}

async function fetchOccurrences(week: KmWeek, members: KmMember[], progress: (status: string) => void) {
  const client = createSupabaseBrowserClient();
  const facts: KmQuarkResult = { events: [], issues: {} };
  const byUnit = new Map<string, string[]>();
  const linked: string[] = [];
  for (const { employee } of members) {
    if (!employee.externalId || !employee.externalUnitId) {
      facts.issues[employee.id] = "Sem vínculo com o QuarkRH";
      continue;
    }
    const ids = byUnit.get(employee.externalUnitId) ?? [];
    ids.push(employee.id);
    byUnit.set(employee.externalUnitId, ids);
    linked.push(employee.id);
  }
  async function consult(mode: "ponto" | "ferias", ids: string[]) {
    const { data, error } = await client.functions.invoke<KmQuarkResult & { checked: string[] }>("sync-benefit-km", {
      body: { reference: week.reference, periods: week.periods, mode, ids },
    });
    if (error) {
      const payload = error.context instanceof Response ? await error.context.clone().json().catch(() => null) : null;
      throw new Error(payload?.error || "Falha ao consultar o QuarkRH. Gere o relatório novamente.");
    }
    const checked = new Set(data?.checked);
    if (!data || !Array.isArray(data.events) || !data.issues || ids.some(id => !checked.has(id)) ||
      data.events.some(event => !checked.has(event.employee_id) || !isMealDate(event.start_date) ||
        !isMealDate(event.end_date) || event.end_date < event.start_date)) {
      throw new Error("O QuarkRH retornou uma consulta incompleta.");
    }
    facts.events.push(...data.events);
    for (const [id, message] of Object.entries(data.issues)) {
      facts.issues[id] = [facts.issues[id], message].filter(Boolean).join(" · ");
    }
  }
  let unit = 0;
  for (const ids of byUnit.values()) {
    progress("Consultando faltas e atestados · unidade " + (++unit) + " de " + byUnit.size);
    await consult("ponto", ids);
  }
  for (let start = 0; start < linked.length; start += 15) {
    const batch = linked.slice(start, start + 15);
    progress("Consultando férias · " + (start + batch.length) + " de " + linked.length);
    await consult("ferias", batch);
  }
  return facts;
}

export async function loadKmReport(week: KmWeek, progress: (status: string) => void) {
  progress("Conferindo os participantes e as escalas…");
  const [registry, links, snapshots] = await Promise.all([
    loadKmRegistry(), listScheduleEmployeeLinks(), Promise.all(week.months.map(loadRhScheduleSnapshot)),
  ]);
  const members = registry.members.filter(row => row.active && row.employee.status === "ATIVO");
  if (!members.length) throw new Error("Inclua um funcionário ativo na base do KM.");
  const missing = week.months.filter((_, index) => !snapshots[index]);
  if (missing.length) {
    throw new Error("Atualize em Escalas a competência " + missing.map(month => month.split("-").reverse().join("/")).join(" e ") + " e gere novamente.");
  }
  const schedules = kmSchedules({ employees: scheduleRegistryEmployees(registry.employees), links },
    snapshots.filter(snapshot => snapshot !== null));
  progress("Consultando a Frota…");
  const fleet = await getKmFleet(week);
  const occurrences = await fetchOccurrences(week, members, progress);
  return { registry, members, week, schedules, occurrences, fleet, generatedAt: new Date() };
}

export type KmReport = Awaited<ReturnType<typeof loadKmReport>>;
