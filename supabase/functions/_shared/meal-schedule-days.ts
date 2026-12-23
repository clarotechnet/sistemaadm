import { mealEmployeeCity, normalizeMealText, type MealEmployee } from "./meal-domain.ts";
import { canonicalMealCity } from "./meal-policy.ts";
import type { RhSchedule } from "./rh-schedules.ts";
import { classifyScheduleDay, hasScheduleM2Rule, scheduleMonthDates } from "./schedule-calendar.ts";

export type MealScheduleDays = { employee_id: string; days: number };
export type ScheduleEmployeeLink = { schedule_login: string; employee_id: string };
export type ScheduleRegistryEmployee = Pick<MealEmployee, "id" | "full_name" | "cpf" | "external_unit_name" | "mapped_city">;
export type ScheduleRegistry = { employees: readonly ScheduleRegistryEmployee[]; links: readonly ScheduleEmployeeLink[] };
export const scheduleLoginKey = (login: string|null|undefined) => (login??"").trim().toUpperCase();
const nameKey = (name: string) => normalizeMealText(name).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const cityKey = (city: string) => canonicalMealCity(city.replace(/-/g, " ")).toLowerCase().replace(/\s+/g, "-");

type SchedulePersonMatch = { schedule: RhSchedule; person: RhSchedule["people"][number]; employee: ScheduleRegistryEmployee | null };

export function scheduleRegistryCity(employee: ScheduleRegistryEmployee | null | undefined) {
  if (!employee) return null;
  const city = cityKey(mealEmployeeCity(employee));
  return city === "nao-identificada" ? null : city;
}

// Both the schedule view and the meal calculation resolve the same employee registry.
// Supervisores may group an entire commercial team in one city and omit its login.
export function matchScheduleEmployees(employees: readonly ScheduleRegistryEmployee[], schedules: readonly RhSchedule[], links: readonly ScheduleEmployeeLink[] = []): SchedulePersonMatch[] {
  const entries: SchedulePersonMatch[] = schedules.flatMap(schedule => schedule.people.map(person => ({ schedule, person, employee: null })));
  const schedulesByName = new Map<string, SchedulePersonMatch[]>();
  const schedulesByLogin = new Map<string, SchedulePersonMatch[]>();
  const linksByLogin = new Map(links.map(link => [scheduleLoginKey(link.schedule_login), link.employee_id]));
  const linkedEmployees = new Set(links.map(link => link.employee_id));
  const employeesById = new Map(employees.map(employee => [employee.id, employee]));
  for (const entry of entries) {
    const login = scheduleLoginKey(entry.person.login);
    const key = nameKey(entry.person.name);
    if (login) schedulesByLogin.set(login, [...(schedulesByLogin.get(login) ?? []), entry]);
    if (key && !linksByLogin.has(login)) schedulesByName.set(key, [...(schedulesByName.get(key) ?? []), entry]);
  }
  for (const [login, employee] of linksByLogin) {
    const matches = schedulesByLogin.get(login) ?? [];
    if (matches.length === 1) matches[0].employee = employeesById.get(employee) ?? null;
  }

  const employeesByName = new Map<string, ScheduleRegistryEmployee[]>();
  for (const employee of employees) {
    const key = nameKey(employee.full_name);
    if (!key) continue;
    const matches = employeesByName.get(key) ?? [];
    matches.push(employee);
    employeesByName.set(key, matches);
  }

  for (const [name, registry] of employeesByName) {
    const candidates = schedulesByName.get(name) ?? [];
    if (registry.length === 1 && candidates.length === 1 && !linkedEmployees.has(registry[0].id)) {
      candidates[0].employee = registry[0];
      continue;
    }
    for (const employee of registry) {
      if (linkedEmployees.has(employee.id)) continue;
      const city = scheduleRegistryCity(employee);
      if (!city) continue;
      const matchingEmployees = registry.filter(item => scheduleRegistryCity(item) === city);
      const matchingSchedules = candidates.filter(item => cityKey(item.schedule.city) === city);
      if (matchingEmployees.length === 1 && matchingSchedules.length === 1) {
        matchingSchedules[0].employee = employee;
      }
    }
  }
  return entries;
}

export function mealDaysFromSchedules(employees: readonly ScheduleRegistryEmployee[], schedules: readonly RhSchedule[], month: string, links: readonly ScheduleEmployeeLink[] = []): MealScheduleDays[] {
  const dates = scheduleMonthDates(month);
  const matchesByEmployee = new Map<string, SchedulePersonMatch[]>();
  for (const entry of matchScheduleEmployees(employees, schedules, links)) {
    if (!entry.employee) continue;
    const matches = matchesByEmployee.get(entry.employee.id) ?? [];
    matches.push(entry);
    matchesByEmployee.set(entry.employee.id, matches);
  }
  const result: MealScheduleDays[] = [];
  for (const [employeeId, matches] of matchesByEmployee) {
    if (matches.length !== 1) continue;
    const { schedule, person } = matches[0];
    const hasM2Rule = hasScheduleM2Rule(schedule.sector);
    const days = dates.map(date => classifyScheduleDay(person.assignments[date] ?? "", hasM2Rule));
    if (days.some(day => day.kind === "empty")) continue;
    result.push({ employee_id: employeeId, days: days.filter(day => day.worked).length });
  }
  return result;
}
