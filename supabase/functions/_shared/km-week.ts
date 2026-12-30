import { isMealDate, mealToday } from "./meal-domain.ts";

const DAY = 86_400_000;

export type KmPeriods = { reviewStart: string; reviewEnd: string; routeStart: string; routeEnd: string };

function shift(day: string, offset: number) {
  return new Date(Date.parse(day) + offset * DAY).toISOString().slice(0, 10);
}

export function defaultKmPeriods(reference: string): KmPeriods {
  if (!isMealDate(reference)) throw new Error("Escolha uma data de referência válida.");
  const monday = shift(reference, 8 - (new Date(reference).getUTCDay() || 7));
  return {
    reviewStart: shift(reference, -6), reviewEnd: shift(reference, -1),
    routeStart: monday, routeEnd: shift(monday, 6),
  };
}

function interval(start: string, end: string, label: string) {
  if (typeof start !== "string" || typeof end !== "string" || !isMealDate(start) || !isMealDate(end) || start > end) {
    throw new Error("Confira o início e o fim do período de " + label + ".");
  }
  const length = (Date.parse(end) - Date.parse(start)) / DAY + 1;
  if (length > 7) throw new Error("Escolha até 7 dias para o período de " + label + ".");
  return Array.from({ length }, (_, index) => shift(start, index));
}

export function kmWeek(reference: string, now = new Date(), custom?: KmPeriods) {
  if (typeof reference !== "string" || !isMealDate(reference) || reference < "2000-01-01" || reference > mealToday(now)) {
    throw new Error("Informe uma data de referência válida até hoje.");
  }
  const periods = custom === undefined ? defaultKmPeriods(reference) : custom;
  if (!periods) throw new Error("Confira as datas do KM.");
  const { reviewStart, reviewEnd, routeStart, routeEnd } = periods;
  const previous = interval(reviewStart, reviewEnd, "conferência");
  const next = interval(routeStart, routeEnd, "rotas");
  if (reviewEnd >= reference) throw new Error("A conferência deve terminar antes da data de referência.");
  if (routeStart <= reference) throw new Error("As rotas devem começar depois da data de referência.");
  return { reference, periods, previous, next, months: [...new Set([...previous, ...next].map(day => day.slice(0, 7)))] };
}

export type KmWeek = ReturnType<typeof kmWeek>;

// Telas anteriores enviavam só a referência e conferiam até o dia informado, inclusive.
export function kmQuarkPeriods(reference: string, now: Date, periods?: KmPeriods): KmPeriods {
  const week = kmWeek(reference, now, periods);
  if (periods !== undefined) return week.periods;
  return {
    reviewStart: week.periods.reviewStart, reviewEnd: reference,
    routeStart: shift(reference, 1), routeEnd: shift(reference, 7),
  };
}
export type KmOccurrence = {
  employee_id: string;
  event_type: "FALTA" | "ATESTADO" | "FERIAS";
  start_date: string;
  end_date: string;
};
export type KmQuarkResult = { events: KmOccurrence[]; issues: Record<string, string> };
export type KmFleet = {
  start: string;
  reference: string;
  checked_at: string;
  unlinked: number;
  days: { employee_id: string; day: string; conflict: boolean }[];
};
