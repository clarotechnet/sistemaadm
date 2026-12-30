"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { CalendarDays, CarFront, ChevronDown, FileSpreadsheet, ListFilter, RefreshCw, Route, Users } from "lucide-react";
import { defaultKmPeriods, kmWeek, type KmPeriods } from "../../../supabase/functions/_shared/km-week";
import { mealToday } from "../../../supabase/functions/_shared/meal-domain";
import { calculateKm, emptyKmFilters, filterKmMembers, formatKmLiters, KM_WEEK_DAYS, kmDate, kmRange, kmRateCents, type KmMember, type KmReportRow } from "../../../src/modules/benefits/km";
import { formatMoney } from "../../../src/utils/money";
import { getKmFleet, loadKmRegistry, loadKmReport, type KmRegistry, type KmReport } from "../../../src/services/benefit-km";
import { downloadKmReport } from "../../../src/services/benefit-km-export";
import { useApp } from "../state/AppContext";
import { KmBase } from "./KmBase";
import { KmFilters } from "./KmFilters";
import "./km.css";

const message = (error: unknown) => error instanceof Error ? error.message : "Tente novamente.";
const timestamp = (time: string | Date) => new Date(time).toLocaleString("pt-BR", {
  timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short",
});

export function KmBenefitModule() {
  const app = useApp();
  const [tab, setTab] = useState<"report" | "base">("report");
  const [registry, setRegistry] = useState<KmRegistry | null>(null);
  const [reference, setReference] = useState(mealToday);
  const [periods, setPeriods] = useState<KmPeriods>(() => defaultKmPeriods(reference));
  const [rate, setRate] = useState("");
  const [report, setReport] = useState<KmReport | null>(null);
  const [fleet, setFleet] = useState<KmReport["fleet"] | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [filters, setFilters] = useState(emptyKmFilters);
  const [pendingOnly, setPendingOnly] = useState(false);
  const busy = Boolean(progress);
  const { week, dateError } = useMemo(() => {
    try { return { week: kmWeek(reference, new Date(), periods), dateError: "" }; }
    catch (caught) { return { week: null, dateError: message(caught) }; }
  }, [reference, periods]);
  const cents = kmRateCents(rate);
  const participants = registry?.members.filter(member => member.active && member.employee.status === "ATIVO") ?? [];
  const count = participants.length;
  const missingLiters = participants.filter(member => member.liters == null).length;
  const rows = useMemo(() => report && cents ? report.members.map(member => calculateKm(
    member, report.week, cents, report.schedules, report.occurrences, report.fleet,
  )) : [], [report, cents]);
  const matches = useMemo(() => filterKmMembers(rows, filters), [rows, filters]);
  const pending = matches.filter(row => row.issues.length > 0);
  const filtered = pendingOnly ? pending : matches;
  const ready = filtered.filter(row => row.amountCents != null);
  const total = filtered.reduce((sum, row) => sum + (row.amountCents ?? 0), 0);

  useEffect(() => {
    let active = true;
    void loadKmRegistry().then(result => { if (active) setRegistry(result); })
      .catch(caught => { if (active) setError(message(caught)); });
    return () => { active = false; };
  }, [reload]);

  function resetReport() {
    setReport(null);
    setFleet(null);
    setPendingOnly(false);
    setFilters(emptyKmFilters);
    setError("");
  }
  function changePeriod(field: keyof KmPeriods, value: string) {
    setPeriods(current => ({ ...current, [field]: value }));
    resetReport();
  }
  function saved(member: KmMember) {
    setRegistry(current => {
      if (!current) return current;
      const members = current.members.filter(entry => entry.employee.id !== member.employee.id);
      members.push(member);
      members.sort((a,b) => a.employee.name.localeCompare(b.employee.name, "pt-BR"));
      return { ...current, members };
    });
    resetReport();
  }

  async function generate() {
    if (!week || !cents || busy) return;
    resetReport();
    try {
      const next = await loadKmReport(week, setProgress);
      setRegistry(next.registry);
      setReport(next);
      setFleet(next.fleet);
      app.addAudit({ operation: "Gerou relatório semanal de KM", module: "Benefícios",
        result: kmRange(week.next) + " · " + formatMoney(cents / 100) + " por litro",
        processedCount: next.members.length, status: "SUCESSO" });
    } catch (caught) {
      setError(message(caught));
    } finally { setProgress(""); }
  }

  async function refreshFleet() {
    if (!week || busy) return;
    setProgress("Consultando a Frota…");
    setError("");
    try {
      const [nextRegistry, data] = await Promise.all([loadKmRegistry(), getKmFleet(week)]);
      const original = registry?.members ?? [];
      const hasChanges = original.length !== nextRegistry.members.length || original.some((member,index) => {
        const fresh = nextRegistry.members[index];
        return member.employee.id !== fresh.employee.id || member.plate !== fresh.plate || member.active !== fresh.active ||
          member.liters !== fresh.liters ||
          member.employee.status !== fresh.employee.status || member.employee.cpf !== fresh.employee.cpf;
      });
      setRegistry(nextRegistry);
      if (report && hasChanges) {
        resetReport();
        setError("A base do KM mudou durante a conferência. Gere o relatório novamente.");
        return;
      }
      setFleet(data);
      setReport(current => current ? { ...current, fleet: data } : null);
      app.toast("success", "Frota atualizada", kmRange(week.previous));
    } catch (caught) {
      setError(message(caught));
    } finally { setProgress(""); }
  }

  async function exportReport(format: "payment" | "detail") {
    if (!report || !ready.length || busy) return;
    setProgress("Preparando o Excel…");
    try {
      await downloadKmReport(ready, report.week, cents, format);
      app.addAudit({ operation: format === "payment" ? "Exportou pagamento de KM" : "Exportou conferência do KM",
        module: "Benefícios", result: kmRange(report.week.next),
        processedCount: ready.length, status: "SUCESSO" });
    } catch (caught) {
      app.toast("error","Falha ao exportar o KM", message(caught));
    } finally { setProgress(""); }
  }

  return <div className="stack-gap km-benefit">
    <div className="tabs benefit-inner-tabs">
      <button className={tab === "report" ? "active" : ""} disabled={busy} onClick={() => setTab("report")}>Relatório semanal</button>
      <button className={tab === "base" ? "active" : ""} disabled={busy} onClick={() => setTab("base")}>Base de dados</button>
    </div>
    {!registry && !error && <p role="status">Carregando participantes do KM…</p>}
    {error && <div className="panel km-alert" role="alert">{error}
      {!registry && <button className="button secondary" onClick={() => { setError(""); setReload(value => value + 1); }}>Tentar novamente</button>}
    </div>}
    {registry && tab === "base" && <KmBase registry={registry} onSave={saved}/>}
    {registry && tab === "report" && <>
      <section className="panel km-panel">
        <div className="km-controls">
          <label>Data de referência
            <input type="date" value={reference} min="2000-01-01" max={mealToday()} disabled={busy}
              onChange={event => {
                const value = event.target.value;
                setReference(value);
                if (value && value >= "2000-01-01" && value <= mealToday()) setPeriods(defaultKmPeriods(value));
                resetReport();
              }}/>
          </label>
          <label>Preço por litro (R$)
            <input type="text" placeholder="Ex. 5,29" inputMode="decimal" value={rate} disabled={busy}
              aria-invalid={!!rate && !cents} maxLength={9} onChange={event => setRate(event.target.value)}/>
          </label>
          <button className="button primary" disabled={busy || !week || !cents || !count} onClick={() => void generate()}>
            <RefreshCw size={15} className={busy ? "spin" : ""}/>Gerar relatório
          </button>
          <button className="button secondary" disabled={busy || !week || !count} onClick={() => void refreshFleet()}>
            <CarFront size={16}/>Atualizar Frota
          </button>
        </div>
        {rate && !cents && <p className="km-issue">Informe um valor positivo em reais, com até duas casas decimais.</p>}
        <div className="km-periods">
          <div role="group" aria-label="Conferência">
            <strong><CalendarDays size={16}/>Conferência · semana anterior</strong>
            <label>De<input type="date" aria-label="Início da conferência" value={periods.reviewStart} disabled={busy}
              onChange={event => changePeriod("reviewStart", event.target.value)}/></label>
            <label>Até<input type="date" aria-label="Fim da conferência" value={periods.reviewEnd} disabled={busy}
              onChange={event => changePeriod("reviewEnd", event.target.value)}/></label>
          </div>
          <div role="group" aria-label="Rotas">
            <strong><Route size={16}/>Rotas · próxima semana</strong>
            <label>De<input type="date" aria-label="Início das rotas" value={periods.routeStart} disabled={busy}
              onChange={event => changePeriod("routeStart", event.target.value)}/></label>
            <label>Até<input type="date" aria-label="Fim das rotas" value={periods.routeEnd} disabled={busy}
              onChange={event => changePeriod("routeEnd", event.target.value)}/></label>
          </div>
        </div>
        {dateError && <p role="alert" className="km-issue">{dateError}</p>}
        <small>Na escala 5×2, cada rota vale 1/{KM_WEEK_DAYS} dos litros da semana. Feriados sem trabalho, folgas e férias ficam fora das rotas previstas. Faltas, atestados e uso da Frota descontam uma rota por dia de trabalho na conferência.</small>
        {fleet && <small>Frota consultada em {timestamp(fleet.checked_at)} · {fleet.days.length} dia(s) de uso na base do KM.</small>}
        {fleet && fleet.unlinked > 0 && <p className="km-issue">{fleet.unlinked} retirada(s) sem CPF na Frota neste período. Confira os vínculos antes de pagar.</p>}
        {progress && <p role="status" className="km-progress">{progress}</p>}
      </section>
      {!count && <section className="panel km-empty">
        <Users size={24}/><h3>Quem recebe o KM?</h3>
        <p>Selecione os funcionários e informe a placa e os litros semanais de cada um.</p>
        <button className="button secondary" onClick={() => setTab("base")}>Abrir base de dados</button>
      </section>}
      {count > 0 && !report && !busy && <section className="panel km-empty">
        <Route size={24}/><h3>{count} participante(s) na base do KM</h3>
        {missingLiters ? <>
          <p>{missingLiters} cadastro(s) aguardam a quantidade de litros para entrar no pagamento.</p>
          <button className="button secondary" onClick={() => setTab("base")}>Informar litros na base</button>
        </> : <p>Informe o preço por litro e clique em Gerar relatório para conferir a semana.</p>}
      </section>}
      {report && cents > 0 && <section className="panel km-panel">
        <div className="km-topline">
          <div><h3>Pagamento semanal</h3><small>Apuração de {timestamp(report.generatedAt)} · Exibindo {filtered.length} de {rows.length} participantes</small></div>
          <div className="km-total"><small>Total a pagar · {ready.length} conferido(s)</small><strong>{formatMoney(total / 100)}</strong></div>
          <button className="button secondary" disabled={busy || !ready.length || Boolean(error)} onClick={() => void exportReport("detail")}>
            <FileSpreadsheet size={15}/>Excel detalhado (.xlsx)
          </button>
          <button className="button primary" disabled={busy || !ready.length || Boolean(error)} onClick={() => void exportReport("payment")}>
            <FileSpreadsheet size={15}/>Exportar pagamento (.xls)
          </button>
        </div>
        <KmFilters members={rows} filters={filters} onChange={setFilters} disabled={busy}
          pendingOnly={pendingOnly} onClear={() => setPendingOnly(false)}/>
        {(pending.length > 0 || pendingOnly) && <div className="km-pending">
          <button className="button secondary" disabled={busy} aria-pressed={pendingOnly} onClick={() => setPendingOnly(value => !value)}>
            <ListFilter size={15}/>{pendingOnly ? "Mostrar todos" : "Ver pendências (" + pending.length + ")"}
          </button>
          {pending.length > 0 && <p className="km-issue">Há {pending.length} participante(s) para conferir. O total e os arquivos incluem somente os registros calculados nos filtros.</p>}
        </div>}
        <KmTable rows={filtered} cents={cents}/>
      </section>}
    </>}
  </div>;
}

function KmTable({ rows, cents }: { rows: KmReportRow[]; cents: number }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return <div className="table-scroll">
    <table className="data-table km-report" aria-label="Relatório semanal de KM">
      <thead><tr><th>Nome</th><th>Placa</th><th>Litros previstos</th><th>Atestados</th><th>Faltas</th><th>Frota</th>
        <th>Dias descontados</th><th>Semana fixa</th><th>Rotas previstas</th><th>Rotas a pagar</th>
        <th className="right">Litros a receber</th><th className="right">Valor a receber</th><th>Datas</th>
      </tr></thead>
      <tbody>{rows.map(row => {
        const id = row.employee.id, open = expanded === id;
        return <Fragment key={id}>
          <tr className="km-person"><td><strong>{row.employee.name}</strong><small>{row.employee.department} · {row.employee.city || "—"}</small></td>
            <td className="mono" data-label="Placa">{row.plate}</td>
            <td data-label="Litros previstos">{row.liters == null ? "—" : formatKmLiters(row.liters)}</td>
            <td data-label="Atestados">{row.certificates}</td><td data-label="Faltas">{row.absences}</td>
            <td data-label="Frota">{row.fleet}</td><td data-label="Dias descontados">{row.discounts}</td>
            <td data-label="Semana fixa">{KM_WEEK_DAYS}</td>
            <td data-label="Rotas previstas">{row.routes}</td><td data-label="Rotas a pagar">{row.paid ?? "—"}</td>
            <td className="right" data-label="Litros a receber">{row.paidLiters == null ? "—" :
              <strong>{formatKmLiters(row.paidLiters)} L</strong>}</td>
            <td className="right" data-label="Valor a receber">{row.amountCents == null ? <span className="km-issue">{row.issues[0]}</span> :
              <><strong>{formatMoney(row.amountCents / 100)}</strong>
                <small>{row.routes ? row.paid + " de " + row.routes + " rotas" : "Sem rotas"}</small></>}</td>
            <td><button className="button secondary" aria-expanded={open} aria-label={"Conferir dias de " + row.employee.name}
              onClick={() => setExpanded(open ? null : id)}>Ver dias<ChevronDown size={14}/></button></td>
          </tr>
          {open && <tr><td colSpan={13}>
            {row.issues.map(issue => <p key={issue} className="km-issue">{issue}</p>)}
            {row.amountCents != null && row.liters != null && row.paidLiters != null && row.routes > 0 && <p className="km-formula">
              {formatKmLiters(row.liters)} L ÷ {KM_WEEK_DAYS} dias × {row.paid} {row.paid === 1 ? "rota" : "rotas"}
              {" = "}<strong>{formatKmLiters(row.paidLiters)} L</strong>
              {" · "}{formatMoney(cents / 100)}/L{" · "}<strong>{formatMoney(row.amountCents / 100)}</strong>
            </p>}
            <div className="km-calendar">{[row.review, row.planned].map((days, i) => <div key={i}>
              <strong>{i ? "Próximas rotas" : "Conferência anterior"}</strong>
              {days.map(day => <div key={day.date}>
                <time dateTime={day.date}>{kmDate(day.date)}</time><span>{day.schedule || "—"}</span>
                <span>{day.reasons.join(" · ")}</span><strong>{day.result}</strong>
              </div>)}
            </div>)}</div>
          </td></tr>}
        </Fragment>;
      })}</tbody>
    </table>
    {!rows.length && <p className="km-empty">Nenhum participante neste filtro.</p>}
  </div>;
}
