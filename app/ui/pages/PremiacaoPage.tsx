"use client";

import { Award, Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  filterPremiacaoRows, formatPremiacaoAmount, formatPremiacaoCnpj, formatPremiacaoCpf,
  premiacaoHeaders, premiacaoTotalCents,
  type PremiacaoFilters, type PremiacaoRecord, type PremiacaoRow,
} from "../../../src/modules/premiacao/report";
import { loadPremiacaoRows } from "../../../src/services/premiacao";
import { exportPremiacaoReport, type PremiacaoFormat } from "../../../src/services/premiacao-export";
import { EmptyState } from "../components/Common";
import { currentMonth, MonthPicker } from "../components/MonthPicker";
import { useApp } from "../state/AppContext";
import "./premiacao.css";

const emptyRecords: readonly PremiacaoRecord[] = [];
type Lookup = {
  records: readonly PremiacaoRecord[];
  rows: PremiacaoRow[];
  companyError?: boolean;
  error?: string;
};

function initialFilters(): PremiacaoFilters {
  return { competence: currentMonth(), name: "", cpf: "", cnpj: "" };
}

export function PremiacaoPage({ records = emptyRecords }: { records?: readonly PremiacaoRecord[] }) {
  const { settings } = useApp();
  const [filters, setFilters] = useState(initialFilters);
  const [format, setFormat] = useState<PremiacaoFormat>("pdf");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const loaded = lookup?.records === records ? lookup : null;
  const loading = records.length > 0 && !loaded;
  const rows = useMemo(() => filterPremiacaoRows(loaded?.rows ?? [], filters), [loaded, filters]);
  const incomplete = rows.filter(row => !row.fullName || !row.cnpj).length;

  useEffect(() => {
    if (!records.length) return;
    let active = true;
    void loadPremiacaoRows(records).then(result => {
      if (active) setLookup({ records, ...result });
    }).catch(error => {
      if (active) setLookup({ records, rows: [], error: error instanceof Error ? error.message : "Não foi possível consultar os colaboradores." });
    });
    return () => { active = false; };
  }, [attempt, records]);

  function retryLookup() {
    setLookup(null);
    setAttempt(value => value + 1);
  }

  async function generateReport() {
    if (!rows.length || exporting) return;
    setExporting(true);
    setExportError("");
    try {
      await exportPremiacaoReport({ rows, competence: filters.competence, maskCpf: settings.maskCpf }, format);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "Não foi possível gerar o relatório.");
    } finally {
      setExporting(false);
    }
  }

  return <section className="surface premiacao-panel" aria-label="Consultar premiações">
    <div className="premiacao-toolbar">
      <div>
        <h2>Relatório de premiações</h2>
        <p aria-live="polite">{rows.length} {rows.length === 1 ? "registro" : "registros"} · {formatPremiacaoAmount(premiacaoTotalCents(rows))}</p>
      </div>
      <div className="premiacao-actions">
        <label className="field"><span>Formato</span>
          <select value={format} disabled={exporting} onChange={event => setFormat(event.target.value as PremiacaoFormat)}>
            <option value="pdf">PDF</option><option value="xlsx">Excel (.xlsx)</option>
          </select>
        </label>
        <button type="button" className="button primary" disabled={!rows.length || exporting} onClick={() => void generateReport()}>
          <Download size={16} aria-hidden="true" />{exporting ? "Gerando…" : "Gerar relatório"}
        </button>
      </div>
    </div>

    <div className="premiacao-filters">
      <MonthPicker label="Competência" value={filters.competence} onChange={month => setFilters(current => ({ ...current, competence: month }))} />
      <label className="field"><span>Nome</span>
        <input type="search" value={filters.name} placeholder="Nome do colaborador" onChange={event => setFilters({ ...filters, name: event.target.value })} />
      </label>
      <label className="field"><span>CPF</span>
        <input type="search" inputMode="numeric" value={filters.cpf} placeholder="Pesquisar CPF" onChange={event => setFilters({ ...filters, cpf: event.target.value })} />
      </label>
      <label className="field"><span>CNPJ</span>
        <input type="search" value={filters.cnpj} placeholder="Pesquisar CNPJ" onChange={event => setFilters({ ...filters, cnpj: event.target.value })} />
      </label>
    </div>

    {exportError && <p className="premiacao-notice error" role="alert">{exportError}</p>}
    {(loaded?.error || loaded?.companyError) && <div className="premiacao-notice error" role="alert">
      <span>{loaded.error || "A consulta de CNPJs no QuarkRH está indisponível."}</span>
      <button type="button" className="button secondary" onClick={retryLookup}>Tentar novamente</button>
    </div>}
    {incomplete > 0 && <p className="premiacao-notice" role="status">Registros sem nome completo ou CNPJ vinculado · {incomplete}</p>}
    {loading && <p className="premiacao-notice" role="status">Buscando os colaboradores e suas empresas…</p>}

    <div className="table-scroll premiacao-table-scroll" role="region" aria-label="Registros de premiação">
      <table className="data-table premiacao-table" role="table">
        <colgroup><col className="premiacao-cnpj-col" /><col /><col className="premiacao-cpf-col" /><col className="premiacao-amount-col" /></colgroup>
        <thead><tr>{premiacaoHeaders.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.id} role="row">
          <td className="premiacao-document"><span className="premiacao-mobile-label" aria-hidden="true">CNPJ</span>
            {formatPremiacaoCnpj(row.cnpj) || "—"}{row.companyName && <small>{row.companyName}</small>}
          </td>
          <td><strong>{row.fullName || "Colaborador não localizado"}</strong></td>
          <td className="premiacao-document"><span className="premiacao-mobile-label" aria-hidden="true">CPF</span>
            {formatPremiacaoCpf(row.cpf, settings.maskCpf) || "—"}
          </td>
          <td><strong>{formatPremiacaoAmount(row.amountCents)}</strong></td>
        </tr>)}</tbody>
      </table>
    </div>
    {!rows.length && !loading && !loaded?.error && <EmptyState icon={<Award />}
      title={records.length ? "Nenhuma premiação encontrada" : "Nenhuma premiação registrada"}
      description={records.length ? "Ajuste o período ou os filtros da consulta." : "Aguardando os primeiros registros de premiação."} />}
  </section>;
}
