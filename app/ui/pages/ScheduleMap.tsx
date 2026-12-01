"use client";

import { useMemo, useRef, useState } from "react";
import { scheduleScopeLabel, type ScheduleReportRow } from "../../../src/modules/schedules/report";

type ScheduleDay = ScheduleReportRow["days"][number];
type ScheduleMapProps = {
  rows: readonly ScheduleReportRow[];
  month: string;
  onOpenPerson: (index: number, rows: readonly ScheduleReportRow[]) => void;
};

const monthFormat = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
const weekdayFormat = new Intl.DateTimeFormat("pt-BR", { weekday: "short", timeZone: "UTC" });
const shortDate = (date: string) => date.slice(5).split("-").reverse().join("/");
const compactCodes = { off: "F", vacation: "FE", leave: "L", absence: "FT", certificate: "AT", empty: "—" } as const;
const legend = {
  work: "Turno", off: "Folga", vacation: "Férias", leave: "Afastamento", absence: "Falta", certificate: "Atestado", empty: "Sem escala",
} as const;
const totalRows = [
  { key: "work", label: "Em escala" },
  { key: "off", label: "De folga" },
  { key: "vacation", label: "Em férias" },
  { key: "duty", label: "Plantões", title: "Turnos em domingos e feriados" },
] as const;

const priorityLabels = ["em plantão", "em escala", "sem turno"] as const;

function scheduleDayPriority(day: ScheduleDay): 0 | 1 | 2 {
  if (day.onCall) return 0;
  return day.kind === "work" ? 1 : 2;
}

function compactCode(day: ScheduleDay) {
  if (day.kind !== "work") return compactCodes[day.kind];
  if (/^(P|PLANT[AÃ]O)$/i.test(day.code.trim().normalize("NFC"))) return "P";
  return day.code.replace(/^([MT])\.?\s*(\d+)$/i, (_, shift: string, number: string) => `${shift.toUpperCase()}${number}`);
}

export function ScheduleMap({ rows, month, onOpenPerson }: ScheduleMapProps) {
  const [priorityDate, setPriorityDate] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const { columns, groups, orderedRows } = useMemo(() => {
    const columns = (rows[0]?.days ?? []).map(({ date }) => {
      const utc = new Date(`${date}T00:00:00Z`);
      return { date, weekday: weekdayFormat.format(utc).replace(".", ""), sunday: utc.getUTCDay() === 0, totals: { work: 0, off: 0, vacation: 0, duty: 0 } };
    });
    const dateIndex = columns.findIndex(column => column.date === priorityDate);
    const orderedRows = dateIndex < 0 ? rows : [...rows].sort((a, b) => scheduleDayPriority(a.days[dateIndex]) - scheduleDayPriority(b.days[dateIndex]));
    const groups = new Map<string, {
      label: string;
      priority?: ReturnType<typeof scheduleDayPriority>;
      people: { row: ScheduleReportRow; index: number }[];
    }>();
    orderedRows.forEach((row, index) => {
      const priority = dateIndex < 0 ? undefined : scheduleDayPriority(row.days[dateIndex]);
      const key = `${priority ?? ""}/${row.city}/${row.sector}`;
      const group = groups.get(key) ?? { label: `${scheduleScopeLabel(row.city)} · ${scheduleScopeLabel(row.sector)}`, priority, people: [] };
      group.people.push({ row, index });
      groups.set(key, group);

      row.days.forEach((day, dayIndex) => {
        const { totals } = columns[dayIndex];
        if (day.kind === "work" || day.kind === "off" || day.kind === "vacation") totals[day.kind]++;
        if (day.onCall) totals.duty++;
      });
    });
    return { columns, groups, orderedRows };
  }, [rows, priorityDate]);
  const monthLabel = monthFormat.format(new Date(`${month}-01T00:00:00Z`));

  function prioritizeDate(date: string) {
    setPriorityDate(current => current === date ? "" : date);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  return <div className="rh-schedule-map">
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The scroll region needs focus for keyboard scrolling. */}
    <div ref={scrollRef} className="rh-schedule-map-scroll" role="region" aria-label="Mapa da escala" tabIndex={0}>
      <table className="rh-schedule-map-table" aria-label={`Turnos de ${monthLabel}`} style={{
        minWidth: `calc(var(--rh-map-person-width) + ${columns.length} * var(--rh-map-day-width))`,
      }}>
        <colgroup>
          <col className="rh-schedule-map-person-column" />
          {columns.map(({ date }) => <col key={date} />)}
        </colgroup>
        <thead><tr>
          <th scope="col" className="rh-schedule-map-person">Colaborador / função</th>
          {columns.map(({ date, weekday, sunday }) => {
            const selected = date === priorityDate;
            return <th key={date} scope="col" data-sunday={sunday || undefined} aria-sort={selected ? "other" : undefined}>
              <button type="button" className="rh-schedule-map-date" aria-label={`Ordenar por ${shortDate(date)}`} aria-pressed={selected}
                title={selected ? "Voltar à ordem original" : "Priorizar plantões e turnos do dia"} onClick={() => prioritizeDate(date)}>
                <span>{weekday}</span>
                <time dateTime={date}>{date.slice(-2)}</time>
              </button>
            </th>;
          })}
        </tr></thead>
        {[...groups].map(([key, group]) => <tbody key={key}>
          <tr className="rh-schedule-map-group">
            <th scope="rowgroup" className="rh-schedule-map-person" title={group.label}>
              <strong>{group.label}</strong>
              <small>{group.people.length} {group.priority === undefined
                ? (group.people.length === 1 ? "colaborador" : "colaboradores") : priorityLabels[group.priority]}</small>
            </th>
            <td colSpan={columns.length} aria-hidden="true" />
          </tr>
          {group.people.map(({ row, index }) => <tr key={`${row.login}/${row.name}/${index}`} className="rh-schedule-map-row">
            <th scope="row" className="rh-schedule-map-person">
              <button type="button" className="rh-schedule-map-name" title={row.name} aria-haspopup="dialog" onClick={() => onOpenPerson(index, orderedRows)}>{row.name}</button>
              {(row.jobTitle || row.login) && <small title={row.jobTitle || row.login}>{row.jobTitle || row.login}</small>}
            </th>
            {row.days.map(day => {
              const details = [row.name, shortDate(day.date), day.code, day.classification,
                day.specialDate, day.onCall && "Plantão", day.excludedM2 && "M.2 à parte dos dias trabalhados"].filter(Boolean).join(" · ");
              return <td key={day.date} data-priority-date={day.date === priorityDate || undefined}>
                <button type="button" className="rh-schedule-map-code" data-kind={day.kind} data-duty={day.onCall || undefined}
                  title={details} aria-label={details} aria-haspopup="dialog" tabIndex={-1} onClick={() => onOpenPerson(index, orderedRows)}>
                  {compactCode(day)}
                </button>
              </td>;
            })}
          </tr>)}
        </tbody>)}
        <tfoot>
          {totalRows.map(item => <tr key={item.key}>
            <th scope="row" className="rh-schedule-map-person" title={"title" in item ? item.title : undefined}>{item.label}</th>
            {columns.map(({ date, totals }) => <td key={date} data-priority-date={date === priorityDate || undefined}>{totals[item.key]}</td>)}
          </tr>)}
        </tfoot>
      </table>
    </div>
    <ul className="rh-schedule-map-legend" aria-label="Legenda do mapa">
      {Object.entries(legend).map(([kind, label]) => <li key={kind} data-kind={kind}>{label}</li>)}
      <li data-duty="true">Plantão (domingo ou feriado)</li>
    </ul>
    <p className="rh-schedule-map-help">Clique em uma data para priorizar plantões e turnos. Clique no nome ou no turno para abrir o calendário individual.</p>
  </div>;
}
