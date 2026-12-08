import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { adjustmentKinds, benefitHistoryPageSize, listBenefitAdjustments, type AdjustmentKind, type BenefitAdjustment } from "../../../src/services/benefit-adjustment-history";
import { formatMoney } from "../../../src/utils/money";
import { MonthPicker } from "../components/MonthPicker";
import "./rh-operations.css";

function valueLabel(value:BenefitAdjustment["new_value"],kind:AdjustmentKind) {
  if(value==null)return "Sem registro";
  if(typeof value==="object")return [formatMoney(value.daily_value),value.fixed_days===null?null:`${value.fixed_days} dias de base`].filter(Boolean).join(" · ");
  if(kind==="HEALTH_COPART"||kind==="DENTAL_COPART")return formatMoney(Number(value));
  return String(value);
}

export function BenefitAdjustmentHistory() {
  const [competence,setCompetence]=useState("");
  const [employee,setEmployee]=useState("");
  const [kind,setKind]=useState<AdjustmentKind|"">("");
  const [offset,setOffset]=useState(0);
  const [retry,setRetry]=useState(0);
  const key=JSON.stringify([competence,employee,kind,offset,retry]);
  const [state,setState]=useState<{key:string;rows:BenefitAdjustment[];more:boolean;error?:string}|null>(null);
  const result=state?.key===key?state:null;

  useEffect(()=>{
    let active=true;
    const timer=setTimeout(()=>{
      void listBenefitAdjustments({competence,employee,kind,offset}).then(data=>{
        if(active)setState({key,...data});
      },error=>{
        if(active)setState({key,rows:[],more:false,error:error instanceof Error?error.message:"Não foi possível carregar o histórico."});
      });
    },employee?250:0);
    return()=>{active=false;clearTimeout(timer);};
  },[competence,employee,kind,offset,key]);

  return <section className="surface table-surface" aria-label="Ajustes de benefícios">
    <div className="section-header"><div><h3>Ajustes de benefícios</h3><p>Quem alterou, quando e quais valores foram registrados.</p></div></div>
    <div className="table-toolbar rh-operations-filters">
      <div className="search-box"><Search size={16}/><input aria-label="Pesquisar colaborador no histórico" placeholder="Pesquisar colaborador" value={employee} onChange={event=>{setEmployee(event.target.value);setOffset(0);}}/></div>
      <MonthPicker label="Competência do ajuste" value={competence} emptyLabel="Todas as competências" onChange={value=>{setCompetence(value);setOffset(0);}}/>
      <label className="field"><span>Tipo de ajuste</span><select value={kind} onChange={event=>{setKind(event.target.value as AdjustmentKind|"");setOffset(0);}}>
        <option value="">Todos os ajustes</option>{Object.entries(adjustmentKinds).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      {(competence||employee||kind)&&<button className="button secondary" onClick={()=>{setCompetence("");setEmployee("");setKind("");setOffset(0);}}>Limpar filtros</button>}
    </div>
    {!result?<div className="table-empty" role="status">Carregando alterações…</div>:result.error?
      <div className="plan-base-error" role="alert">{result.error}<button className="button secondary" onClick={()=>setRetry(value=>value+1)}>Tentar novamente</button></div>:
      <>
        <div className="table-scroll"><table className="data-table rh-adjustment-table">
          <thead><tr><th>Competência</th><th>Ajuste</th><th>Antes</th><th>Depois</th><th>Responsável</th><th>Data e hora</th></tr></thead>
          <tbody>{result.rows.map(row=><tr key={row.id}>
            <td>{row.competence.slice(0,7).split("-").reverse().join("/")}</td>
            <td><strong>{row.employee_name||row.subject}</strong><small className="block-muted">{adjustmentKinds[row.kind]}{row.employee_name&&row.subject?` · ${row.subject}`:""}</small></td>
            <td>{valueLabel(row.previous_value,row.kind)}</td><td>{valueLabel(row.new_value,row.kind)}</td>
            <td>{row.actor_name||"Usuário sem registro"}</td>
            <td>{new Date(row.changed_at).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Sao_Paulo"})}</td>
          </tr>)}</tbody></table></div>
        {!result.rows.length&&<div className="table-empty">Nenhuma alteração nos filtros atuais.</div>}
        {(offset>0||result.more)&&<div className="rh-adjustment-actions"><button className="button secondary" disabled={!offset} onClick={()=>setOffset(value=>value-benefitHistoryPageSize)}>Anterior</button><button className="button secondary" disabled={!result.more} onClick={()=>setOffset(value=>value+benefitHistoryPageSize)}>Próxima</button></div>}
      </>}
  </section>;
}
