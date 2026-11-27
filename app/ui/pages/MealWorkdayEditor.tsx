"use client";

import { useEffect, useId, useRef, useState } from "react";
import { maxMealPlannedDays, type MealRow } from "../../../supabase/functions/_shared/meal-domain";

type Props = {
  row: MealRow;
  month: string;
  savedDays: number | undefined;
  onSave: (days: number | null) => Promise<void>;
  onClose: () => void;
};

export function MealWorkdayEditor({ row, month, savedDays, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [input, setInput] = useState(String(savedDays ?? row.planned_work_days ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const max = maxMealPlannedDays(month);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  async function save(days: number | null) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await onSave(days);
      dialog.current?.close();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível salvar os dias previstos.");
    } finally {
      setSaving(false);
    }
  }

  return <dialog ref={dialog} className="meal-workdays-dialog" aria-labelledby={title} onClose={onClose}
    onCancel={event => { if (saving) event.preventDefault(); }}>
    <h3 id={title}>Editar dias previstos</h3>
    <p>{row.employee_name} · {month.split("-").reverse().join("/")}</p>
    <form onSubmit={event => {
      event.preventDefault();
      const days = Number(input);
      if (!input.trim() || !Number.isInteger(days) || days < 0 || days > max) {
        setError(`Informe um número inteiro de 0 a ${max}.`);
        return;
      }
      void save(days);
    }}>
      <label className="field"><span>Dias previstos</span>
        <input type="number" inputMode="numeric" min={0} max={max} step={1} required value={input} disabled={saving}
          onChange={event => setInput(event.target.value)} />
      </label>
      {row.schedule_work_days != null && <p>Dias da escala salva <strong>{row.schedule_work_days}</strong></p>}
      <p>O ajuste vale para esta competência e tem prioridade sobre a escala.</p>
      {error && <p className="meal-error" role="alert">{error}</p>}
      <div className="meal-workdays-actions">
        {savedDays !== undefined && <button type="button" className="button secondary" disabled={saving} onClick={() => void save(null)}>Remover ajuste</button>}
        <button type="button" className="button secondary" disabled={saving} onClick={() => dialog.current?.close()}>Cancelar</button>
        <button type="submit" className="button primary" disabled={saving}>{saving ? "Salvando…" : "Salvar dias"}</button>
      </div>
    </form>
  </dialog>;
}
