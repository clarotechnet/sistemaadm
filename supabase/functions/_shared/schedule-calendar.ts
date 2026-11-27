import { isScheduleMonth } from "./rh-schedules.ts";

const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

type ScheduleDayKind = "work" | "off" | "vacation" | "leave" | "absence" | "certificate" | "empty";

function scheduleDayKind(code: string): ScheduleDayKind {
  const value = normalize(code);
  if (!value) return "empty";
  if (value === "f" || value.includes("folga") || value === "bh") return "off";
  if (value.includes("falta")) return "absence";
  if (value === "at" || value.includes("atest")) return "certificate";
  if (value === "fe" || value.includes("ferias")) return "vacation";
  if (value === "l" || /\b(lcc|lic|licenca|afast)/.test(value)) return "leave";
  return "work";
}

export function hasScheduleM2Rule(sector: string) {
  return ["mdu", "construcao", "desconexao"].includes(normalize(sector).replace(/[^a-z0-9]/g, ""));
}

export function classifyScheduleDay(code: string, hasM2Rule: boolean) {
  const kind = scheduleDayKind(code);
  const excludedM2 = kind === "work" && hasM2Rule && normalize(code).replace(/[^a-z0-9]/g, "") === "m2";
  return { kind, excludedM2, worked: kind === "work" && !excludedM2 };
}

export function scheduleMonthDates(month: string) {
  if (!isScheduleMonth(month)) throw new Error("Informe uma competência válida.");
  const [year, number] = month.split("-").map(Number);
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from({ length: days }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}
