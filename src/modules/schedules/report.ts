import { isScheduleMonth, type RhSchedule } from "../../../supabase/functions/_shared/rh-schedules";

const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

const kindLabels = {
  work: "Trabalho / turno", off: "Folga", vacation: "Férias", leave: "Licença / afastamento",
  absence: "Falta no dia", certificate: "Atestado (AT)", empty: "Sem escala",
};

function codeKind(code: string): keyof typeof kindLabels {
  const value = normalize(code);
  if (!value) return "empty";
  if (value === "f" || value.includes("folga") || value === "bh") return "off";
  if (value.includes("falta")) return "absence";
  if (value === "at" || value.includes("atest")) return "certificate";
  if (value === "fe" || value.includes("ferias")) return "vacation";
  if (value === "l" || /\b(lcc|lic|licenca|afast)/.test(value)) return "leave";
  return "work";
}

function easter(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const day = h + l - 7 * m + 114;
  return Date.UTC(year, Math.floor(day / 31) - 1, (day % 31) + 1);
}

// Calendar used in the official Supervisores report, including its M.2 convention.
function holidaysForSchedule(year: number, city: string) {
  const dates = new Map<string, string>();
  const add = (month: number, day: number, label: string) => {
    dates.set(new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10), label);
  };
  add(1, 1, "Confraternização Universal");
  add(4, 21, "Tiradentes");
  add(5, 1, "Dia do Trabalho");
  add(9, 7, "Independência do Brasil");
  add(10, 12, "Nossa Senhora Aparecida");
  add(11, 2, "Finados");
  add(11, 15, "Proclamação da República");
  add(11, 20, "Consciência Negra");
  add(12, 25, "Natal");
  const easterDate = easter(year);
  const relative: [number, string][] = [[-48, "Carnaval"], [-47, "Carnaval"], [-2, "Sexta-feira Santa"], [60, "Corpus Christi"]];
  for (const [days, label] of relative) {
    dates.set(new Date(easterDate + days * 86400000).toISOString().slice(0, 10), label);
  }
  if (["natal", "mossoro"].includes(city)) add(10, 3, "Mártires de Cunhaú e Uruaçu");
  if (city === "fortaleza") {
    add(3, 25, "Data Magna do Ceará");
    add(8, 15, "Nossa Senhora da Assunção · Fortaleza");
    if (year === 2026) add(4, 13, "300 anos de Fortaleza");
  }
  if (city === "recife") {
    add(3, 6, "Data Magna de Pernambuco");
    add(6, 24, "São João · Recife");
    add(7, 16, "Nossa Senhora do Carmo · Recife");
    add(12, 8, "Nossa Senhora da Conceição · Recife");
  }
  return dates;
}

export function scheduleMonthDates(month: string) {
  if (!isScheduleMonth(month)) throw new Error("Informe uma competência válida.");
  const [year, number] = month.split("-").map(Number);
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from({ length: days }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}

const scopeLabels: Record<string, string> = {
  mossoro: "Mossoró", "joao-pessoa": "João Pessoa", maceio: "Maceió", "adesao-servico": "Adesão-Serviço",
  mdu: "MDU", vt: "VT", desconexao: "Desconexão", construcao: "Construção", instalacao: "Instalação",
  manutencao: "Manutenção", supervisao: "Supervisão", adesao: "Adesão", servico: "Serviço",
  "controle-operacional": "Controle operacional",
};

export function scheduleScopeLabel(value: string) {
  return scopeLabels[value] ?? value.split("-").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

export function buildScheduleReport(schedules: readonly RhSchedule[], month: string) {
  const dates = scheduleMonthDates(month);
  const year = Number(month.slice(0, 4));
  return schedules.flatMap(schedule => {
    const holidays = holidaysForSchedule(year, normalize(schedule.city));
    const hasM2Rule = ["mdu", "construcao", "desconexao"].includes(normalize(schedule.sector).replace(/[^a-z0-9]/g, ""));
    const calendar = dates.map(date => ({
      date,
      specialDate: holidays.get(date) ?? (new Date(`${date}T00:00:00Z`).getUTCDay() === 0 ? "Domingo" : ""),
    }));
    return schedule.people.map(person => {
      let workedDays = 0, activityDays = 0, m2Days = 0, daysOff = 0, leaveDays = 0;
      let absences = 0, certificates = 0, unassigned = 0, onCall = 0, weekdayRest = 0;
      const days = calendar.map(({ date, specialDate }) => {
        const code = person.assignments[date] ?? "";
        const kind = codeKind(code);
        const excludedM2 = kind === "work" && hasM2Rule && normalize(code).replace(/[^a-z0-9]/g, "") === "m2";
        const worked = kind === "work" && !excludedM2;
        const onCallDay = kind === "work" && Boolean(specialDate);
        if (worked) workedDays++;
        if (excludedM2) m2Days++;
        if (kind === "work") activityDays++;
        if (onCallDay) onCall++;
        if (kind === "off") {
          daysOff++;
          if (!specialDate) weekdayRest++;
        }
        if (kind === "vacation" || kind === "leave") leaveDays++;
        if (kind === "absence") absences++;
        if (kind === "certificate") certificates++;
        if (kind === "empty") unassigned++;
        return { date, code, kind, classification: kindLabels[kind], worked, specialDate, excludedM2, onCall: onCallDay };
      });
      return {
        name: person.name, login: person.login, jobTitle: person.jobTitle, city: schedule.city, sector: schedule.sector,
        fixedRest: person.fixedRest, workCycle: schedule.workCycle,
        workedDays, activityDays, m2Days, daysOff, leaveDays, absences, certificates, unassigned, onCall, weekdayRest, days,
      };
    }).sort((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.login.localeCompare(b.login));
  });
}

export type ScheduleReportRow = ReturnType<typeof buildScheduleReport>[number];
