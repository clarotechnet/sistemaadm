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
const eventLabels = {
  MANUAL: "Ajuste manual",
  FROTA: "Importação da Frota",
  USAR_FROTA: "Retorno aos dias da Frota",
  INICIAL_FROTA: "Frota · Última sincronização recuperada",
  INICIAL_MANUAL: "Ajuste manual · Último registro recuperado",
  ULTIMA_CONSULTA: "Frota · Última consulta",
};

function formatDays(days: number) {
  return `${days} ${days === 1 ? "dia" : "dias"}`;
}

function MaintenanceEvent({ change }: { change: AggregationMaintenanceChange }) {
  const kind = change.event_kind;
  const sync = kind === "FROTA" || kind === "INICIAL_FROTA" || kind === "ULTIMA_CONSULTA";
  const action = sync ? "Sincronizado no RH por" : kind === "USAR_FROTA" ? "Restaurado por" : "Ajuste manual por";
  return <li>
    <div>
      <strong>{eventLabels[kind]}</strong>
      <time dateTime={change.recorded_at}>{historyDateFormat.format(new Date(change.recorded_at))}</time>
    </div>
    <span>{change.previous_days != null && <>{change.previous_days} → </>}{formatDays(change.new_days)}</span>
    <span>{action} {change.recorded_by_name || "usuário não identificado"}</span>
    {change.previous_source && <small>Origem anterior · {sourceLabels[change.previous_source]}</small>}
    {change.source_as_of && <small>Dados da Frota até {change.source_as_of.split("-").reverse().join("/")}</small>}
    {change.manual_preserved && <small>O ajuste manual foi mantido no cálculo.</small>}
  </li>;
}

function MaintenanceHistory({ item, history, error }: {
  item: AggregationMonthlyRecord;
  history: AggregationMaintenanceChange[] | null;
  error: string;
}) {
  const source = item.maintenanceIsManual ? "Ajuste manual" : item.fleetMaintenanceDays != null ? "Frota"
    : item.maintenanceVehicleDays > 0 ? "Origem a conferir" : "Sem ajuste";
  return <>
    <dl className="fleet-maintenance-comparison">
      <div><dt>Dias na apuração</dt><dd>{formatDays(item.maintenanceVehicleDays)}</dd></div>
      <div><dt>Origem</dt><dd>{source}</dd></div>
    </dl>
    {history?.length ? <ol className="fleet-maintenance-changes">
      {history.map(change => <MaintenanceEvent key={change.id} change={change} />)}
    </ol> : !error && <p role="status">{history ? "Nenhum lançamento registrado no histórico desta competência." : "Carregando histórico…"}</p>}
  </>;
}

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
    void listAggregationMaintenanceHistory(item)
      .then(changes => { if (active) setHistory(changes); })
      .catch(caught => { if (active) setError(caught instanceof Error ? caught.message : "Não foi possível consultar o histórico."); });
    return () => { active = false; };
  }, [request.kind, item]);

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
    </> : <MaintenanceHistory item={item} history={history} error={error} />}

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
