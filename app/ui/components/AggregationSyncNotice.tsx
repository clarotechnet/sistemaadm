"use client";
import { useEffect, useState } from "react";
import { Clock3, RefreshCw } from "lucide-react";
import { loadAggregationSyncInfo, type AggregationSyncInfo } from "../../../src/services/benefit-aggregation";

const dateLabel=(value:string|null)=>value?new Date(value).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}):"Não informada";
const sourceNames = {FALTA:"Faltas",ATESTADO:"Atestados",FERIAS:"Férias"};
export function AggregationSyncNotice({competence,refresh,disabled,onRetry}:{competence:string;refresh:number;disabled?:boolean;onRetry:(id:string)=>void}){
  const [state,setState]=useState<{info:AggregationSyncInfo|null;loading:boolean;error:string}>({info:null,loading:true,error:""});
  useEffect(()=>{
    let active=true;
    const timer=setTimeout(()=>{
      setState({info:null,loading:true,error:""});
      void loadAggregationSyncInfo(competence).then(info=>{if(active)setState({info,loading:false,error:""});}).catch(e=>{if(active)setState({info:null,loading:false,error:e instanceof Error?e.message:"Falha ao consultar o histórico da API."});});
    },0);
    return()=>{active=false;clearTimeout(timer);};
  },[competence,refresh]);
  const success=state.info?.lastSuccess,attempt=state.info?.latestAttempt;
  const pending=attempt?.unit_coverage?.filter(unit=>unit.sources.some(source=>!source.checked_at))??[];
  const canRetry=attempt?.checkpoint_version&&(attempt.status==="ERROR"||(attempt.status==="PARTIAL"&&pending.length>0));
  const needsAttention=state.error||success?.warning_message||attempt?.status==="ERROR"||attempt?.status==="PARTIAL";
  return <div className={`benefit-sync-notice ${needsAttention?"warning":""}`} role="status"><Clock3/><div>
    <strong>{state.loading?"Consultando atualização do QuarkRH…":state.error?"Não foi possível consultar a última atualização"
      :success?`Última consulta salva pelo QuarkRH · ${dateLabel(success.completed_at)}`:"QuarkRH ainda sem consulta concluída para esta competência"}</strong>
    <small>Competência {competence.split("-").reverse().join("/")}{success?` · ${success.triggered_by_name} · ${success.processed_count} colaboradores`:""}</small>
    {state.error&&<small>{state.error}</small>}
    {success?.warning_message&&<small>{success.warning_message}</small>}
    {attempt?.status==="PARTIAL"&&<small>Consulta parcial em {dateLabel(attempt.completed_at)}. {pending.length? `${pending.length} unidade(s) pendente(s).` : attempt.warning_message} As ocorrências da apuração anterior seguem disponíveis.</small>}
    {attempt?.status==="ERROR"&&<small>Última tentativa em {dateLabel(attempt.completed_at??attempt.started_at)} falhou.</small>}
    {attempt?.status==="RUNNING"&&<small><RefreshCw size={12}/> Consulta iniciada em {dateLabel(attempt.started_at)}.</small>}
    {!!attempt?.unit_coverage?.length&&<details className="aggregation-source-details"><summary>Consultas por unidade</summary>
      <ul>{attempt.unit_coverage.map(unit=><li key={unit.unit_id}><strong>Unidade {unit.unit_id}</strong>{unit.sources.map(source=>
        <small key={source.type}>{sourceNames[source.type]} · {source.checked_at?`${source.source==="GOOGLE_SHEETS"?"Planilha":"QuarkRH"} · ${dateLabel(source.checked_at)}`:`Pendente · ${source.issue??"aguardando consulta"}`}</small>
      )}</li>)}</ul>
    </details>}
    {canRetry&&<button type="button" className="button secondary" disabled={disabled||state.loading} onClick={()=>onRetry(attempt.id)}>Tentar unidades pendentes</button>}
  </div></div>;
}
