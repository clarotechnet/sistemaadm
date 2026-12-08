import { mealEmployeeCity, normalizeMealText, type MealEmployee } from "./meal-domain.ts";
import { canonicalMealCity } from "./meal-policy.ts";
import type { RhSchedule } from "./rh-schedules.ts";
import { classifyScheduleDay, hasScheduleM2Rule, scheduleMonthDates } from "./schedule-calendar.ts";

export type MealScheduleDays = { employee_id: string; days: number };
export type ScheduleEmployeeLink = { schedule_login: string; employee_id: string };
export const scheduleLoginKey = (login: string|null|undefined) => (login??"").trim().toUpperCase();
const nameKey = (name: string) => normalizeMealText(name).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function mealDaysFromSchedules(employees: readonly MealEmployee[], schedules: readonly RhSchedule[], month: string, links: readonly ScheduleEmployeeLink[] = []): MealScheduleDays[] {
  const dates = scheduleMonthDates(month);
  type Entry = { city: string; days: number | null };
  const schedulesByName = new Map<string, Entry[]>();
  const schedulesByLogin = new Map<string, Entry[]>();
  const linksByLogin = new Map(links.map(link => [link.schedule_login, link.employee_id]));
  const linkedEmployees = new Set(links.map(link => link.employee_id));
  const employeesById = new Set(employees.map(employee => employee.id));
  const result: MealScheduleDays[] = [];
  for (const schedule of schedules) {
    const city = canonicalMealCity(schedule.city.replace(/-/g, " "));
    const hasM2Rule = hasScheduleM2Rule(schedule.sector);
    for (const person of schedule.people) {
      const days = dates.map(date => classifyScheduleDay(person.assignments[date] ?? "", hasM2Rule));
      const entry = { city, days: days.some(day => day.kind === "empty") ? null : days.filter(day => day.worked).length };
      const login = scheduleLoginKey(person.login);
      const key = nameKey(person.name);
      if (login) schedulesByLogin.set(login, [...(schedulesByLogin.get(login) ?? []), entry]);
      if (key&&!linksByLogin.has(login)) schedulesByName.set(key, [...(schedulesByName.get(key) ?? []), entry]);
    }
  }
  for (const [login, employee] of linksByLogin) {
    const entries = schedulesByLogin.get(login) ?? [];
    if (entries.length === 1 && entries[0].days !== null && employeesById.has(employee)) {
      result.push({ employee_id: employee, days: entries[0].days });
    }
  }

  const employeesByName = new Map<string, { id: string; city: string }[]>();
  for (const employee of employees) {
    const key = nameKey(employee.full_name);
    if (!key) continue;
    const matches = employeesByName.get(key) ?? [];
    matches.push({ id: employee.id, city: canonicalMealCity(mealEmployeeCity(employee)) });
    employeesByName.set(key, matches);
  }

  for (const [name, registry] of employeesByName) {
    const candidates = schedulesByName.get(name) ?? [];
    for (const employee of registry) {
      if (linkedEmployees.has(employee.id)) continue;
      const unknownCity = employee.city === "NAO IDENTIFICADA";
      const matchingEmployees = unknownCity ? registry : registry.filter(item => item.city === employee.city);
      const matchingSchedules = unknownCity ? candidates : candidates.filter(item => item.city === employee.city);
      // A complete, unique match can include zero planned workdays.
      if (matchingEmployees.length === 1 && matchingSchedules.length === 1 && matchingSchedules[0].days !== null) {
        result.push({ employee_id: employee.id, days: matchingSchedules[0].days });
      }
    }
  }
  return result;
}
