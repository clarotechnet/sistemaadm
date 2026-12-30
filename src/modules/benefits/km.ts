import type { Employee } from "../../types";
import { normalizeText } from "../../utils/text";
import { matchScheduleEmployees, type ScheduleRegistry } from "../../../supabase/functions/_shared/meal-schedule-days.ts";
import { classifyScheduleDay, hasScheduleM2Rule } from "../../../supabase/functions/_shared/schedule-calendar.ts";
import type { RhScheduleSnapshot } from "../../../supabase/functions/_shared/rh-schedules.ts";
import type { KmFleet, KmOccurrence, KmQuarkResult, KmWeek } from "../../../supabase/functions/_shared/km-week.ts";

export type KmMember = { employee: Employee; plate: string; liters: number | null; active: boolean };

export type KmParticipantFilters = {
  departments: string[];
  cpf: string;
  cities: string[];
  name: string;
  plate: string;
};
export const emptyKmFilters: KmParticipantFilters = { departments: [], cpf: "", cities: [], name: "", plate: "" };

export function filterKmMembers<T extends KmMember>(members: T[], filters: KmParticipantFilters): T[] {
  const name = normalizeText(filters.name);
  const cpf = filters.cpf.replace(/[\s.-]/g, "");
  const plate = filters.plate.toUpperCase().replace(/[\s-]/g, "");
  return members.filter(member => {
    const person = member.employee;
    return (!filters.departments.length || filters.departments.includes(normalizeText(person.department)))
      && (!filters.cities.length || filters.cities.includes(normalizeText(person.city)))
      && (!name || normalizeText(person.name).includes(name))
      && (!cpf || person.cpf?.replace(/\D/g, "").includes(cpf))
      && (!plate || member.plate.includes(plate));
  });
}

export const KM_WEEK_DAYS = 5;

export function parseKmLiters(input: string) {
  if (!/^\d{1,4}([.,]\d{1,3})?$/.test(input.trim())) return null;
  const liters = Number(input.trim().replace(",", "."));
  return liters > 0 ? liters : null;
}

const literFormat = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3, useGrouping: false });
export const formatKmLiters = (liters: number) => literFormat.format(liters);

export function kmRateCents(input: string) {
  if (!/^\d{1,6}([.,]\d{1,2})?$/.test(input.trim())) return 0;
  const [whole, fraction = ""] = input.trim().split(/[.,]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export const kmDate = (day: string) => day.split("-").reverse().join("/");
export const kmRange = (days: readonly string[]) => kmDate(days[0]) + " a " + kmDate(days[days.length - 1]);

export function kmSchedules(registry: ScheduleRegistry, snapshots: RhScheduleSnapshot[]) {
  type Matches = ReturnType<typeof matchScheduleEmployees>;
  const months = new Map<string, Map<string, Matches>>();
  for (const snapshot of snapshots) {
    const matches = matchScheduleEmployees(registry.employees, snapshot.schedules, registry.links);
    const people = new Map<string, Matches>();
    for (const match of matches) {
      if (!match.employee) continue;
      const group = people.get(match.employee.id) ?? [];
      group.push(match);
      people.set(match.employee.id, group);
    }
    months.set(snapshot.schedule_month.slice(0, 7), people);
  }
  return months;
}

type KmDay = { date: string; schedule: string; reasons: string[]; result: string };
export type KmReportRow = KmMember & {
  absences: number; certificates: number; fleet: number; routes: number;
  discounts: number; paid: number | null; paidLiters: number | null; amountCents: number | null;
  review: KmDay[]; planned: KmDay[]; issues: string[];
};

export function calculateKm(
  member: KmMember, week: KmWeek, cents: number, schedules: ReturnType<typeof kmSchedules>,
  medical: KmQuarkResult, fleet: KmFleet,
): KmReportRow {
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 99_999_999) throw new Error("Informe um preço válido por litro.");
  if (fleet.start !== week.periods.reviewStart || fleet.reference !== week.periods.reviewEnd) {
    throw new Error("A consulta da Frota pertence a outro período.");
  }
  const { employee } = member;
  const issues = new Set<string>();
  if (member.liters == null || parseKmLiters(String(member.liters)) === null) issues.add("Informe os litros na base do KM");
  const events = medical.events.filter(event => event.employee_id === employee.id);
  const loans = fleet.days.filter(day => day.employee_id === employee.id);
  const hasEvent = (type: KmOccurrence["event_type"], day: string) =>
    events.some(event => event.event_type === type && event.start_date <= day && event.end_date >= day);
  if (!/^\d{11}$/.test(employee.cpf)) issues.add("Conferir CPF no cadastro do RH");
  if (medical.issues[employee.id]) issues.add(medical.issues[employee.id]);

  let absences = 0, certificates = 0, vehicleDays = 0, discounts = 0, routes = 0;
  function evaluate(date: string, previous: boolean): KmDay {
    const month = date.slice(0, 7);
    const matches = schedules.get(month)?.get(employee.id) ?? [];
    const match = matches.length === 1 ? matches[0] : null;
    const schedule = match?.person.assignments[date]?.trim() ?? "";
    const day = classifyScheduleDay(schedule, hasScheduleM2Rule(match?.schedule.sector ?? ""));
    const reasons: string[] = [];
    const detail = (result: string) => ({ date, schedule, reasons, result });
    if ((employee.admissionDate && date < employee.admissionDate) || (employee.terminationDate && date > employee.terminationDate)) {
      return detail("Fora do vínculo");
    }
    if (day.kind === "vacation" || hasEvent("FERIAS", date)) return detail("Férias");
    if (/^feriado$/i.test(schedule)) return detail("Feriado sem rota");
    if (day.kind === "off" || day.kind === "leave" || day.excludedM2) return detail("Sem rota");

    const missed = day.kind === "absence" || hasEvent("FALTA", date);
    const certificate = day.kind === "certificate" || hasEvent("ATESTADO", date);
    const vehicle = previous ? loans.find(loan => loan.day === date) : undefined;
    if (previous) {
      if (missed) reasons.push("Falta");
      if (certificate) reasons.push("Atestado");
      if (vehicle) reasons.push("Frota");
    }

    // Só é preciso conferir a rota anterior se houver uma ocorrência a descontar.
    if (!schedule && (!previous || reasons.length)) {
      const reason = matches.length > 1 ? "Escalas duplicadas" : !matches.length ? "Sem vínculo com a escala" : "Escala incompleta";
      issues.add(reason + " em " + month.split("-").reverse().join("/"));
      return detail("Conferir escala");
    }
    if (previous) {
      if (vehicle?.conflict) {
        issues.add("Conferir movimentação na Frota em " + kmDate(date));
        return detail("Conferir Frota");
      }
      if (!reasons.length) return detail("Sem desconto");
      if (missed) absences++;
      if (certificate) certificates++;
      if (vehicle) vehicleDays++;
      // Um mesmo dia pode constar em mais de uma fonte e só desconta uma rota.
      discounts++;
      return detail("Descontar 1 rota");
    }
    if (!day.worked) return detail("Sem rota");
    routes++;
    return detail("Rota prevista");
  }
  const review = week.previous.map(date => evaluate(date, true));
  const planned = week.next.map(date => evaluate(date, false));
  const paid = issues.size ? null : Math.max(0, routes - discounts);
  // Na escala 5×2, um feriado reduz as rotas, mas a cota diária continua sendo 1/5 da semana.
  let paidLiters = null, amountCents = null;
  if (paid !== null && member.liters !== null) {
    const weeklyMl = Math.round(member.liters * 1000);
    paidLiters = Math.round(weeklyMl * paid / KM_WEEK_DAYS) / 1000;
    amountCents = Math.round(cents * weeklyMl * paid / (1000 * KM_WEEK_DAYS));
  }
  return { ...member, absences, certificates, fleet: vehicleDays, discounts, routes, paid,
    paidLiters, amountCents, review, planned, issues: [...issues] };
}
