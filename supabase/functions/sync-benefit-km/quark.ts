import { fetchMealUnit, pageList, totalPages, type MealRequester } from "../sync-benefit-meal/quark.ts";
import { parseQuarkEmployeeDate } from "../sync-quark-employees/date-utils.ts";
import type { KmQuarkResult, KmPeriods } from "../_shared/km-week.ts";

export type KmLink = { id: string; external_id: string; external_unit_id: string };

async function vacationDates(request: MealRequester, person: KmLink, periods: KmPeriods) {
  const dates = [];
  for (let page = 1; page <= 20; page++) {
    const path = "/v1/ferias/" + encodeURIComponent(person.external_id) + "?page=" + page;
    const payload = await request(path, person.external_unit_id);
    const rows = pageList(payload), pages = totalPages(payload);
    for (const row of rows) {
      if (row.ativo === false) continue;
      const start = parseQuarkEmployeeDate(row.inicio);
      const end = row.fim == null || row.fim === "" ? start : parseQuarkEmployeeDate(row.fim);
      if (!start || !end || start > end) throw new Error("Período de férias inválido.");
      if ((start <= periods.reviewEnd && end >= periods.reviewStart) ||
        (start <= periods.routeEnd && end >= periods.routeStart)) {
        dates.push({ employee_id: person.id, event_type: "FERIAS" as const, start_date: start, end_date: end });
      }
    }
    if (pages != null ? page >= pages : rows.length < 100) return dates;
  }
  throw new Error("Consulta de férias incompleta.");
}

// A consulta de ponto é feita por unidade. As férias são paginadas por colaborador.
export async function kmQuarkBatch(
  people: KmLink[], periods: KmPeriods, mode: "ponto" | "ferias", request: MealRequester,
): Promise<KmQuarkResult> {
  const result: KmQuarkResult = { events: [], issues: {} };
  if (mode === "ferias") {
    for (const person of people) {
      try {
        result.events.push(...await vacationDates(request, person, periods));
      } catch {
        result.issues[person.id] = "Férias pendentes no QuarkRH";
      }
    }
    return result;
  }

  const unit = people[0].external_unit_id;
  const employees = new Map(people.map(person => [person.external_id, person.id]));
  if (employees.size !== people.length || people.some(person => person.external_unit_id !== unit)) {
    throw new Error("Confira os vínculos do KM com as unidades do QuarkRH.");
  }
  const { events, coverage } = await fetchMealUnit({
    base: "", token: "", requester: request, unit, employees,
    bounds: { start: periods.reviewStart, end: periods.reviewEnd },
  });
  for (const person of people) {
    const issue = coverage.employee_issues[person.id];
    const pending = [];
    if (!coverage.absence_ok || issue?.absence) pending.push("faltas");
    if (!coverage.medical_ok || issue?.medical) pending.push("atestados");
    if (pending.length) result.issues[person.id] = "QuarkRH pendente · " + pending.join(" e ");
  }
  // O RH recebe somente tipo e intervalo. Não envia documentos ou dados clínicos.
  result.events = events.map(({ employee_id, event_type, start_date, end_date }) =>
    ({ employee_id, event_type, start_date, end_date }));
  return result;
}
