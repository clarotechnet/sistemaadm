"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { currentMonth, MonthPicker } from "../components/MonthPicker";
import { CalendarDays, Download, Link2, List, RefreshCw, X } from "lucide-react";
import { isScheduleMonth, type RhScheduleSnapshot } from "../../../supabase/functions/_shared/rh-schedules";
import type { ScheduleRegistry } from "../../../supabase/functions/_shared/meal-schedule-days";
import { buildScheduleReport, scheduleMonthDates, scheduleScopeLabel, type ScheduleReportRow } from "../../../src/modules/schedules/report";
import { downloadRhScheduleReport } from "../../../src/services/rh-schedule-export";
import { loadRhScheduleSnapshot, loadScheduleRegistry, syncRhSchedules } from "../../../src/services/rh-schedules";
import { EmptyState } from "../components/Common";
import { ScheduleCalendarDialog } from "./ScheduleCalendarDialog";
import { ScheduleMap } from "./ScheduleMap";
import { ScheduleLinksDialog } from "./ScheduleLinksDialog";
import "./rh-operations.css";
import "./schedules.css";

type LoadResult = { month: string; snapshot: RhScheduleSnapshot | null; registry: ScheduleRegistry | null; registryError?: string; error?: string };
type Notice = { text: string; tone: "success" | "info" | "error" };

const timeZone = "America/Sao_Paulo";
const shortDate = (date: string) => date.slice(5).split("-").reverse().join("/");
const searchText = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
const orderedOptions = (values: string[]) => [...new Set(values)]
  .sort((a, b) => scheduleScopeLabel(a).localeCompare(scheduleScopeLabel(b), "pt-BR"));

async function loadScheduleView(month: string): Promise<LoadResult> {
  const snapshot = await loadRhScheduleSnapshot(month);
  if (!snapshot) return { month, snapshot, registry: null };
  try {
    const registry = await loadScheduleRegistry();
    return { month, snapshot, registry };
  } catch (error) {
    return { month, snapshot, registry: null, registryError: errorMessage(error, "Não foi possível consultar as cidades do cadastro do RH.") };
  }
}

export function SchedulesPage({ active = true }: { active?: boolean } = {}) {
  const [month, setMonth] = useState(currentMonth);
  const [loaded, setLoaded] = useState<LoadResult | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [city, setCity] = useState("");
  const [sector, setSector] = useState("");
  const [query, setQuery] = useState("");
  const [day, setDay] = useState("");
  const [showMap, setShowMap] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [calendar, setCalendar] = useState<{ rows: readonly ScheduleReportRow[]; initialIndex: number; month: string } | null>(null);
  const validMonth = isScheduleMonth(month);
  const currentLoad = loaded?.month === month ? loaded : null;
  const loading = validMonth && !currentLoad;
  const snapshot = currentLoad?.snapshot ?? null;

  useEffect(() => {
    if (!isScheduleMonth(month)) return;
    let active = true;
    void loadScheduleView(month).then(result => {
      if (active) setLoaded(result);
    }).catch(error => {
      if (active) setLoaded({ month, snapshot: null, registry: null, error: errorMessage(error, "Não foi possível consultar o RH.") });
    });
    return () => { active = false; };
  }, [month]);

  const registry = currentLoad?.registry ?? null;
  const report = useMemo(() => snapshot ? buildScheduleReport(snapshot.schedules, month, registry) : [], [snapshot, month, registry]);
  const cities = orderedOptions(report.map(row => row.city));
  const selectedCity = cities.includes(city) ? city : "";
  const sectors = orderedOptions(report.filter(row => !selectedCity || row.city === selectedCity).map(row => row.sector));
  const selectedSector = sectors.includes(sector) ? sector : "";
  const citiesFromRegistry = report.filter(row => row.registryCity !== null).length;
  const search = searchText(query);
  const visibleRows = useMemo(() => report.filter(row => (!selectedCity || row.city === selectedCity) && (!selectedSector || row.sector === selectedSector)
    && (!search || searchText(`${row.name} ${row.login}`).includes(search))), [report, selectedCity, selectedSector, search]);
  const dayIndex = day ? Number(day.slice(-2)) - 1 : -1;
  const hasFilters = Boolean(query || selectedCity || selectedSector || day);

  function clearFilters() {
    setQuery("");
    setCity("");
    setSector("");
    setDay("");
  }

  function openCalendar(index: number, rows: readonly ScheduleReportRow[] = visibleRows) {
    setCalendar({ rows, initialIndex: index, month });
  }

  function changeMonth(value: string) {
    if (value === month) return;
    setMonth(value);
    setLoaded(null);
    setNotice(null);
    setCity("");
    setSector("");
    setDay("");
  }

  async function updateSchedules() {
    if (loading || syncing || !validMonth) return;
    setSyncing(true);
    setNotice(null);
    try {
      const status = await syncRhSchedules(month);
      const result = await loadScheduleView(month);
      const updated = result.registryError && registry ? { ...result, registry } : result;
      setLoaded(updated);
      const nextReport = updated.snapshot ? buildScheduleReport(updated.snapshot.schedules, month, updated.registry) : [];
      const nextCity = nextReport.some(row => row.city === selectedCity) ? selectedCity : "";
      setCity(nextCity);
      setSector(nextReport.some(row => row.sector === selectedSector && (!nextCity || row.city === nextCity)) ? selectedSector : "");
      if (status === "missing") {
        const competence = month.split("-").reverse().join("/");
        setNotice({
          text: updated.snapshot
            ? `Supervisores está sem escala oficial para ${competence}. A cópia salva no RH continua disponível.`
            : `A escala de ${competence} ainda não foi cadastrada em Supervisores.`,
          tone: "info",
        });
        return;
      }
      setNotice(status === "updated"
        ? { text: "Escala atualizada e salva no RH.", tone: "success" }
        : { text: "A cópia do RH já está atualizada.", tone: "info" });
    } catch (error) {
      setNotice({ text: errorMessage(error, "Não foi possível atualizar a escala."), tone: "error" });
    } finally {
      setSyncing(false);
    }
  }

  const updateRegistry = useCallback((next: ScheduleRegistry) => {
    setLoaded(current => current?.month === month ? { ...current, registry: next, registryError: undefined } : current);
  }, [month]);

  async function exportReport() {
    if (!visibleRows.length || exporting) return;
    setExporting(true);
    try {
      await downloadRhScheduleReport(visibleRows, month);
    } catch (error) {
      setNotice({ text: errorMessage(error, "Não foi possível gerar o relatório."), tone: "error" });
    } finally {
      setExporting(false);
    }
  }

  return <div className="rh-schedule-page">
    <section className="surface rh-schedule-controls" aria-label="Consulta de escalas">
      <div className="rh-schedule-toolbar">
        <MonthPicker label="Competência da escala" value={month} disabled={syncing} onChange={changeMonth} validate={isScheduleMonth} />
        <div className="rh-schedule-actions">
          <button type="button" className="button primary" disabled={!validMonth || loading || syncing} onClick={() => void updateSchedules()}>
            <RefreshCw className={syncing ? "spin" : ""} /> {syncing ? "Atualizando…" : "Atualizar"}
          </button>
          <button type="button" className="button secondary" disabled={syncing || exporting || !visibleRows.length} onClick={() => void exportReport()}>
            <Download /> {exporting ? "Gerando…" : "Gerar relatório Excel"}
          </button>
          <button type="button" className="button secondary" disabled={syncing||!snapshot} onClick={()=>setLinksOpen(true)}><Link2/> Vínculos com o RH</button>
        </div>
      </div>
      {snapshot && <p className="rh-schedule-caption">
        Cópia oficial de Supervisores · Salva em {new Date(snapshot.synced_at).toLocaleString("pt-BR", { timeZone })} · Versão {snapshot.revision}
      </p>}
      {snapshot && registry && <p className="rh-schedule-caption">Cidade do cadastro do RH para {citiesFromRegistry} de {report.length} registro(s).{citiesFromRegistry < report.length && ` ${report.length - citiesFromRegistry} com cidade da escala, aguardando identificação do cadastro ou da cidade.`}</p>}
      {snapshot && currentLoad?.registryError && <p className="rh-schedule-notice info" role="status">Não foi possível atualizar as cidades do cadastro do RH. {registry ? "Último cadastro consultado em uso." : "Cidades informadas pela escala em uso."}</p>}
      {!validMonth && <p className="rh-schedule-caption">Escolha uma competência para ver a escala.</p>}
      {notice && <p className={`rh-schedule-notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>{notice.text}</p>}
      {currentLoad?.error && !notice && <p className="rh-schedule-notice error" role="alert">{currentLoad.error}</p>}
    </section>
    {active&&linksOpen&&snapshot&&<ScheduleLinksDialog snapshot={snapshot} onClose={()=>setLinksOpen(false)} onRegistryChanged={updateRegistry}/>}

    {loading && <p className="rh-schedule-caption" role="status">Carregando a escala salva no RH…</p>}
    {!snapshot && currentLoad && !currentLoad.error && !notice && <section className="surface">
      <EmptyState icon={<CalendarDays />} title="Nenhuma escala salva para esta competência" description="Clique em Atualizar para consultar a escala oficial em Supervisores." />
    </section>}

    {snapshot && <section className="surface rh-schedule-results" aria-label="Escala salva">
      <div className={`rh-schedule-filters${showMap ? " rh-schedule-filters-map" : ""}`}>
        <label className="field"><span>Colaborador</span>
          <input type="search" placeholder="Nome ou login" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <label className="field"><span>Cidade</span>
          <select aria-label="Cidade" value={selectedCity} onChange={event => { setCity(event.target.value); setSector(""); }}>
            <option value="">Todas as cidades</option>
            {cities.map(value => <option key={value} value={value}>{scheduleScopeLabel(value)}</option>)}
          </select>
        </label>
        <label className="field"><span>Frente</span>
          <select aria-label="Frente" value={selectedSector} onChange={event => setSector(event.target.value)}>
            <option value="">Todas as frentes</option>
            {sectors.map(value => <option key={value} value={value}>{scheduleScopeLabel(value)}</option>)}
          </select>
        </label>
        {!showMap && <label className="field"><span>Data na escala</span>
          <select aria-label="Data na escala" value={day} onChange={event => setDay(event.target.value)}>
            <option value="">Resumo do mês</option>
            {scheduleMonthDates(month).map(date => <option key={date} value={date}>{shortDate(date)}</option>)}
          </select>
        </label>}
      </div>
      <div className="rh-schedule-view-bar">
        <p className="rh-schedule-summary" aria-live="polite">
          {visibleRows.length} {visibleRows.length === 1 ? "registro" : "registros"} na escala.
          {!showMap && " O Excel inclui o mês inteiro para os colaboradores dos filtros."}
        </p>
        <div className="rh-schedule-view-actions">
          <button type="button" className="button secondary rh-schedule-clear" disabled={!hasFilters} onClick={clearFilters}>
            <X size={15} aria-hidden="true" /> Limpar filtros
          </button>
          <div className="rh-schedule-view-switch" role="group" aria-label="Formato da escala">
            <button type="button" aria-pressed={!showMap} onClick={() => setShowMap(false)}><List size={15} aria-hidden="true" />Resumo</button>
            <button type="button" aria-pressed={showMap} onClick={() => setShowMap(true)}><CalendarDays size={15} aria-hidden="true" />Mapa da escala</button>
          </div>
        </div>
      </div>
      {visibleRows.length > 0 && showMap && <ScheduleMap rows={visibleRows} month={month} onOpenPerson={openCalendar} />}
      {visibleRows.length > 0 && !showMap && <div className="table-scroll rh-schedule-scroll" role="region" aria-label="Registros de escala">
        <table className="data-table rh-schedule-table">
          <thead><tr>
            <th scope="col">Colaborador</th><th scope="col">Cidade / Frente</th>
            {dayIndex < 0 ? <>
              <th scope="col">Dias trabalhados</th><th scope="col">Folgas</th><th scope="col">Plantões</th>
              <th scope="col">Férias / Licença</th><th scope="col">Outras ocorrências</th>
            </> : <>
              <th scope="col">Código</th><th scope="col">Classificação</th><th scope="col">Dia trabalhado</th><th scope="col">Plantão</th>
            </>}
          </tr></thead>
          <tbody>{visibleRows.map((row, index) => {
            const date = row.days[dayIndex];
            const personDetails = [row.jobTitle, row.login && `Login ${row.login}`].filter(Boolean).join(" · ");
            return <tr key={`${row.city}/${row.sector}/${index}`}>
              <td>
                <button className="rh-schedule-person" type="button" aria-haspopup="dialog" onClick={() => openCalendar(index)}>
                  <CalendarDays size={15} aria-hidden="true" /><strong>{row.name}</strong>
                </button>
                {personDetails && <small>{personDetails}</small>}
              </td>
              <td title={row.registryCity ? `Cidade do cadastro do RH · Cidade em Supervisores: ${scheduleScopeLabel(row.sourceCity)}` : "Cidade informada pela escala"}>{scheduleScopeLabel(row.city)}<small>{scheduleScopeLabel(row.sector)}{!row.registryCity && " · Cidade da escala"}</small></td>
              {date ? <>
                <td>{date.code || "—"}</td><td>{date.classification}{date.specialDate && <small>{date.specialDate}</small>}</td>
                <td>{date.worked ? "Sim" : "Não"}{date.excludedM2 && <small>M.2</small>}</td>
                <td>{date.onCall ? "Sim" : "Não"}</td>
              </> : <>
                <td>{row.workedDays}{row.m2Days > 0 && <small>{row.m2Days} dia(s) M.2 à parte</small>}</td>
                <td>{row.daysOff}</td><td>{row.onCall}</td><td>{row.leaveDays}</td>
                <td>{row.absences} falta(s) · {row.certificates} atestado(s)<small>{row.unassigned} dia(s) sem escala</small></td>
              </>}
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {visibleRows.length === 0 && <EmptyState icon={<CalendarDays />} title="Nenhum colaborador nos filtros" description="Altere os filtros para ver outros registros da competência." />}
    </section>}
    {active && calendar && <ScheduleCalendarDialog {...calendar} onClose={() => setCalendar(null)} />}
  </div>;
}
