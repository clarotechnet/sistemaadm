"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Flag, X } from "lucide-react";
import { scheduleScopeLabel, type ScheduleReportRow } from "../../../src/modules/schedules/report";

type CalendarProps = {
  rows: readonly ScheduleReportRow[];
  initialIndex: number;
  month: string;
  onClose: () => void;
};

const weekdays = [
  ["Dom", "Domingo"], ["Seg", "Segunda-feira"], ["Ter", "Terça-feira"], ["Qua", "Quarta-feira"],
  ["Qui", "Quinta-feira"], ["Sex", "Sexta-feira"], ["Sáb", "Sábado"],
];
const legend = [
  { kind: "work", label: "Turno" }, { kind: "off", label: "Folga" }, { kind: "vacation", label: "Férias" },
  { kind: "leave", label: "Licença / afastamento" }, { kind: "absence", label: "Falta" },
  { kind: "certificate", label: "Atestado" }, { kind: "empty", label: "Sem escala" },
] as const;
const monthFormat = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });

export function ScheduleCalendarDialog({ rows, initialIndex, month, onClose }: CalendarProps) {
  const [index, setIndex] = useState(initialIndex);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const monthId = useId();
  const row = rows[index];
  const monthLabel = monthFormat.format(new Date(`${month}-01T00:00:00Z`));
  const firstWeekday = new Date(`${row.days[0].date}T00:00:00Z`).getUTCDay();
  const weeks = Array.from({ length: Math.ceil((firstWeekday + row.days.length) / weekdays.length) }, (_, week) =>
    weekdays.map((_, day) => row.days[week * weekdays.length + day - firstWeekday]),
  );
  const personDetails = [row.jobTitle, row.login && `Login ${row.login}`].filter(Boolean).join(" · ");
  const usedKinds = new Set(row.days.map(day => day.kind));
  const totals = [
    { label: "Dias trabalhados", value: row.workedDays },
    { label: "Folgas", value: row.daysOff },
    { label: "Plantões", value: row.onCall },
    { label: "Férias / Licença", value: row.leaveDays },
  ];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const closeFromBackdrop = (event: MouseEvent) => {
      if (event.target === dialog) dialog.close();
    };
    dialog.addEventListener("click", closeFromBackdrop);
    return () => dialog.removeEventListener("click", closeFromBackdrop);
  }, []);

  function navigate(nextIndex: number) {
    setIndex(nextIndex);
    bodyRef.current?.scrollTo({ top: 0 });
  }

  return <dialog ref={dialogRef} className="rh-schedule-calendar" aria-labelledby={titleId} aria-describedby={monthId} onClose={onClose}>
    <div className="rh-schedule-calendar-panel">
      <div className="rh-schedule-calendar-nav">
        <button type="button" className="button secondary" disabled={index === 0} onClick={() => navigate(index - 1)}>
          <ChevronLeft aria-hidden="true" /> Anterior
        </button>
        <span className="rh-schedule-calendar-position">{index + 1} de {rows.length}</span>
        <button type="button" className="button secondary rh-schedule-calendar-next" disabled={index === rows.length - 1} onClick={() => navigate(index + 1)}>
          Próximo <ChevronRight aria-hidden="true" />
        </button>
        <button type="button" className="button secondary rh-schedule-calendar-close" aria-label="Fechar calendário" onClick={() => dialogRef.current?.close()}>
          <X aria-hidden="true" />
        </button>
      </div>

      <div ref={bodyRef} className="rh-schedule-calendar-body">
        <div className="rh-schedule-calendar-heading">
          <div>
            <h2 id={titleId} aria-live="polite">{row.name}</h2>
            {personDetails && <p>{personDetails}</p>}
            <p>{scheduleScopeLabel(row.city)} · {scheduleScopeLabel(row.sector)}</p>
          </div>
          <span id={monthId} className="rh-schedule-calendar-month"><CalendarDays size={16} aria-hidden="true" />{monthLabel}</span>
        </div>

        <dl className="rh-schedule-calendar-totals">
          {totals.map(total => <div key={total.label}><dt>{total.label}</dt><dd>{total.value}</dd></div>)}
        </dl>

        <div className="rh-schedule-calendar-board">
          <table className="rh-schedule-calendar-grid" aria-label={`Escala de ${monthLabel}`}>
            <thead><tr>{weekdays.map(([short, full]) => <th key={short} scope="col" abbr={full}>{short}</th>)}</tr></thead>
            <tbody>{weeks.map((week, weekIndex) => <tr key={weekIndex}>
              {week.map((day, dayIndex) => {
                if (!day) return <td key={dayIndex} className="rh-schedule-calendar-blank" />;
                const details = [day.classification, day.specialDate, day.onCall && "Plantão", day.excludedM2 && "M.2 fora dos dias trabalhados"].filter(Boolean).join(" · ");
                const dateLabel = day.date.split("-").reverse().join("/");
                return <td key={dayIndex} title={details} aria-label={`${dateLabel}${day.code ? ` · ${day.code}` : ""} · ${details}`}>
                  <div className="rh-schedule-calendar-day-header">
                    <time dateTime={day.date}>{Number(day.date.slice(-2))}</time>
                    {day.onCall && <Flag size={13} className="rh-schedule-calendar-flag" aria-hidden="true" />}
                  </div>
                  <span className="rh-schedule-calendar-code" data-kind={day.kind}>{day.code || "—"}</span>
                </td>;
              })}
            </tr>)}</tbody>
          </table>
        </div>

        <ul className="rh-schedule-calendar-legend" aria-label="Legenda da escala">
          {legend.filter(item => usedKinds.has(item.kind)).map(item => <li key={item.kind} data-kind={item.kind}>{item.label}</li>)}
          {row.onCall > 0 && <li><Flag size={13} className="rh-schedule-calendar-flag" aria-hidden="true" />Plantão</li>}
        </ul>
      </div>
    </div>
  </dialog>;
}
