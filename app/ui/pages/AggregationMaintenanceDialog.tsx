"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { AggregationMonthlyRecord } from "../../../src/types";
import { listAggregationMaintenanceHistory, type AggregationMaintenanceChange } from "../../../src/services/benefit-aggregation";

export type AggregationMaintenanceDialogRequest =
  | { kind: "confirm"; item: AggregationMonthlyRecord; days: number }
  | { kind: "history"; item: AggregationMonthlyRecord };

const sourceLabels = { MANUAL: "Ajuste manual", FROTA: "Frota", SEM_AJUSTE: "Sem ajuste" };
const historyDateFormat = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "medium", timeZone: "America/Sao_Paulo",
});

export function AggregationMaintenanceDialog({ request, onConfirm, onClose }: {
  request: AggregationMaintenanceDialogRequest;
  onConfirm: (item: AggregationMonthlyRecord, days: number) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const { item } = request;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState<AggregationMaintenanceChange[] | null>(null);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    if (request.kind !== "history") return;
    let active = true;
    void listAggregationMaintenanceHistory(item.competence, item.aggregationId)
      .then(changes => { if (active) setHistory(changes); })
      .catch(caught => { if (active) setError(caught instanceof Error ? caught.message : "Não foi possível consultar o histórico."); });
    return () => { active = false; };
  }, [request.kind, item.competence, item.aggregationId]);

  async function confirm() {
    if (request.kind !== "confirm" || saving) return;
    setSaving(true);
    setError("");
    try {
      await onConfirm(item, request.days);
      dialog.current?.close();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível confirmar o ajuste manual.");
    } finally {
      setSaving(false);
    }
  }

  const isHistory = request.kind === "history";

  return <dialog ref={dialog} className={`fleet-maintenance-dialog${isHistory ? " fleet-maintenance-history" : ""}`}
    aria-labelledby={title} onClose={onClose} onCancel={event => { if (saving) event.preventDefault(); }}>
    <h3 id={title}>{isHistory ? "Histórico de manutenção" : "Confirmar ajuste manual"}</h3>
    <p>{item.employeeName} · {item.competence.split("-").reverse().join("/")}</p>

    {request.kind === "confirm" ? <>
      <dl className="fleet-maintenance-comparison">
        <div><dt>Dias atuais</dt><dd>{item.maintenanceVehicleDays}</dd></div>
        <div><dt>Novos dias</dt><dd>{request.days}</dd></div>
      </dl>
      <p>O ajuste fica registrado com seu usuário e o horário da confirmação.</p>
    </> : history?.length ? <ol className="fleet-maintenance-changes">
      {history.map(change => <li key={change.id}>
        <div><strong>{change.recorded_by_name || "Usuário não identificado"}</strong>
          <time dateTime={change.recorded_at}>{historyDateFormat.format(new Date(change.recorded_at))}</time></div>
        <span>{change.previous_days} → {change.new_days} dia(s)</span>
        <small>Origem anterior · {sourceLabels[change.previous_source]}</small>
      </li>)}
    </ol> : !error && <p role="status">{history ? "Nenhum ajuste manual no histórico desta competência." : "Carregando histórico…"}</p>}

    {error && <p className="fleet-maintenance-error" role="alert">{error}</p>}
    <div className="modal-actions">
      <button type="button" className="button secondary" disabled={saving} onClick={() => dialog.current?.close()}>
        {isHistory ? "Fechar" : "Cancelar"}
      </button>
      {!isHistory && <button type="button" className="button primary" disabled={saving} onClick={() => void confirm()}>
        {saving ? "Salvando…" : "Confirmar ajuste"}
      </button>}
    </div>
  </dialog>;
}
