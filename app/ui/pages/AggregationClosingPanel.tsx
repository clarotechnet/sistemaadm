import { FileSpreadsheet, LockKeyhole, RotateCcw } from "lucide-react";
import type { AggregationClosing, loadApprovedAggregation } from "../../../src/services/benefit-aggregation";

const dateTime = (value:string) => new Date(value).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Sao_Paulo"});

export function AggregationClosingPanel({versions,sources,busy,canApprove,onApprove,onReopen,onExport}:{
  versions:AggregationClosing[] | null;
  sources?:Awaited<ReturnType<typeof loadApprovedAggregation>>["sources"];
  busy:boolean;
  canApprove:boolean;
  onApprove:()=>void;
  onReopen:()=>void;
  onExport:(version:AggregationClosing)=>void;
}) {
  const approved=versions?.find(version=>!version.reopened_at);
  return <section className="surface aggregation-closing" aria-label="Fechamento do Agregamento">
    <div className="section-header">
      <div>
        <h3>{approved?`Fechamento aprovado · Versão ${approved.revision}`:"Fechamento em revisão"}</h3>
        <p>{approved?`${approved.row_count} pagamentos · ${approved.approved_by_name} · ${dateTime(approved.approved_at)}`
          :versions===null?"Aprovação e versões aguardam a atualização do banco do RH.":"A aprovação registra os valores e as fontes da apuração exibida."}</p>
      </div>
      <div className="aggregation-closing-actions">
        {approved?<><button className="button secondary" disabled={busy} onClick={()=>onExport(approved)}><FileSpreadsheet size={16}/> Baixar Excel aprovado</button>
          <button className="button secondary" disabled={busy} onClick={onReopen}><RotateCcw size={16}/> Reabrir fechamento</button></>
          :<button className="button primary" disabled={busy||!canApprove} onClick={onApprove}><LockKeyhole size={16}/> Aprovar fechamento</button>}
      </div>
    </div>
    {sources&&<div className="aggregation-closing-sources">
      <span>QuarkRH · {sources.quark_run?.completed_at?dateTime(sources.quark_run.completed_at):"sem consulta registrada"}</span>
      <span>Frota · {sources.fleet_run?.completed_at?dateTime(sources.fleet_run.completed_at):"sem consulta registrada"}</span>
      <span>Folhas da competência · {sources.payroll_sources.map(source=>source.file_name).join(", ")||"sem folha importada"}</span>
    </div>}
    {Boolean(versions?.length)&&<details className="aggregation-closing-versions">
      <summary>Versões aprovadas</summary>
      <ul>{versions?.map(version=><li key={version.id}>
        <span><strong>Versão {version.revision}</strong> · {version.approved_by_name} · {dateTime(version.approved_at)}
          {version.reopened_at&&<small>Reaberto por {version.reopened_by_name} em {dateTime(version.reopened_at)}</small>}</span>
        <button className="button secondary" disabled={busy} onClick={()=>onExport(version)}><FileSpreadsheet size={15}/> Baixar versão {version.revision}</button>
      </li>)}</ul>
    </details>}
  </section>;
}
