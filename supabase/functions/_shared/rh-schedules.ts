export type RhSchedulePerson = {
  name: string;
  login: string;
  jobTitle: string;
  fixedRest: string;
  assignments: Record<string, string>;
};

export type RhSchedule = {
  city: string;
  sector: string;
  workCycle?: "5×2" | "6×1";
  dates: string[];
  people: RhSchedulePerson[];
};

export type RhScheduleSnapshot = {
  schedule_month: string;
  schedules: RhSchedule[];
  revision: number;
  synced_at: string;
};

export type RhScheduleSyncStatus = "updated" | "unchanged" | "missing";

export function isScheduleMonth(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value);
}

function isScheduleDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Supervisores devolveu uma escala fora do formato esperado.");
  }
  return value as Record<string, unknown>;
}

const optionalText = (value: unknown) => typeof value === "string" ? value.trim() : "";

function readWorkCycle(sourceSheet: unknown): RhSchedule["workCycle"] {
  // Supervisores combines tab titles with " | ". Use a cycle only when all published tabs declare it.
  const cycles = optionalText(sourceSheet).split("|").map(title => title.trim()
    .match(/(?:^|[-–—]\s*)(5\s*[x×]\s*2|6\s*[x×]\s*1)$/i)?.[1]
    .replace(/\s+/g, "").replace(/x/i, "×"));
  const cycle = cycles[0];
  if ((cycle === "5×2" || cycle === "6×1") && cycles.every(item => item === cycle)) return cycle;
}

function readPerson(value: unknown): RhSchedulePerson {
  const person = record(value);
  const name = optionalText(person.name);
  if (!name) throw new Error("Escala oficial com colaborador sem nome.");
  const assignments = Object.entries(record(person.assignments)).map(([date, code]) => {
    if (!isScheduleDate(date) || typeof code !== "string") {
      throw new Error("Escala oficial com data ou código de turno inválido.");
    }
    return [date, code.trim()] as const;
  });
  assignments.sort(([a], [b]) => a.localeCompare(b));
  return {
    name,
    login: optionalText(person.login),
    jobTitle: optionalText(person.jobTitle),
    fixedRest: optionalText(person.fixedRest),
    assignments: Object.fromEntries(assignments.filter(([, code]) => code)),
  };
}

// Only the published content takes part in the comparison. Import timestamps are not shifts.
export function readOfficialSchedules(value: unknown, month: string): RhSchedule[] {
  if (!isScheduleMonth(month) || !Array.isArray(value)) {
    throw new Error("Supervisores não retornou uma lista completa para a competência solicitada.");
  }
  const scopes = new Set<string>();
  const schedules = value.map(item => {
    const row = record(item);
    const city = optionalText(row.city);
    const sector = optionalText(row.sector);
    const scope = `${city}/${sector}`;
    if (!city || !sector || row.schedule_month !== `${month}-01` || scopes.has(scope)) {
      throw new Error("Supervisores retornou uma competência ou frente inválida ou duplicada.");
    }
    scopes.add(scope);
    const payload = record(row.payload);
    if (!Array.isArray(payload.dates) || !payload.dates.every(isScheduleDate) || !Array.isArray(payload.people)) {
      throw new Error("Supervisores retornou datas ou colaboradores em formato inválido.");
    }
    const dates = [...new Set<string>(payload.dates)].sort();
    const byContent = payload.people.map(readPerson).map(person => ({ person, key: JSON.stringify(person) }));
    byContent.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    const workCycle = readWorkCycle(row.source_sheet);
    return { city, sector, dates, people: byContent.map(item => item.person), ...(workCycle ? { workCycle } : {}) };
  });
  return schedules.sort((a, b) => a.city.localeCompare(b.city) || a.sector.localeCompare(b.sector));
}
