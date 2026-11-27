import { mealEmployeeCity, normalizeMealText, type MealEmployee } from "./meal-domain.ts";
import { canonicalMealCity } from "./meal-policy.ts";
import type { RhSchedule } from "./rh-schedules.ts";
import { classifyScheduleDay, hasScheduleM2Rule, scheduleMonthDates } from "./schedule-calendar.ts";

export type MealScheduleDays = { employee_id: string; days: number };
const nameKey = (name: string) => normalizeMealText(name).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function mealDaysFromSchedules(employees: readonly MealEmployee[], schedules: readonly RhSchedule[], month: string): MealScheduleDays[] {
  const dates = scheduleMonthDates(month);
  const schedulesByName = new Map<string, { city: string; days: number | null }[]>();
  for (const schedule of schedules) {
    const city = canonicalMealCity(schedule.city.replace(/-/g, " "));
    const hasM2Rule = hasScheduleM2Rule(schedule.sector);
    for (const person of schedule.people) {
      const days = dates.map(date => classifyScheduleDay(person.assignments[date] ?? "", hasM2Rule));
      const matches = schedulesByName.get(nameKey(person.name)) ?? [];
      matches.push({ city, days: days.some(day => day.kind === "empty") ? null : days.filter(day => day.worked).length });
      schedulesByName.set(nameKey(person.name), matches);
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

  const result: MealScheduleDays[] = [];
  for (const [name, registry] of employeesByName) {
    const candidates = schedulesByName.get(name) ?? [];
    for (const employee of registry) {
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
