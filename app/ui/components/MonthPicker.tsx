"use client";

import { useId } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import "./month-picker.css";

const labelFormat = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
const isMonth = (value: string) => /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value);

export function currentMonth() {
  return new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(new Date());
}

function shiftMonth(month: string, offset: number) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export function MonthPicker({ label, value, onChange, months, fallback, validate = isMonth, disabled, className = "", hint, navigationLabels, emptyLabel = "Selecione o mês" }: {
  label: string;
  value: string;
  onChange: (month: string) => void;
  months?: readonly string[];
  fallback?: string;
  validate?: (month: string) => boolean;
  disabled?: boolean;
  className?: string;
  hint?: string;
  navigationLabels?: readonly [string, string];
  emptyLabel?: string;
}) {
  const id = useId();
  const anchor = isMonth(value) ? value : fallback ?? currentMonth();
  const options = months ? [...new Set(months.filter(isMonth))].sort().reverse()
    : Array.from({ length: 37 }, (_, index) => shiftMonth(anchor, 12 - index)).filter(month => isMonth(month) && validate(month));
  const selected = options.includes(value) ? value : "";
  const selectedIndex = options.indexOf(selected);
  const previous = months ? options[selectedIndex + 1] : shiftMonth(anchor, -1);
  const next = months ? options[selectedIndex - 1] : shiftMonth(anchor, 1);

  return <div className={`field month-picker ${className}`}>
    <label htmlFor={id}>{label}</label>
    <div className="month-picker-control">
      <button type="button" aria-label={navigationLabels?.[0] ?? "Mês anterior"} disabled={disabled || !previous || !validate(previous)} onClick={() => onChange(previous)}><ChevronLeft size={16} aria-hidden="true" /></button>
      <select id={id} value={selected} disabled={disabled || !options.length} onChange={event => onChange(event.target.value)}>
        <option value="" disabled>{emptyLabel}</option>
        {options.map(month => <option key={month} value={month}>{labelFormat.format(new Date(`${month}-01T00:00:00Z`))}</option>)}
      </select>
      <button type="button" aria-label={navigationLabels?.[1] ?? "Próximo mês"} disabled={disabled || !next || !validate(next)} onClick={() => onChange(next)}><ChevronRight size={16} aria-hidden="true" /></button>
    </div>
    {hint && <small>{hint}</small>}
  </div>;
}
