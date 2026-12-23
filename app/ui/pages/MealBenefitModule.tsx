"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, FileDown, FileSpreadsheet, History, LockKeyhole, RefreshCw, Search, X } from "lucide-react";
import { applyMealApprenticeRule, applyMealManualDays, canEditMealDays, defaultMealPeriod, mealCalculationNote, mealDailyRate, mealGroupLabels, mealPeriod, mealPeriodForBenefitMonth, mealPlannedDaysLabel, mealPlannedDaysSourceLabel, mealQuarkDetailsPending, mealQuarkLabels, mealQuarkValues, mealToday, mealUnitNeedsRetry, MEAL_QUARK_BATCH_SIZE, normalizeMealText, type MealEvent, type MealPeriod, type MealRow } from "../../../supabase/functions/_shared/meal-domain";
import { isMealMonth, type MealRateVersion } from "../../../supabase/functions/_shared/meal-policy";
import { listMealRates } from "../../../src/services/meal-rates";
import { consultMealQuarkDetails, currentMealEmployees, listMealEvents, listMealRows, listMealRuns, listMealWorkdayOverrides, saveMealWorkdayOverride, syncMealPeriod, type MealRun, type MealSyncOptions } from "../../../src/services/benefit-meal";
import { exportMealReport } from "../../../src/services/benefit-meal-export";
import { isMealPreviewRun, mealPaymentDisplay, mealPaymentSummary, mealPreviewWindow } from "../../../src/modules/benefits/meal-preview";
import { formatCpf } from "../../../src/utils/cpf";
import { ConfirmationModal, MetricCard, StatusBadge } from "../components/Common";
import { MultiSelectFilter } from "../components/MultiSelectFilter";
import { MonthPicker } from "../components/MonthPicker";
import { useApp } from "../state/AppContext";
import { MealRatePanel } from "./MealRatePanel";
import { MealWorkdayEditor } from "./MealWorkdayEditor";
import "./meal-benefit.css";

const dateLabel = (value: string) => value.split("-").reverse().join("/");
const monthLabel = (value: string) => value.slice(0, 7).split("-").reverse().join("/");
const timeLabel = (value: string | null) => value ? new Date(value).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "Em andamento";
const runLabel = (run: MealRun) => {
  const status = run.status === "SUCCESS" ? "Consulta concluída" : run.status === "PARTIAL" ? "Consulta parcial" : run.status === "ERROR" ? "Falha na consulta" : "Em andamento";
  return run.early_closed && ["SUCCESS", "PARTIAL"].includes(run.status) ? `Fechamento antecipado até ${dateLabel(run.queried_through)} · ${status}` : status;
};
const countLabel = (value: number | null) => value === null ? "Não consultado" : String(value);
const situationOptions = [{ value: "ATIVO", label: "Ativos" }, { value: "DESLIGADO", label: "Desligados" }];
const currency = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pendingReason = (row: MealRow) => row.calculation_version == null ? "Consulta anterior às regras atuais" : row.overlap_days ? `${row.overlap_days} dia(s) com falta e atestado` : row.issues.length ? "Conferir ocorrências" : row.daily_value === null ? "Regra a definir" : row.planned_work_days === null ? "Dias de trabalho a definir" : "Aguardando fechamento / conferência";
const roleKey = (row: MealRow) => JSON.stringify([String(row.department ?? "").trim(), String(row.job_title ?? "").trim()]);
type LoadedMealRun = { run: MealRun; rows: MealRow[]; revision: number };
const roleLabel = (value: string) => {
  const [department, job] = JSON.parse(value) as [string, string];
  return `${department || "Setor não informado"} · ${job || "Cargo não informado"}`;
};
function quarkFilterOptions(labels: string[], selected: string[]) {
  const unique = new Map([...labels, ...selected].map(label => [normalizeMealText(label), label]));
  return [...unique.values()].sort((a, b) => a.localeCompare(b, "pt-BR")).map(label => ({ value: label, label }));
}

function MealPreviewNotice({ period, preview, run, open, canUpdate, onOpen, onClose, onUpdate, onEarlyClose }: {
  period: MealPeriod;
  preview: NonNullable<ReturnType<typeof mealPreviewWindow>>;
  run: MealRun | null;
  open: boolean;
  canUpdate: boolean;
  onOpen: () => void;
  onClose: () => void;
  onUpdate: () => void;
  onEarlyClose?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [open]);
  const countdown = preview.daysRemaining > 0
    ? `${preview.daysRemaining === 1 ? "Falta 1 dia" : `Faltam ${preview.daysRemaining} dias`} para o fechamento em ${dateLabel(period.end)}.`
    : `Fechamento previsto para ${dateLabel(period.end)}. Atualização pendente.`;
  const updatedAt = run?.completed_at ? timeLabel(run.completed_at) : "Nenhuma consulta salva";
  const consultedThrough = run ? dateLabel(run.queried_through) : "A consultar";
  return <>
    <section className="meal-preview-notice" aria-label="Aviso da prévia">
      <AlertTriangle size={20} aria-hidden="true" />
      <div>
        <strong>Prévia do Vale Alimentação · {countdown}</strong>
        <p>Última atualização: {updatedAt} · Ocorrências consultadas até: {consultedThrough}{run?.status === "PARTIAL" ? " · Consulta parcial" : ""}.</p>
      </div>
      <button type="button" className="button secondary" disabled={!canUpdate} onClick={onOpen}>Ver aviso</button>
    </section>
    {open && <dialog ref={dialog} className="meal-preview-dialog" aria-labelledby="meal-preview-title"
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <div className="section-header">
        <div><h3 id="meal-preview-title">Prévia do Vale Alimentação</h3><p>Benefício de {monthLabel(period.benefitMonth)}</p></div>
        <button type="button" className="icon-plain" aria-label="Fechar aviso da prévia" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="meal-preview-dialog-body">
        <div className="meal-preview-countdown"><AlertTriangle size={20} aria-hidden="true"/><strong>{countdown}</strong></div>
        <dl className="meal-preview-facts">
          <div><dt>Última atualização</dt><dd>{updatedAt}</dd></div>
          <div><dt>Ocorrências consultadas até</dt><dd>{consultedThrough}</dd></div>
          <div><dt>Nova consulta até</dt><dd>{dateLabel(preview.updateThrough)}</dd></div>
        </dl>
        <p>A prévia usa os dias previstos do mês do benefício, descontando as faltas e atestados já consultados. Os valores podem mudar até o fechamento.</p>
        {run?.status === "PARTIAL" && <p className="meal-warning">Há consultas pendentes. A prévia considera somente os funcionários com os dados completos.</p>}
        <div className="form-actions">
          <button type="button" className="button secondary" onClick={onClose}>{run ? "Ver prévia salva" : "Ver período"}</button>
          {onEarlyClose && <button type="button" className="button secondary" disabled={!canUpdate} onClick={() => { onClose(); onEarlyClose(); }}>Fechar antecipadamente</button>}
          <button type="button" className="button primary" disabled={!canUpdate} onClick={() => { onClose(); onUpdate(); }}><RefreshCw size={16} />Atualizar até {dateLabel(preview.updateThrough)}</button>
        </div>
      </div>
    </dialog>}
  </>;
}

function MealEarlyCloseDialog({ period, today, onClose, onConfirm }: { period: MealPeriod; today: string; onClose: () => void; onConfirm: (through: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [through, setThrough] = useState(today);
  const valid = through >= period.start && through < period.end && through <= today;
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="meal-preview-dialog" aria-labelledby="meal-early-close-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="section-header"><div><h3 id="meal-early-close-title">Fechar Vale Alimentação antecipadamente</h3><p>Benefício de {monthLabel(period.benefitMonth)}</p></div><button type="button" className="icon-plain" aria-label="Fechar confirmação" onClick={onClose}><X size={18}/></button></div>
    <form className="meal-preview-dialog-body" onSubmit={event => { event.preventDefault(); if (valid) onConfirm(through); }}>
      <label className="field"><span>Data de corte do fechamento</span><input type="date" value={through} min={period.start} max={today} required onChange={event => setThrough(event.target.value)}/></label>
      <p>O período normal termina em {dateLabel(period.end)}. O QuarkRH será consultado de {dateLabel(period.start)} até {valid ? dateLabel(through) : "a data escolhida"}, e os valores disponíveis serão calculados e salvos no histórico como fechamento antecipado.</p>
      <p className="meal-warning">Ocorrências após a data de corte ficam fora deste fechamento. Funcionários que ainda exigem conferência continuam pendentes.</p>
      <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Cancelar</button><button type="submit" className="button primary" disabled={!valid}><LockKeyhole size={16}/> Confirmar fechamento</button></div>
    </form>
  </dialog>;
}

export function MealBenefitModule({ active = true }: { active?: boolean } = {}) {
  const app = useApp();
  const initial = useMemo(() => defaultMealPeriod(), []);
  const [start, setStart] = useState(initial.start), [end, setEnd] = useState(initial.end);
  const [today, setToday] = useState(() => mealToday());
  const [previewNotice, setPreviewNotice] = useState<{ period: string; open: boolean } | null>(null);
  const [closingAction, setClosingAction] = useState<"early" | "reopen" | null>(null);
  const [tab, setTab] = useState<"period" | "history">("period");
  const [run, setRun] = useState<MealRun | null>(null), [attempt, setAttempt] = useState<MealRun | null>(null);
  const [lastComplete,setLastComplete]=useState<MealRun|null>(null);
  const [rows, setRows] = useState<MealRow[]>([]), [history, setHistory] = useState<MealRun[]>([]);
  const [workdayOverrides, setWorkdayOverrides] = useState<Map<string, number> | null>(null);
  const [editingDays, setEditingDays] = useState<MealRow | null>(null);
  const [rates, setRates] = useState<MealRateVersion[] | undefined>(), [rateError, setRateError] = useState("");
  const [loading, setLoading] = useState(true), [syncing, setSyncing] = useState(false), [phase, setPhase] = useState("");
  const [backendReady, setBackendReady] = useState(false);
  const [error, setError] = useState(""), [historyError, setHistoryError] = useState("");
  const [query, setQuery] = useState("");
  const [company, setCompany] = useState<string[]>([]), [city, setCity] = useState<string[]>([]), [status, setStatus] = useState<string[]>(["ATIVO"]);
  const [roles, setRoles] = useState<string[]>([]);
  const [quarkBenefits, setQuarkBenefits] = useState<string[]>([]);
  const [quarkAbsences, setQuarkAbsences] = useState<string[]>([]);
  const [page, setPage] = useState(1), [exporting, setExporting] = useState(false);
  const [detail, setDetail] = useState<MealRow | null>(null), [events, setEvents] = useState<MealEvent[]>([]), [eventError, setEventError] = useState("");
  const [historyMore, setHistoryMore] = useState(false), [historyBusy, setHistoryBusy] = useState(false);
  const [quarkProgress, setQuarkProgress] = useState<{ processed: number; total: number; stopping?: boolean } | null>(null);
  const [quarkMessage, setQuarkMessage] = useState("");
  const quarkRequest = useRef<{ stopped: boolean } | null>(null);
  const revision = useRef(0), historyRevision = useRef(0), syncLock = useRef(false);
  const period = useMemo(() => { try { return mealPeriod(start, end); } catch { return null; } }, [start, end]);
  const benefitMonth = period && isMealMonth(period.benefitMonth) ? period.benefitMonth : "";
  const periodLocked = syncing || !!quarkProgress;
  const viewingDifferentPeriod = Boolean(run && (run.period_start !== start || run.period_end !== end));
  const earlyClosed = tab === "period" && !viewingDifferentPeriod && Boolean(run?.early_closed);
  const canCloseEarly = tab === "period" && period !== null && period.start <= today && today < period.end && !viewingDifferentPeriod;
  const previewWindow = tab === "period" && period && !viewingDifferentPeriod ? mealPreviewWindow(period, today, run) : null;
  const previewRun = previewWindow && isMealPreviewRun(run) ? run : null;
  const previewKey = `${start}/${end}`;
  const canUpdatePreview = !loading && !periodLocked && backendReady;
  const previewNoticeOpen = previewNotice?.period === previewKey ? previewNotice.open : Boolean(previewRun);
  useEffect(() => {
    const update = () => setToday(mealToday());
    const timer = window.setInterval(update, 60000);
    window.addEventListener("focus", update);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", update); };
  }, []);

  const load = useCallback((preferredId?: string): Promise<LoadedMealRun | null> => {
    const request = ++revision.current;
    if (!period) return Promise.resolve(null);
    const policyRequest = listMealRates(period.benefitMonth).then(data => ({ data: data as MealRateVersion[] | undefined, error: "" })).catch(caught => ({ data: (caught as { needsInstall?: boolean })?.needsInstall ? undefined : [] as MealRateVersion[], error: caught instanceof Error ? caught.message : "Não foi possível carregar os valores." }));
    return Promise.all([listMealRuns(period), policyRequest, listMealWorkdayOverrides(period.benefitMonth)]).then(async ([runs, policy, overrides]) => {
      if (request !== revision.current) return null;
      const saved = runs.find(item => item.id === preferredId && ["SUCCESS", "PARTIAL"].includes(item.status)) ?? runs.find(item => ["SUCCESS", "PARTIAL"].includes(item.status));
      const data = saved ? await listMealRows(saved.id) : await currentMealEmployees(period, policy.data);
      if (request !== revision.current) return null;
      setRun(saved ?? null); setAttempt(runs[0] ?? null); setLastComplete(runs.find(item=>item.status==="SUCCESS")??null);setRows(data); setPage(1); setRates(policy.data); setRateError(policy.error); setWorkdayOverrides(overrides); setBackendReady(true);
      return saved ? { run: saved, rows: data, revision: request } : null;
    }).catch(async caught => {
      if (request === revision.current) {
        setError(caught instanceof Error ? caught.message : "Não foi possível carregar o período.");
        try { const preview = await currentMealEmployees(period); if (request === revision.current) setRows(preview); } catch { /* Keep the database error visible. */ }
      }
      return null;
    }).finally(() => { if (request === revision.current) setLoading(false); });
  }, [period]);
  function prepareLoad(nextStart = start, nextEnd = end) {
    let valid = false; try { mealPeriod(nextStart, nextEnd); valid = true; } catch { /* Validation is displayed beside the period. */ }
    setLoading(valid); setBackendReady(false); setError(""); setRun(null); setAttempt(null); setLastComplete(null); setRows([]); setDetail(null); setQuarkMessage("");
    setWorkdayOverrides(null);
    setClosingAction(null);
  }
  function selectBenefitMonth(value: string) {
    if (!isMealMonth(value)) return;
    const next = mealPeriodForBenefitMonth(value);
    if (next.start === start && next.end === end) return;
    prepareLoad(next.start, next.end);
    setStart(next.start);
    setEnd(next.end);
  }
  async function reload(preferredId?: string) { prepareLoad(); return load(preferredId); }
  useEffect(() => { void load(); return () => { revision.current += 1; }; }, [load]);
  useEffect(() => {
    if (tab !== "history") return;
    const request = ++historyRevision.current;
    void listMealRuns().then(data => { if (request === historyRevision.current) { setHistory(data); setHistoryMore(data.length === 50); } }).catch(caught => { if (request === historyRevision.current) setHistoryError(caught instanceof Error ? caught.message : "Não foi possível carregar o histórico."); }).finally(() => { if (request === historyRevision.current) setHistoryBusy(false); });
    return () => { historyRevision.current += 1; };
  }, [tab]);
  useEffect(() => {
    if (!active || !detail || !run) return;
    let current = true;
    void listMealEvents(run.id, detail.employee_id).then(data => { if (current) setEvents(data); }).catch(caught => { if (current) setEventError(caught instanceof Error ? caught.message : "Não foi possível carregar as ocorrências."); });
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setDetail(null); };
    window.addEventListener("keydown", close);
    return () => { current = false; window.removeEventListener("keydown", close); };
  }, [active, detail, run]);

  
  const companies = useMemo(() => [...new Set(rows.map(row => row.company))].sort(), [rows]);
  const cities = useMemo(() => [...new Set(rows.map(row => row.city))].sort(), [rows]);
  const roleOptions = useMemo(() => [...new Set([...rows.map(roleKey), ...roles])].map(value => ({ value, label: roleLabel(value) })).sort((a, b) => a.label.localeCompare(b.label, "pt-BR")), [rows, roles]);
  const quarkValues = useMemo(() => rows.map(row => {
    let current = tab === "period" ? applyMealApprenticeRule(row, true) : row;
    if (tab === "period" && workdayOverrides !== null) current = applyMealManualDays(current, workdayOverrides.get(row.employee_id));
    return { row: current, ...mealQuarkValues(row) };
  }), [rows, tab, workdayOverrides]);
  const quarkBenefitOptions = useMemo(() => quarkFilterOptions(quarkValues.flatMap(item => item.benefit), quarkBenefits), [quarkValues, quarkBenefits]);
  const quarkAbsenceOptions = useMemo(() => quarkFilterOptions(quarkValues.flatMap(item => item.absence), quarkAbsences), [quarkValues, quarkAbsences]);
  const filtered = useMemo(() => {
    const name = normalizeMealText(query), cpf = query.replace(/\D/g, "");
    const benefits = new Set(quarkBenefits.map(normalizeMealText));
    const absences = new Set(quarkAbsences.map(normalizeMealText));
    return quarkValues.filter(({ row, benefit, absence }) =>
      (!company.length || company.includes(row.company)) &&
      (!city.length || city.includes(row.city)) &&
      (!status.length || status.includes(row.employment_status)) &&
      (!roles.length || roles.includes(roleKey(row))) &&
      (!benefits.size || benefit.some(label => benefits.has(normalizeMealText(label)))) &&
      (!absences.size || absence.some(label => absences.has(normalizeMealText(label)))) &&
      (!name || normalizeMealText(row.employee_name).includes(name) || Boolean(cpf && row.cpf.includes(cpf)))
    ).map(({ row }) => row);
  }, [quarkValues, query, company, city, status, roles, quarkBenefits, quarkAbsences]);
  const pages = Math.max(1, Math.ceil(filtered.length / 50)), visible = filtered.slice((Math.min(page, pages) - 1) * 50, Math.min(page, pages) * 50);
  const absence = filtered.reduce((sum, row) => sum + (row.absence_days ?? 0), 0), medical = filtered.reduce((sum, row) => sum + (row.medical_days ?? 0), 0);
  const unknownAbsence = filtered.filter(row => row.absence_days === null).length, unknownMedical = filtered.filter(row => row.medical_days === null).length;
  const paymentSummary = mealPaymentSummary(filtered, previewRun);
  const detailPending = filtered.filter(mealQuarkDetailsPending).length;
  const allDetailsPending = rows.filter(mealQuarkDetailsPending).length;
  const detailWithoutLink = filtered.filter(row => row.quark_details?.no_link).length;
  const detailChecked = filtered.length - detailPending - detailWithoutLink;
  const showsCurrentRates = tab === "period" && filtered.some(row => mealDailyRate(row, true, rates, period?.benefitMonth).preview);
  const resetPage = () => setPage(1);

  async function saveWorkdays(employeeId: string, days: number | null) {
    if (!period || tab !== "period" || workdayOverrides === null) throw new Error("Selecione uma competência para editar os dias.");
    const scope = revision.current;
    await saveMealWorkdayOverride(period.benefitMonth, employeeId, days);
    if (scope !== revision.current) return;
    setWorkdayOverrides(current => {
      if (current === null) return current;
      const next = new Map(current);
      if (days === null) next.delete(employeeId);
      else next.set(employeeId, days);
      return next;
    });
  }

  async function sync(options: MealSyncOptions = {}) {
    if (!period || !backendReady || syncLock.current || quarkRequest.current) return;
    const initialRevision = revision.current;
    syncLock.current = true; setSyncing(true);
    setPhase(options.retryFrom ? "Consultando unidades pendentes..." : "Consultando faltas e atestados...");
    setPreviewNotice({ period: previewKey, open: false });
    setClosingAction(null);
    let saved: LoadedMealRun | null = null;
    try {
      const result = await syncMealPeriod(period, setPhase, options);
      const operation = options.closeThrough ? "Fechou Vale Alimentação antecipadamente" : options.reopen ? "Retomou o período normal do Vale Alimentação" : "Atualizou Vale Alimentação pelo QuarkRH";
      app.addAudit({ operation, module: "Benefícios", result: `${dateLabel(period.start)} a ${dateLabel(period.end)} · benefício ${monthLabel(period.benefitMonth)} · ${result.rows} funcionário(s). ${result.queriedThrough ? `Dados até ${dateLabel(result.queriedThrough)}. ` : ""}Valores diários e pendências de cálculo salvos na versão.`, status: "SUCESSO", processedCount: result.rows });
      if (initialRevision !== revision.current) return;
      setTab("period");
      const loaded = await reload(result.runId);
      if (loaded?.run.id === result.runId && loaded.revision === revision.current) saved = loaded;
      app.toast("success", saved?.run.early_closed ? "Fechamento antecipado salvo" : "Apuração salva no histórico", saved?.rows.some(mealQuarkDetailsPending)
        ? "Iniciando a consulta de benefícios e afastamentos pendentes."
        : "Confira a cobertura e as pendências antes de usar os dados.");
    } catch (caught) { app.toast("error", "Não foi possível atualizar o Vale Alimentação", caught instanceof Error ? caught.message : undefined); }
    finally { syncLock.current = false; setSyncing(false); setPhase(""); }
    if (saved) await consultRunDetails(saved.run, saved.rows, saved.revision);
  }
  async function consultDetails(selection: readonly MealRow[]) {
    if (!run || tab !== "period" || loading || syncLock.current) return;
    await consultRunDetails(run, selection, revision.current);
  }
  async function consultRunDetails(targetRun: MealRun, selection: readonly MealRow[], scope: number) {
    if (quarkRequest.current || scope !== revision.current) return;
    const targets = selection.filter(mealQuarkDetailsPending);
    if (!targets.length) return;
    const request = { stopped: false };
    quarkRequest.current = request;
    setQuarkProgress({ processed: 0, total: targets.length });
    setQuarkMessage("");
    const remaining = new Set(targets.map(row => row.employee_id));
    let processed = 0;
    try {
      for (let offset = 0; offset < targets.length; offset += MEAL_QUARK_BATCH_SIZE) {
        if (request.stopped || scope !== revision.current) break;
        const batch = targets.slice(offset, offset + MEAL_QUARK_BATCH_SIZE);
        const response = await consultMealQuarkDetails(targetRun.id, batch.map(row => row.employee_id));
        if (scope !== revision.current) return;
        const results = new Map(response.rows.map(item => [item.employee_id, item.details]));
        setRows(current => current.map(row => results.has(row.employee_id)
          ? { ...row, quark_details: results.get(row.employee_id) }
          : row));
        for (const item of response.rows) {
          if (!mealQuarkDetailsPending({ quark_details: item.details })) remaining.delete(item.employee_id);
        }
        processed += response.rows.length;
        setQuarkProgress({ processed, total: targets.length, stopping: request.stopped });
        if (response.paused && remaining.size) { setQuarkMessage(response.paused); return; }
      }
      if (scope !== revision.current) return;
      if (!remaining.size) app.toast("success", "Consulta de detalhes concluída", `${processed} funcionário(s) verificado(s).`);
      else if (request.stopped) setQuarkMessage("Consulta pausada. Use o botão para continuar com os dados que faltam.");
      else setQuarkMessage(`${remaining.size} funcionário(s) ainda têm detalhes pendentes. Retome a consulta para verificá-los.`);
    } catch (error) {
      if (scope === revision.current) {
        const message = error instanceof Error ? error.message : "Não foi possível consultar benefícios e afastamentos.";
        setQuarkMessage(message);
        app.toast("error", "Consulta de detalhes indisponível", message);
      }
    } finally {
      quarkRequest.current = null;
      setQuarkProgress(null);
    }
  }
  function pauseDetails() {
    if (!quarkRequest.current) return;
    quarkRequest.current.stopped = true;
    setQuarkProgress(current => current ? { ...current, stopping: true } : null);
  }
  async function exportReport(kind: "pdf" | "xlsx") {
    if (!run) return;
    setExporting(true);
    try {
      const filters = [
        company.length ? `Empresas: ${company.join(", ")}` : "Todas as empresas",
        city.length ? `Cidades: ${city.join(", ")}` : "Todas as cidades",
        status.length ? `Situações: ${situationOptions.filter(option => status.includes(option.value)).map(option => option.label).join(", ")}` : "Todas as situações",
        roles.length ? `Setor / Cargo: ${roles.map(roleLabel).join(", ")}` : "Todos os setores / cargos",
        quarkBenefits.length ? `Benefício no QuarkRH · ${quarkBenefits.join(", ")}` : "",
        quarkAbsences.length ? `Tipo de afastamento · ${quarkAbsences.join(", ")}` : "",
        query ? `Busca: ${query}` : "",
      ].filter(Boolean).join("; ");
      await exportMealReport(run, filtered, app.settings.maskCpf, kind, filters, tab === "period", rates, Boolean(previewRun));
      app.addAudit({ operation: `Exportou ${previewRun ? "prévia do " : ""}Vale Alimentação em ${kind.toUpperCase()}`, module: "Benefícios", result: `${filtered.length} funcionário(s), versão ${timeLabel(run.completed_at)}. ${paymentSummary.calculated} calculado(s) · ${paymentSummary.estimated} estimado(s) · ${paymentSummary.pending} pendente(s).`, status: "SUCESSO", processedCount: filtered.length });
    } catch (caught) { app.toast("error", "Não foi possível exportar", caught instanceof Error ? caught.message : undefined); }
    finally { setExporting(false); }
  }
  async function openHistory(item: MealRun) {
    if (syncLock.current || quarkRequest.current || !["SUCCESS", "PARTIAL"].includes(item.status)) return;
    const request = ++revision.current; setLoading(true); setError("");
    try {
      const data = await listMealRows(item.id);
      if (request !== revision.current) return;
      // Date changes reload the newest version, so keep an explicit historical view.
      setRun(item); setAttempt(item); setRows(data); setCompany([]); setCity([]); setStatus(["ATIVO"]); setQuery(""); setPage(1); setDetail(null);
    } catch (caught) { if (request === revision.current) setError(caught instanceof Error ? caught.message : "Não foi possível abrir a versão."); }
    finally { if (request === revision.current) setLoading(false); }
  }
  const pendingUnits=run?.status==="PARTIAL"?run.coverage.filter(unit=>unit.roster_key&&mealUnitNeedsRetry(unit)).length:0;
  const hasFilters=Boolean(query||company.length||city.length||roles.length||quarkBenefits.length||quarkAbsences.length||status.length!==1||status[0]!=="ATIVO");
  const detailDaily = detail ? mealDailyRate(detail, tab === "period", rates, period?.benefitMonth) : null;
  const detailPayment = detail ? mealPaymentDisplay(detail, previewRun) : null;
  const detailQuarkRow = detail ? rows.find(row => row.employee_id === detail.employee_id) ?? detail : null;
  const detailQuark = detailQuarkRow ? mealQuarkLabels(detailQuarkRow) : null;
  return <div className="stack-gap meal-benefit">
    <div className="tabs benefit-inner-tabs" role="tablist" aria-label="Vale Alimentação">
      <button role="tab" disabled={syncing || !!quarkProgress} aria-selected={tab === "period"} className={tab === "period" ? "active" : ""} onClick={() => { setTab("period"); void reload(); }}>Apuração por período</button>
      <button role="tab" disabled={syncing || !!quarkProgress} aria-selected={tab === "history"} className={tab === "history" ? "active" : ""} onClick={() => { setHistoryBusy(true); setHistoryError(""); setTab("history"); }}><History size={14} /> Histórico de consultas</button>
    </div>
    <section className="surface meal-period-panel">
      <div><h3>Vale Alimentação</h3><p>Escolha o mês do benefício para preencher as datas de ocorrências.</p></div>
      <div className="meal-period-fields">
        <MonthPicker className="meal-benefit-month" label="Mês do benefício" value={benefitMonth} fallback={initial.benefitMonth}
          validate={isMealMonth} disabled={periodLocked} onChange={selectBenefitMonth}
          navigationLabels={["Mês anterior do benefício", "Próximo mês do benefício"]} />
        <label className="field"><span>Início das ocorrências</span><input type="date" value={start} disabled={periodLocked} onChange={event => { prepareLoad(event.target.value, end); setStart(event.target.value); }} /></label>
        <label className="field"><span>Fim das ocorrências</span><input type="date" value={end} disabled={periodLocked} onChange={event => { prepareLoad(start, event.target.value); setEnd(event.target.value); }} /></label>
        <button type="button" className="button primary" disabled={periodLocked || loading || !period || !backendReady} onClick={() => void sync()}><RefreshCw size={16} className={periodLocked ? "spin" : ""} />{syncing ? phase : quarkProgress ? "Consultando detalhes..." : earlyClosed ? "Atualizar fechamento" : "Atualizar pelo QuarkRH"}</button>
        {canCloseEarly && <button type="button" className="button secondary" disabled={!canUpdatePreview} onClick={() => setClosingAction("early")}><LockKeyhole size={16}/>{earlyClosed ? "Alterar data de corte" : "Fechar antecipadamente"}</button>}
      </div>
      <p className="meal-help">Ao ajustar as datas, o benefício segue o mês seguinte ao fim do período. A atualização apura as ocorrências e consulta os detalhes pendentes de todos os funcionários.</p>
      {quarkProgress && <div className="meal-update-progress">
        <div role="status" className="meal-update-progress-body">
          <strong>{quarkProgress.stopping ? "Pausando após o lote atual..." : "Consultando benefício e afastamento"}</strong>
          <span>{quarkProgress.processed} de {quarkProgress.total} funcionário(s) processados.</span>
          <progress aria-label="Progresso da consulta de detalhes" max={quarkProgress.total} value={quarkProgress.processed} />
        </div>
        <button type="button" className="button secondary" disabled={quarkProgress.stopping} onClick={pauseDetails}>Pausar consulta de detalhes</button>
      </div>}
      {tab === "period" && run && !quarkProgress && quarkMessage && <div className="meal-update-progress">
        <div role="status" className="meal-update-progress-body"><strong>{quarkMessage}</strong>{allDetailsPending > 0 && <span>{allDetailsPending} funcionário(s) com detalhes pendentes na apuração.</span>}</div>
        {allDetailsPending > 0 && <button type="button" className="button secondary" disabled={periodLocked || loading} onClick={() => void consultDetails(rows)}><RefreshCw size={16} /> Retomar todos os detalhes pendentes</button>}
      </div>}
    </section>
    {period && previewWindow && !loading && <MealPreviewNotice period={period} preview={previewWindow} run={run}
      open={active && canUpdatePreview && previewNoticeOpen && closingAction === null} canUpdate={canUpdatePreview}
      onOpen={() => setPreviewNotice({ period: previewKey, open: true })} onClose={() => setPreviewNotice({ period: previewKey, open: false })} onUpdate={() => void sync()}
      onEarlyClose={canCloseEarly ? () => setClosingAction("early") : undefined} />}
    {earlyClosed && run && <section className="meal-preview-notice" aria-label="Fechamento antecipado">
      <LockKeyhole size={20} aria-hidden="true"/><div><strong>Fechamento antecipado · ocorrências até {dateLabel(run.queried_through)}</strong><p>Período normal até {dateLabel(run.period_end)}. Salvo em {timeLabel(run.completed_at)} por {run.triggered_by_name}. A atualização do fechamento mantém a data de corte.</p></div>
      <button type="button" className="button secondary" disabled={!canUpdatePreview} onClick={() => setClosingAction("reopen")}>Retomar período normal</button>
    </section>}
    {active && period && canCloseEarly && closingAction === "early" && <MealEarlyCloseDialog period={period} today={today} onClose={() => setClosingAction(null)} onConfirm={through => void sync({ closeThrough: through })}/>}
    <ConfirmationModal open={active && closingAction === "reopen" && earlyClosed} title="Retomar período normal" description="Uma nova apuração será consultada até a data atual ou o fim do período normal. O fechamento antecipado ficará salvo no histórico." confirmLabel="Retomar e atualizar" onConfirm={() => void sync({ reopen: true })} onClose={() => setClosingAction(null)}/>
    {tab === "period" && period && <MealRatePanel month={period.benefitMonth} rates={rates} loading={loading || syncing || !!quarkProgress} error={rateError} onSaved={async () => { await reload(); }} />}
    <div className="meal-pending"><AlertTriangle size={20} /><div><strong>Dias previstos da competência do benefício</strong><p>Atualizar pelo QuarkRH inclui os dias das escalas salvas no RH. Use Editar dias para informar ou ajustar a quantidade por funcionário. Estoque/RH de Recife usa a base fixa. {previewWindow ? "A prévia considera os descontos já apurados até a última consulta." : earlyClosed ? "Os valores consideram os descontos até a data de corte." : "O valor aguarda a apuração completa das ocorrências."}</p></div></div>
    {tab === "history" && <section className="surface meal-history"><div className="section-header"><div><h3>Histórico de consultas</h3><p>Cada atualização preserva os dados anteriores, inclusive nome, setor e cargo na data da consulta.</p></div></div>{historyError && <p className="meal-error" role="alert">{historyError}</p>}<div className="table-scroll"><table className="data-table"><thead><tr><th>Ocorrências</th><th>Benefício</th><th>Atualizado em</th><th>Responsável</th><th>Funcionários</th><th>Situação</th><th>Ação</th></tr></thead><tbody>{history.map(item => <tr key={item.id}><td>{dateLabel(item.period_start)} a {dateLabel(item.period_end)}</td><td>{monthLabel(item.benefit_month)}</td><td>{timeLabel(item.completed_at)}</td><td>{item.triggered_by_name}</td><td>{item.employee_count}</td><td>{runLabel(item)}{item.error_message && <small>{item.error_message}</small>}</td><td><button className="button secondary" disabled={loading || periodLocked || !["SUCCESS", "PARTIAL"].includes(item.status)} onClick={() => void openHistory(item)}>Consultar versão</button></td></tr>)}</tbody></table></div>{!history.length && <div className="table-empty">{historyBusy ? "Carregando histórico..." : "Nenhuma consulta salva ainda."}</div>}{historyMore && <button className="button secondary" disabled={historyBusy} onClick={() => { setHistoryBusy(true); void listMealRuns(undefined, history.length).then(data => { setHistory(current => [...current, ...data]); setHistoryMore(data.length === 50); }).catch(caught => setHistoryError(caught instanceof Error ? caught.message : "Falha ao carregar.")).finally(() => setHistoryBusy(false)); }}>Carregar mais versões</button>}</section>}
    {(error || !period) && <div className="meal-error" role="alert"><p>{error || "Informe um período válido, com início anterior ou igual ao fim (até 366 dias)."}</p><button className="button secondary" disabled={loading || periodLocked} onClick={() => void reload()}>Tentar carregar novamente</button></div>}
    <section className="surface meal-sync-info" role="status">
      {run ? <><strong>{tab === "history" ? "Versão consultada" : "Última consulta salva"}: {timeLabel(run.completed_at)} por {run.triggered_by_name}</strong><p>{dateLabel(run.period_start)} a {dateLabel(run.period_end)} · benefício {monthLabel(run.benefit_month)} · {runLabel(run)} · dados consultados até {dateLabel(run.queried_through)}.</p>{run.warnings.map((warning, index) => <p className="meal-warning" key={index}>{warning}</p>)}{viewingDifferentPeriod && <p className="meal-warning">Esta versão histórica tem período diferente dos campos acima. Alterar os campos ou usar a aba Apuração carrega a consulta mais recente.</p>}</> : <><strong>{loading ? "Carregando período..." : "Prévia do cadastro, ainda sem consulta salva para este período"}</strong><p>Faltas e atestados só recebem números após a consulta. Valores ausentes não são considerados zero.</p></>}
      {attempt?.status === "ERROR" && attempt.id !== run?.id && <p className="meal-warning">A tentativa mais recente falhou. A última versão disponível foi preservada.</p>}
      {tab==="period"&&lastComplete&&lastComplete.id!==run?.id&&<p>Última consulta completa em {timeLabel(lastComplete.completed_at)}.</p>}
      {tab==="period"&&run&&pendingUnits>0&&<div className="meal-retry">
        <button className="button secondary" disabled={periodLocked||loading||!backendReady} onClick={()=>void sync({ retryFrom: run.id })}><RefreshCw size={16}/> Tentar unidades pendentes ({pendingUnits})</button>
        <span>Retoma a consulta até {dateLabel(run.queried_through)}.</span>
      </div>}
      {run?.coverage.some(unit=>unit.roster_key)&&<details className="aggregation-source-details">
        <summary>Consultas por unidade</summary>
        <ul>{run.coverage.map(unit=><li key={unit.unit_id}><strong>Unidade {unit.unit_id}</strong>
          <p>Faltas · {unit.absence_ok?(unit.absence_at?timeLabel(unit.absence_at):"Consultado"):"Pendente"}
            {" · "}Atestados · {unit.medical_ok?(unit.medical_at?timeLabel(unit.medical_at):"Consultado"):"Pendente"}</p>
        </li>)}</ul>
      </details>}
      {tab === "period" && run && <button className="button secondary" disabled={loading || syncing || !!quarkProgress} onClick={() => void reload()}>Recarregar versão mais recente</button>}
    </section>
    {showsCurrentRates && <div className="surface meal-rate-reference" role="note"><strong>Diárias atuais como referência</strong><p>Esta consulta foi salva antes das novas regras. A diária já aparece pela cidade, setor e cargo, identificada como <b>Regra atual</b>. Dias e totais salvos continuam preservados. Use <b>Atualizar pelo QuarkRH</b> para salvar uma nova versão com as regras atuais.</p></div>}
    <div className="metrics-grid four">
      <MetricCard label="FUNCIONÁRIOS" value={filtered.length} detail="ativos e desligados nos filtros" />
      <MetricCard label="FALTAS CONFIRMADAS" value={unknownAbsence === filtered.length && filtered.length ? "—" : absence} detail={`${unknownAbsence} funcionário(s) com consulta pendente`} tone="warning" />
      <MetricCard label="ATESTADOS CONFIRMADOS" value={unknownMedical === filtered.length && filtered.length ? "—" : medical} detail={`${unknownMedical} funcionário(s) com consulta pendente`} tone="warning" />
      <MetricCard label={previewWindow ? "TOTAL ESTIMADO" : "TOTAL CALCULADO"} value={paymentSummary.calculated + paymentSummary.estimated ? currency(paymentSummary.total) : "Pendente"}
        detail={previewWindow ? `${paymentSummary.estimated} prévia(s) · ${paymentSummary.calculated} calculado(s) · ${paymentSummary.pending} pendente(s)` : `${paymentSummary.calculated} calculado(s) · ${paymentSummary.pending} pendente(s) nos filtros`} tone={previewWindow ? "warning" : "neutral"} />
    </div>
    <section className="surface table-surface meal-results">
      <div className="meal-toolbar">
        <div className="meal-filter-grid">
          <label className="meal-filter"><span>Funcionário ou CPF</span><span className="search-box"><Search size={16} /><input aria-label="Pesquisar funcionário ou CPF" placeholder="Pesquisar funcionário ou CPF" value={query} onChange={event => { setQuery(event.target.value); resetPage(); }} /></span></label>
          <MultiSelectFilter label="Empresa" allLabel="Todas as empresas" pluralLabel="empresas" options={companies.map(value => ({ value, label: value }))} values={company} onChange={values => { setCompany(values); resetPage(); }} />
          <MultiSelectFilter label="Cidade" allLabel="Todas as cidades" pluralLabel="cidades" options={cities.map(value => ({ value, label: value }))} values={city} onChange={values => { setCity(values); resetPage(); }} />
          <MultiSelectFilter label="Situação" ariaLabel="Situação do funcionário" allLabel="Ativos e desligados" pluralLabel="situações" options={situationOptions} values={status} onChange={values => { setStatus(values); resetPage(); }} />
          <div className="meal-role-filter"><MultiSelectFilter label="Setor / Cargo" allLabel="Todos os setores / cargos" pluralLabel="setores / cargos" options={roleOptions} values={roles} onChange={values => { setRoles(values); resetPage(); }} searchable searchPlaceholder="Pesquisar setor ou cargo, ex.: afastado" /></div>
          <MultiSelectFilter
            label="Benefício no QuarkRH" allLabel="Todos os benefícios" pluralLabel="benefícios"
            options={quarkBenefitOptions} values={quarkBenefits} onChange={values => { setQuarkBenefits(values); resetPage(); }}
            searchable searchPlaceholder="Pesquisar benefício"
          />
          <MultiSelectFilter
            label="Tipo de afastamento" allLabel="Todos os tipos" pluralLabel="tipos de afastamento"
            options={quarkAbsenceOptions} values={quarkAbsences} onChange={values => { setQuarkAbsences(values); resetPage(); }}
            searchable searchPlaceholder="Pesquisar afastamento"
          />
        </div>
        <div className="meal-export-actions">
          {tab === "period" && <button className="button secondary meal-detail-action" title="Consultar somente os detalhes pendentes nos filtros atuais" disabled={!run || !detailPending || loading || syncing || !!quarkProgress} onClick={() => void consultDetails(filtered)}><RefreshCw size={16} /> Consultar benefício e afastamento</button>}
          {hasFilters&&<button className="button secondary" onClick={()=>{setQuery("");setCompany([]);setCity([]);setStatus(["ATIVO"]);setRoles([]);setQuarkBenefits([]);setQuarkAbsences([]);resetPage();}}>Limpar filtros</button>}
          <button className="button secondary" disabled={!run || !filtered.length || exporting || loading || !!quarkProgress} onClick={() => void exportReport("pdf")}><FileDown size={16} /> Exportar PDF</button>
          <button className="button secondary" disabled={!run || !filtered.length || exporting || loading || !!quarkProgress} onClick={() => void exportReport("xlsx")}><FileSpreadsheet size={16} /> Exportar Excel (.xlsx)</button>
        </div>
        {tab === "period" && !run && !loading && <p className="meal-help" role="status">Use Atualizar pelo QuarkRH para salvar a primeira apuração do período e consultar os benefícios e afastamentos.</p>}
        {tab === "period" && run && (filtered.length > 0 || quarkProgress) && <div className="meal-quark-progress">
          <p className="meal-help" role="status">
            {filtered.length > 0 && <>
                {detailChecked} de {filtered.length} com benefício e afastamento consultados nos filtros atuais.
                {detailPending > 0 && ` ${detailPending} a consultar.`}
                {detailWithoutLink > 0 && ` ${detailWithoutLink} sem vínculo com o QuarkRH.`}
            </>}
            {quarkProgress && ` Consulta em andamento · ${quarkProgress.processed} de ${quarkProgress.total} processados.`}
          </p>
        </div>}
      </div>
      <p className="meal-help meal-table-note">{filtered.length} funcionário(s). As exportações incluem todos os registros filtrados, não apenas a página atual. Ver detalhes abre a faixa, o cálculo e as ocorrências de cada funcionário.</p>
      <div className="table-scroll meal-list-scroll"><table className="data-table meal-table">
        <colgroup>{[17, 14, 9, 13, 10, 9, 8, 11, 9].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
        <thead><tr><th>Funcionário / CPF</th><th>Setor / Cargo</th><th>Benefício no QuarkRH</th><th>Tipo de afastamento</th><th>Ocorrências</th><th>Dias</th><th>Valor diário</th><th>{previewWindow ? "Valor estimado" : "Valor a receber"}</th><th>Situação</th></tr></thead>
        <tbody>
        {visible.map(row => {
          const daily = mealDailyRate(row, tab === "period", rates, period?.benefitMonth);
          const payment = mealPaymentDisplay(row, previewRun);
          const quark = mealQuarkLabels(row);
          const plannedDaysSource = mealPlannedDaysSourceLabel(row);
          return <tr key={row.employee_id} className={row.issues.length ? "row-warning" : undefined}>
            <td data-field="employee" data-label="Funcionário" className="meal-person"><strong>{row.employee_name}</strong><small className="mono">{formatCpf(row.cpf, app.settings.maskCpf) || "CPF não informado"}</small><small>{row.company}</small></td>
            <td data-field="role" data-label="Setor / Cargo"><strong>{row.department || "—"}</strong><small>{row.job_title || "—"}</small></td>
            <td data-field="quark-benefit" data-label="Benefício no QuarkRH">{quark.benefit}</td>
            <td data-field="quark-absence" data-label="Tipo de afastamento">{quark.absence}</td>
            <td data-field="events" data-label="Ocorrências"><dl className="meal-row-facts"><div><dt>Faltas</dt><dd data-metric="absence">{countLabel(row.absence_days)}</dd></div><div><dt>Atestados</dt><dd data-metric="medical">{countLabel(row.medical_days)}</dd></div><div><dt>Descontar</dt><dd data-metric="deduction">{row.deduction_days ?? "Pendente"}</dd></div></dl></td>
            <td data-field="days" data-label="Dias">
              <dl className="meal-row-facts"><div><dt>Previstos</dt><dd data-metric="planned">{mealPlannedDaysLabel(row)}</dd></div><div><dt>A pagar</dt><dd data-metric="payable" className={payment.estimated ? "meal-preview-value" : undefined}>{payment.payableDays ?? "Pendente"}</dd></div></dl>
              {plannedDaysSource && <small>{plannedDaysSource}</small>}
              {tab === "period" && workdayOverrides !== null && canEditMealDays(row) && <button type="button" className="button secondary meal-edit-days"
                aria-label={`Editar dias de ${row.employee_name}`} disabled={loading || periodLocked} onClick={() => setEditingDays(row)}>Editar dias</button>}
            </td>
            <td data-field="daily" data-label="Valor diário"><strong className="meal-money">{daily.value === null ? (tab === "history" && row.calculation_version == null ? "Não registrado" : "A definir") : currency(daily.value)}</strong>{daily.preview && <small className="meal-rate-preview">Regra atual</small>}</td>
            <td data-field="amount" data-label={previewWindow ? "Valor estimado" : "Valor a receber"}><strong className={payment.estimated ? "meal-preview-value" : payment.amount === null ? "meal-pending-value" : "meal-calculated-value"}>{payment.amount === null ? "Pendente" : currency(payment.amount)}</strong><small>{row.rate_group === "APRENDIZ" ? "Aprendiz" : payment.estimated && previewRun ? `Prévia até ${dateLabel(previewRun.queried_through)}` : payment.amount === null ? pendingReason(row) : "Calculado"}</small></td>
            <td data-field="details" data-label="Situação" className="meal-row-actions"><StatusBadge status={row.employment_status === "ATIVO" ? "ATIVO" : "DESLIGADO"} /><button className="button secondary" disabled={!run} onClick={() => { setEvents([]); setEventError(""); setDetail(row); }}>Ver detalhes</button>{row.issues.length > 0 && <small>{row.overlap_days ? "Conferir sobreposição" : row.absence_days === null || row.medical_days === null ? "Consulta incompleta" : "Conferência pendente"}</small>}</td>
          </tr>;
        })}
      </tbody></table></div>
      {!visible.length && <div className="table-empty">{loading ? "Carregando funcionários..." : "Nenhum funcionário corresponde aos filtros."}</div>}
      <div className="table-footer"><span>Página {Math.min(page, pages)} de {pages}</span><div><button className="button secondary" aria-label="Página anterior" disabled={page <= 1} onClick={() => setPage(value => value - 1)}><ChevronLeft size={14} /></button><button className="button secondary" aria-label="Próxima página" disabled={page >= pages} onClick={() => setPage(value => value + 1)}><ChevronRight size={14} /></button></div></div>
    </section>
    {active && editingDays && period && <MealWorkdayEditor row={editingDays} month={period.benefitMonth} savedDays={workdayOverrides?.get(editingDays.employee_id)}
      onSave={days => saveWorkdays(editingDays.employee_id, days)} onClose={() => setEditingDays(null)} />}
    {active && detail && run && detailQuarkRow && detailQuark && detailPayment && <div className="modal-backdrop">
      <section className="modal meal-events-modal" role="dialog" aria-modal="true" aria-labelledby="meal-events-title">
        <div className="section-header">
          <div><h3 id="meal-events-title">Detalhes de {detail.employee_name}</h3><p>{dateLabel(run.period_start)} a {dateLabel(run.period_end)}</p></div>
          <button className="icon-plain" aria-label="Fechar ocorrências" onClick={() => setDetail(null)}><X size={20} /></button>
        </div>
        <dl className="meal-detail-facts">
          <div><dt>Empresa / Cidade</dt><dd>{detail.company} · {detail.city}</dd></div>
          <div><dt>CPF</dt><dd>{formatCpf(detail.cpf, app.settings.maskCpf) || "Não informado"}</dd></div>
          <div><dt>Setor / Cargo</dt><dd>{detail.department || "—"} · {detail.job_title || "—"}</dd></div>
          <div><dt>Faixa</dt><dd>{mealGroupLabels[detail.rate_group] ?? detail.rate_group}</dd></div>
          <div><dt>Benefício no QuarkRH</dt><dd>{detailQuark.benefit}
            {detailQuarkRow.quark_details?.benefit && <small className="meal-quark-date">Consultado em {timeLabel(detailQuarkRow.quark_details.benefit.checked_at)}</small>}
          </dd></div>
          <div><dt>Tipo de afastamento</dt><dd>{detailQuark.absence}</dd></div>
          <div><dt>Valor diário</dt><dd>{detailDaily?.value == null ? "Não registrado / a definir" : currency(detailDaily.value)}{detailDaily?.preview && " · Regra atual, ainda não salva nesta consulta"}</dd></div>
          <div><dt>{detailPayment.estimated ? "Dias previstos / estimados a pagar" : "Dias previstos / a pagar"}</dt><dd>{mealPlannedDaysLabel(detail)} / {detailPayment.payableDays ?? "Pendente"}</dd></div>
          <div><dt>{detailPayment.estimated ? "Valor estimado" : "Valor a receber"}</dt><dd className={detailPayment.estimated ? "meal-preview-value" : undefined}>{detailPayment.amount === null ? "Pendente" : currency(detailPayment.amount)}{detailPayment.estimated && <small className="meal-quark-date">Prévia até {dateLabel(run.queried_through)}</small>}</dd></div>
        </dl>
        {tab === "period" && mealQuarkDetailsPending(detailQuarkRow) && <div className="meal-person-quark-action">
          <button className="button secondary" disabled={syncing || !!quarkProgress} onClick={() => void consultDetails([detailQuarkRow])}>
            <RefreshCw size={16} /> Consultar dados deste funcionário
          </button>
          {(quarkProgress || quarkMessage) && <p className="meal-help" role="status">{quarkProgress ? "Consultando o QuarkRH…" : quarkMessage}</p>}
        </div>}
        {Boolean(detailQuarkRow.quark_details?.absences?.entries.length) && <ul className="meal-registered-absences" aria-label="Afastamentos registrados no QuarkRH">
          {detailQuarkRow.quark_details?.absences?.entries.map((item, index) => <li key={index}>
            <strong>{item.type}</strong><span>{dateLabel(item.start_date)} {item.end_date ? `a ${dateLabel(item.end_date)}` : "· sem data final"}
              {item.excused != null && (item.excused ? " · Abonada" : " · Não abonada")}</span>
          </li>)}
        </ul>}
        <p>{mealCalculationNote(detail)}</p>
        {eventError && <p className="meal-error" role="alert">{eventError}</p>}
        {detail.issues.length > 0 && <p>{detail.issues.join(" ")}</p>}
        <div className="table-scroll">
          <table className="data-table">
            <thead><tr><th>Tipo</th><th>Início</th><th>Fim</th><th>Referência QuarkRH</th></tr></thead>
            <tbody>{events.map(event => <tr key={JSON.stringify([event.event_type, event.source_id, event.start_date, event.end_date])}><td>{event.event_type === "FALTA" ? "Falta" : "Atestado"}</td><td>{dateLabel(event.start_date)}</td><td>{dateLabel(event.end_date)}</td><td>{event.source_id}</td></tr>)}</tbody>
          </table>
        </div>
        {!events.length && <p>Nenhuma falta ou atestado registrado nesta versão.</p>}
      </section>
    </div>}
  </div>;
}
