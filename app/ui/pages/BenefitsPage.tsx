"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Boxes, UtensilsCrossed, CalendarDays, CarFront, Check, FileSpreadsheet, HeartPulse, Pencil, Plus, RefreshCw, Search, Stethoscope, Upload, X } from "lucide-react";
import type { AggregationBaseRecord, AggregationMonthlyRecord } from "../../../src/types";
import { formatCpf } from "../../../src/utils/cpf";
import { formatMoney } from "../../../src/utils/money";
import { changeAggregationClosing, exportAggregationPaymentExcel, listAggregationBase, listAggregationClosings, loadAggregationDraft, loadApprovedAggregation, saveAggregationBase, saveAggregationMaintenance, syncAggregationMonth, syncFleetMaintenance, useFleetMaintenance, upsertAggregationBase, type AggregationClosing } from "../../../src/services/benefit-aggregation";
import { readExcel } from "../../../src/services/excel";
import { normalizeText } from "../../../src/utils/text";
import { ConfirmationModal, MetricCard, StatusBadge } from "../components/Common";
import { currentMonth, MonthPicker } from "../components/MonthPicker";
import { PayrollMonthPicker } from "../components/PayrollMonthPicker";
import { useApp } from "../state/AppContext";
import { BenefitVehiclesTab } from "./BenefitVehiclesTab";
import { PlanBenefitModule } from "./PlanBenefitModule";
import { MealBenefitModule } from "./MealBenefitModule";
import { KmBenefitModule } from "./KmBenefitModule";
import { AggregationSyncNotice } from "../components/AggregationSyncNotice";
import { FleetSyncNotice } from "../components/FleetSyncNotice";
import { AggregationMaintenanceDialog, type AggregationMaintenanceDialogRequest } from "./AggregationMaintenanceDialog";
import { AggregationClosingPanel } from "./AggregationClosingPanel";
import "./fleet-maintenance.css";

type BenefitTool="aggregation"|"meal"|"health"|"dental"|"km";
export type BenefitsShortcut = Exclude<BenefitTool,"meal"|"km">;
type AggregationTab="base"|"monthly"|"vehicles";
type BaseDraft={id?:string;employeeName:string;cpf:string;company:string;city:string;bank:string;baseValue:string;notes:string;activeMode:"QUARK"|"ATIVO"|"DESLIGADO";sourceLabel?:string};

const emptyDraft:BaseDraft={employeeName:"",cpf:"",company:"",city:"",bank:"MENTORE",baseValue:"",notes:"",activeMode:"QUARK"};
const hasPaymentDifference=(item:AggregationMonthlyRecord)=>Math.abs(item.baseValue-item.amountDue)>0.005;

export function BenefitsPage({onImport,shortcut,reviewMonth,reviewRequest=0,active=true}:{onImport?:()=>void;shortcut?:BenefitsShortcut;reviewMonth?:string;reviewRequest?:number;active?:boolean}={}){
  const[selection,setSelection]=useState<{tool:BenefitTool;request:number}>({tool:shortcut??"aggregation",request:reviewRequest});
  const[mealVisited,setMealVisited]=useState(false);
  const[kmVisited,setKmVisited]=useState(false);
  const tool=selection.request===reviewRequest?selection.tool:shortcut??selection.tool;
  const setTool=(next:BenefitTool)=>{
    setSelection({tool:next,request:reviewRequest});
    if(next==="meal")setMealVisited(true);
    if(next==="km")setKmVisited(true);
  };
  const isPlan=tool==="health"||tool==="dental";
  return <div className="stack-gap">
    <div className="page-heading compact"><div><h2>Benefícios</h2><p>Cadastros, fechamentos e conferências dos benefícios.</p></div>{isPlan&&<PayrollMonthPicker/>}</div>
    <div className="benefit-module-tabs">
      <button className={tool==="aggregation"?"active":""} aria-pressed={tool==="aggregation"} onClick={()=>setTool("aggregation")}><Boxes size={18}/><span><strong>Agregamento</strong><small>Base, ocorrências e fechamento mensal</small></span></button>
      <button className={tool==="meal"?"active":""} aria-pressed={tool==="meal"} onClick={()=>setTool("meal")}><UtensilsCrossed size={18}/><span><strong>Vale Alimentação</strong><small>Ocorrências por período e histórico</small></span></button>
      <button className={tool==="health"?"active":""} aria-pressed={tool==="health"} onClick={()=>setTool("health")}><HeartPulse size={18}/><span><strong>Plano de Saúde</strong><small>Conferência com a folha importada</small></span></button>
      <button className={tool==="dental"?"active":""} aria-pressed={tool==="dental"} onClick={()=>setTool("dental")}><Stethoscope size={18}/><span><strong>Plano Odontológico</strong><small>Conferência com a folha importada</small></span></button>
      <button className={tool==="km"?"active":""} aria-pressed={tool==="km"} onClick={()=>setTool("km")}><CarFront size={18}/><span><strong>KM</strong><small>Rotas e pagamento semanal</small></span></button>
    </div>
    {tool==="aggregation"&&<AggregationModule key={reviewRequest} active={active} review={shortcut==="aggregation"} initialMonth={reviewMonth}/>}
    {mealVisited&&<div hidden={tool!=="meal"}><MealBenefitModule active={active&&tool==="meal"}/></div>}
    {kmVisited&&<div hidden={tool!=="km"}><KmBenefitModule/></div>}
    {isPlan&&<PlanBenefitModule key={`${tool}:${reviewRequest}`} kind={tool} onImport={onImport} initialMonthly={shortcut===tool}/>}
  </div>;
}

function AggregationModule({review,initialMonth,active}:{review:boolean;initialMonth?:string;active:boolean}){
  const app=useApp();
  const[tab,setTab]=useState<AggregationTab>(review?"monthly":"base");
  const[base,setBase]=useState<AggregationBaseRecord[]>([]);
  const[monthlyResult,setMonthlyResult]=useState<{
    month:string;rows:AggregationMonthlyRecord[];signature:string|null;versions:AggregationClosing[]|null;
    sources?:Awaited<ReturnType<typeof loadApprovedAggregation>>["sources"];
  }|null>(null);
  const[monthlyError,setMonthlyError]=useState("");
  const monthlyRequest=useRef(0);
  const[loading,setLoading]=useState(true);
  const[syncing,setSyncing]=useState(false);
  const[fleetSyncing,setFleetSyncing]=useState(false);
  const[fleetConfigured,setFleetConfigured]=useState(false);
  const[importing,setImporting]=useState(false);
  const[exporting,setExporting]=useState(false);
  const[differenceOnly,setDifferenceOnly]=useState(review);
  const[query,setQuery]=useState("");
  const[company,setCompany]=useState("TODAS");
  const[city,setCity]=useState("TODAS");
  const[competence,setCompetence]=useState(()=>initialMonth??currentMonth());
  const[editing,setEditing]=useState<BaseDraft|null>(null);
  const[syncRevision,setSyncRevision]=useState(0);
  const[closingAction,setClosingAction]=useState<"approve"|"reopen"|null>(null);
  const[closingBusy,setClosingBusy]=useState(false);
  const monthlyView=monthlyResult?.month===competence?monthlyResult:null;
  const monthly=monthlyView?.rows??[];
  const approved=monthlyView?.versions?.find(version=>!version.reopened_at);
  const workInProgress=syncing||fleetSyncing||closingBusy;

  const reloadBase=async()=>{setLoading(true);try{setBase(await listAggregationBase())}catch(e){app.toast("error","Não foi possível carregar a base de Agregamento",e instanceof Error?e.message:undefined)}finally{setLoading(false)}};
  const reloadMonthly=async()=>{
    const request=++monthlyRequest.current;
    try {
      const versions=await listAggregationClosings(competence);
      const official=versions?.find(version=>!version.reopened_at);
      const result=official
        ? {...await loadApprovedAggregation(competence,official.id),signature:null}
        : await loadAggregationDraft(competence);
      if(request===monthlyRequest.current){setMonthlyResult({month:competence,...result,versions});setMonthlyError("");}
    }catch(error){
      if(request===monthlyRequest.current){setMonthlyResult(null);setMonthlyError(error instanceof Error?error.message:"Não foi possível carregar o fechamento mensal.");}
    }
  };
  useEffect(()=>{void reloadBase()},[]);
  useEffect(()=>{
    if(tab==="monthly")void reloadMonthly();
    return()=>{monthlyRequest.current++;};
  },[tab,competence]);
  const recordsForFilters=tab==="monthly"?[...base,...monthly]:base;
  const companies=[...new Set(recordsForFilters.map(item=>item.company).filter(Boolean))].sort();
  const cities=[...new Set(recordsForFilters.map(item=>item.city).filter(Boolean))].sort();
  const filtered=useMemo(()=>base.filter(item=>{
    const q=query.trim().toLocaleLowerCase("pt-BR"); const digits=query.replace(/\D/g,"");
    return (company==="TODAS"||item.company===company)&&(city==="TODAS"||item.city===city)&&(!q||item.employeeName.toLocaleLowerCase("pt-BR").includes(q)||(digits&&item.cpf.includes(digits)));
  }),[base,query,company,city]);
  const monthlyScope=useMemo(()=>monthly.filter(item=>item.competence===competence&&(company==="TODAS"||item.company===company)&&(city==="TODAS"||item.city===city)),[monthly,competence,company,city]);
  const filteredMonthlyBase=useMemo(()=>monthlyScope.filter(item=>{
    const q=query.trim().toLocaleLowerCase("pt-BR"); const digits=query.replace(/\D/g,"");
    return !q||item.employeeName.toLocaleLowerCase("pt-BR").includes(q)||(digits&&item.cpf.includes(digits));
  }),[monthlyScope,query]);
  const differenceCount=useMemo(()=>monthlyScope.filter(hasPaymentDifference).length,[monthlyScope]);
  const effectiveDifferenceOnly=differenceOnly&&differenceCount>0;
  const filteredMonthly=useMemo(()=>effectiveDifferenceOnly?filteredMonthlyBase.filter(hasPaymentDifference):filteredMonthlyBase,[filteredMonthlyBase,effectiveDifferenceOnly]);
  const filteredBaseTotal=useMemo(()=>monthlyScope.reduce((sum,item)=>sum+item.baseValue,0),[monthlyScope]);
  const filteredAmountDue=useMemo(()=>monthlyScope.reduce((sum,item)=>sum+item.amountDue,0),[monthlyScope]);
  const monthlyCompanies=useMemo(()=>new Set(monthlyScope.map(item=>item.company).filter(Boolean)).size,[monthlyScope]);
  const filterScopeLabel=company!=="TODAS"&&city!=="TODAS"?company+" · "+city:company!=="TODAS"?company:city!=="TODAS"?city:"competência completa";

  const startEdit=(item?:AggregationBaseRecord)=>setEditing(item?{
    id:item.id,employeeName:item.employeeName,cpf:item.cpf,company:item.company,city:item.city,bank:item.bank,
    baseValue:item.baseValue.toFixed(2).replace(".",","),notes:item.notes,sourceLabel:item.sourceLabel,
    activeMode:item.activeOverride===true?"ATIVO":item.activeOverride===false?"DESLIGADO":"QUARK"
  }:{...emptyDraft});

  const save=async()=>{
    if(!editing)return;
    const cpf=editing.cpf.replace(/\D/g,""); const value=Number(editing.baseValue.replace(".","").replace(",","."));
    if(cpf.length!==11||!editing.employeeName.trim()||!editing.company.trim()||!editing.city.trim()||!Number.isFinite(value)){app.toast("warning","Confira os dados","Nome, CPF, empresa, cidade e valor base são obrigatórios.");return}
    try{
      await saveAggregationBase({id:editing.id,employeeName:editing.employeeName,cpf,company:editing.company,city:editing.city,bank:editing.bank,baseValue:value,notes:editing.notes,
        sourceLabel:editing.sourceLabel,source:editing.id?undefined:"MANUAL",activeOverride:editing.activeMode==="QUARK"?null:editing.activeMode==="ATIVO"});
      setEditing(null);await reloadBase();app.toast("success",editing.id?"Agregado atualizado":"Novo agregado cadastrado");
    }catch(e){app.toast("error","Não foi possível salvar o agregado",e instanceof Error?e.message:undefined)}
  };
  const importBase=async(file:File)=>{
    setImporting(true);
    try{
      const workbook=await readExcel(file);
      const sheet=workbook.sheets.find(item=>item.normalizedHeaders.includes("CPF")&&item.normalizedHeaders.some(h=>h.includes("COLABORADOR")))??workbook.sheets[0];
      if(!sheet)throw new Error("Nenhuma aba válida foi encontrada.");
      const find=(aliases:string[])=>sheet.normalizedHeaders.findIndex(header=>aliases.some(alias=>header.includes(alias)));
      const companyIndex=find(["EMPRESA CIDADE","EMPRESA"]);
      const nameIndex=find(["COLABORADOR DEPENDENTE","COLABORADOR","FUNCIONARIO","NOME"]);
      const cpfIndex=find(["CPF"]);
      const bankIndex=find(["BANCO"]);
      const valueIndex=find(["R BASE","VALOR BASE","BASE"]);
      const notesIndex=find(["OBSERVACOES","OBSERVACAO"]);
      if(nameIndex<0||cpfIndex<0||valueIndex<0)throw new Error("O arquivo precisa ter Colaborador, CPF e R$ Base.");
      const parsePlace=(raw:unknown)=>{
        const original=String(raw??"").trim(); const normalized=normalizeText(original);
        const companyName=normalized.startsWith("VNA")?"VNA":normalized.startsWith("DMV")?"DMV":normalized.startsWith("RDT")?"RDT":normalized.split(" ")[0]||"";
        const cityName=normalized.includes("MOSSORO")?"MOSSORÓ":normalized.includes("FORT")?"FORTALEZA":normalized.includes("REC")?"RECIFE":normalized.includes("NATAL")?"NATAL":normalized.replace(companyName,"").trim();
        return {sourceLabel:original,company:companyName,city:cityName};
      };
      const records=sheet.rows.map(row=>{
        const place=parsePlace(row[companyIndex]);
        const cpf=String(row[cpfIndex]??"").replace(/\D/g,"").padStart(11,"0");
        const rawValue=String(row[valueIndex]??"0").trim().replace(/\./g,"").replace(",",".");
        return {sourceLabel:place.sourceLabel,company:place.company,city:place.city,employeeName:String(row[nameIndex]??"").trim().toUpperCase(),cpf,bank:bankIndex>=0?String(row[bankIndex]??"").trim().toUpperCase():"",baseValue:Number(rawValue)||0,notes:notesIndex>=0?String(row[notesIndex]??"").trim():""};
      }).filter(row=>row.employeeName&&row.cpf.length===11);
      if(!records.length)throw new Error("Nenhum registro válido foi encontrado no arquivo.");
      await upsertAggregationBase(records);await reloadBase();
      app.addAudit({operation:"Importou base de Agregamento",module:"Benefícios",result:`${records.length} CPF(s) importados/atualizados`,status:"SUCESSO",fileName:file.name,processedCount:records.length});
      app.toast("success","Base de Agregamento atualizada",`${records.length} registro(s) importado(s) do arquivo.`);
    }catch(e){app.toast("error","Não foi possível importar a base",e instanceof Error?e.message:undefined)}
    finally{setImporting(false)}
  };

  const sync=async(retryFrom?:string)=>{
    setSyncing(true);
    const warnings:string[]=[];
    try{
      let result:Awaited<ReturnType<typeof syncAggregationMonth>>|undefined;
      try{result=await syncAggregationMonth(competence,retryFrom);}
      catch(error){app.toast("error","Não foi possível consultar o QuarkRH",error instanceof Error?error.message:undefined);}
      if(fleetConfigured){
        try{
          const fleet=await syncFleetMaintenance(competence);
          if(fleet.warning)warnings.push(fleet.warning);
          if(!result)app.toast(fleet.warning?"warning":"success","Frota consultada",fleet.warning??`${fleet.rows} cadastro(s) atualizado(s).`);
        }catch(error){
          app.toast("error","Não foi possível atualizar pela Frota",error instanceof Error?error.message:undefined);
        }
      }
      await reloadMonthly();
      if(!result)return;
      const warning=[...(result.warnings??[]),...warnings].join(" ");
      if(result.partial){
        app.addAudit({operation:"Consulta parcial de Agregamento",module:"Benefícios",result:`${competence} · ${result.pendingUnits??0} unidade(s) pendente(s)`,status:"AVISO"});
        app.toast("warning","QuarkRH com consulta parcial","As ocorrências da última apuração disponível foram preservadas.");
        return;
      }
      app.addAudit({operation:"Atualizou Agregamento mensal",module:"Benefícios",result:`${competence}: ${result.rows??0} colaboradores · ${result.faltas??0} faltas · ${result.atestados??0} atestados · ${result.ferias??0} férias`,status:warning?"AVISO":"SUCESSO",processedCount:result.rows});
      if(warning)app.toast("warning","Agregamento atualizado com ressalvas",warning);
      else app.toast("success","Agregamento atualizado pelo QuarkRH",`${result.rows??0} colaborador(es) · faltas, atestados e férias atualizados.`);
    }finally{setSyncing(false);setSyncRevision(value=>value+1)}
  };
  const syncFleet=async()=>{
    setFleetSyncing(true);
    try{
      const result=await syncFleetMaintenance(competence);
      await reloadMonthly();
      app.addAudit({operation:"Atualizou manutenção pela Frota",module:"Benefícios",result:`${competence}: ${result.rows} cadastro(s) · ${result.manual_preserved} ajuste(s) manual(is) preservado(s)`,status:result.warning?"AVISO":"SUCESSO",processedCount:result.rows});
      app.toast(result.warning?"warning":"success","Dias da Frota atualizados",result.warning??`${result.rows} cadastro(s) atualizado(s). Ajustes manuais preservados.`);
    }catch(e){app.toast("error","Não foi possível atualizar pela Frota",e instanceof Error?e.message:undefined)}
    finally{setFleetSyncing(false);setSyncRevision(value=>value+1)}
  };
  const exportPayment=async()=>{
    setExporting(true);
    try{
      await exportAggregationPaymentExcel(filteredMonthlyBase,competence,approved?.revision);
      app.addAudit({operation:"Exportou relatório de pagamento do Agregamento",module:"Benefícios",result:`${competence}: ${filteredMonthlyBase.length} pagamento(s) exportado(s) em XLSX`,status:"SUCESSO",processedCount:filteredMonthlyBase.length});
      app.toast("success","Relatório de pagamento criado",`${filteredMonthlyBase.length} registro(s) separados por empresa.`);
    }catch(e){app.toast("error","Não foi possível criar o relatório",e instanceof Error?e.message:undefined)}
    finally{setExporting(false)}
  };
  const exportApproved=async(version:AggregationClosing)=>{
    setExporting(true);
    try{
      const {rows}=await loadApprovedAggregation(competence,version.id);
      await exportAggregationPaymentExcel(rows,competence,version.revision);
      app.addAudit({operation:"Exportou fechamento aprovado",module:"Benefícios",result:`${competence} · Agregamento · versão ${version.revision}`,status:"SUCESSO",processedCount:rows.length});
    }catch(error){app.toast("error","Não foi possível exportar o fechamento",error instanceof Error?error.message:undefined);}
    finally{setExporting(false);}
  };
  const saveClosing=async()=>{
    const change=closingAction==="approve"&&monthlyView?.signature?{signature:monthlyView.signature}
      :closingAction==="reopen"&&approved?{reopenId:approved.id}:null;
    if(!change||closingBusy)return;
    setClosingAction(null);
    setClosingBusy(true);
    try{
      await changeAggregationClosing(competence,change);
      await reloadMonthly();
      app.toast("success","reopenId" in change?"Fechamento reaberto":"Fechamento aprovado");
    }catch(error){
      app.toast("error","Não foi possível salvar o fechamento",error instanceof Error?error.message:undefined);
      await reloadMonthly();
    }finally{setClosingBusy(false);}
  };

  const activeCount=base.filter(item=>(item.activeOverride===null?item.employeeStatus==="ATIVO":item.activeOverride)).length;
  const totalBase=base.reduce((sum,item)=>sum+item.baseValue,0);
  return <div className="stack-gap">
    <div className="tabs benefit-inner-tabs">
      <button className={tab==="base"?"active":""} onClick={()=>setTab("base")}>Base de dados</button>
      <button className={tab==="monthly"?"active":""} onClick={()=>setTab("monthly")}>Agregamentos mensal</button>
      <button className={tab==="vehicles"?"active":""} onClick={()=>setTab("vehicles")}>Veículos</button>
    </div>
    {tab==="monthly"&&<><AggregationSyncNotice key={competence} competence={competence} refresh={syncRevision} disabled={workInProgress||Boolean(approved)}
      onRetry={id=>void sync(id)}/><FleetSyncNotice competence={competence} refresh={syncRevision} onConfigured={setFleetConfigured}/></>}
    {tab==="monthly"&&monthlyView&&<AggregationClosingPanel versions={monthlyView.versions} sources={monthlyView.sources}
      busy={workInProgress||exporting} canApprove={Boolean(monthlyView.signature&&monthlyView.versions&&monthly.length)}
      onApprove={()=>setClosingAction("approve")} onReopen={()=>setClosingAction("reopen")} onExport={version=>void exportApproved(version)}/>}
    {tab==="vehicles"?<BenefitVehiclesTab base={base}/>:<>
    {tab==="base"?<div className="metrics-grid">
      <MetricCard label="AGREGADOS" value={base.length} detail="CPFs cadastrados"/>
      <MetricCard label="ATIVOS" value={activeCount} detail="QuarkRH + ajustes manuais" tone="success"/>
      <MetricCard label="EMPRESAS" value={companies.length} detail="na base"/>
      <MetricCard label="VALOR BASE TOTAL" value={formatMoney(totalBase)} detail="cadastro atual"/>
    </div>:<div className="metrics-grid five">
      <MetricCard label="COLABORADORES" value={monthlyScope.length} detail={filterScopeLabel}/>
      <button type="button" className={`metric-card-v2 metric-card-button ${differenceCount>0?"danger":"success"} ${effectiveDifferenceOnly?"active":""}`} disabled={differenceCount===0} onClick={()=>setDifferenceOnly(value=>!value)}>
        <span>COM DIFERENÇA</span><strong>{differenceCount}</strong><small>{differenceCount===0?"Nenhuma diferença no filtro":effectiveDifferenceOnly?"Filtro ativo · clique para mostrar todos":"Clique para mostrar somente diferenças"}</small>
      </button>
      <MetricCard label="EMPRESAS" value={monthlyCompanies} detail={filterScopeLabel}/>
      <MetricCard label="VALOR BASE" value={formatMoney(filteredBaseTotal)} detail={filterScopeLabel}/>
      <MetricCard label="VALOR A RECEBER" value={formatMoney(filteredAmountDue)} detail={`montante · ${filterScopeLabel}`} tone={differenceCount>0?"warning":"success"}/>
    </div>}
    {editing&&<section className="surface aggregation-edit-card">
      <div className="section-header"><div><h3>{editing.id?"Editar agregado":"Adicionar novo agregado"}</h3><p>O CPF é usado para vincular este cadastro ao funcionário sincronizado do QuarkRH.</p></div><button className="icon-plain" onClick={()=>setEditing(null)}><X size={18}/></button></div>
      <div className="aggregation-form-grid">
        <label className="field"><span>Colaborador</span><input value={editing.employeeName} onChange={e=>setEditing({...editing,employeeName:e.target.value})}/></label>
        <label className="field"><span>CPF</span><input disabled={Boolean(editing.id)} value={editing.cpf} onChange={e=>setEditing({...editing,cpf:e.target.value})}/></label>
        <label className="field"><span>Empresa</span><input value={editing.company} onChange={e=>setEditing({...editing,company:e.target.value})}/></label>
        <label className="field"><span>Cidade</span><input value={editing.city} onChange={e=>setEditing({...editing,city:e.target.value})}/></label>
        <label className="field"><span>Banco</span><input value={editing.bank} onChange={e=>setEditing({...editing,bank:e.target.value})}/></label>
        <label className="field"><span>Valor base</span><input inputMode="decimal" value={editing.baseValue} onChange={e=>setEditing({...editing,baseValue:e.target.value})}/></label>
        <label className="field"><span>Status</span><select value={editing.activeMode} onChange={e=>setEditing({...editing,activeMode:e.target.value as BaseDraft["activeMode"]})}><option value="QUARK">Seguir QuarkRH</option><option value="ATIVO">Forçar ativo</option><option value="DESLIGADO">Forçar desligado</option></select></label>
        <label className="field aggregation-notes"><span>Observações</span><input value={editing.notes} onChange={e=>setEditing({...editing,notes:e.target.value})}/></label>
      </div>
      <div className="form-actions"><button className="button secondary" onClick={()=>setEditing(null)}>Cancelar</button><button className="button primary" onClick={()=>void save()}><Check size={16}/> Salvar</button></div>
    </section>}
    <section className="surface table-surface">
      <div className={`aggregation-toolbar${tab==="monthly"?" aggregation-toolbar-monthly":""}`}>
        <div className="search-box"><Search size={16}/><input aria-label="Pesquisar colaborador ou CPF" placeholder="Pesquisar colaborador ou CPF" value={query} onChange={e=>setQuery(e.target.value)}/></div>
        <select aria-label="Empresa" value={company} onChange={e=>{setCompany(e.target.value);setDifferenceOnly(false)}}><option value="TODAS">Todas as empresas</option>{companies.map(item=><option key={item}>{item}</option>)}</select>
        <select aria-label="Cidade" value={city} onChange={e=>{setCity(e.target.value);setDifferenceOnly(false)}}><option value="TODAS">Todas as cidades</option>{cities.map(item=><option key={item}>{item}</option>)}</select>
        {tab==="base"?<div className="aggregation-base-actions"><label className={`button secondary ${importing?"disabled":""}`}><Upload size={16}/>{importing?"Importando...":"Importar / Atualizar base"}<input type="file" accept=".xls,.xlsx" disabled={importing} hidden onChange={e=>{const file=e.target.files?.[0];if(file)void importBase(file);e.currentTarget.value=""}}/></label><button className="button primary" onClick={()=>startEdit()}><Plus size={16}/> Adicionar novo agregado</button></div>:<div className="aggregation-monthly-actions">
          <MonthPicker label="Competência do Agregamento" value={competence} disabled={workInProgress||exporting}
            onChange={month=>{setMonthlyError("");setCompetence(month);setDifferenceOnly(false);}}/>
          <button className="button secondary" title="Exporta CPF e valor a receber por empresa." disabled={workInProgress||exporting||!filteredMonthlyBase.length} onClick={()=>void exportPayment()}><FileSpreadsheet size={16}/>{exporting?"Gerando...":"Relatório de pagamento"}</button>
          <button className="button secondary" disabled={workInProgress||Boolean(approved)||!fleetConfigured} onClick={()=>void syncFleet()}><CarFront className={fleetSyncing?"spin":""} size={16}/>{fleetSyncing?"Consultando Frota...":"Atualizar Frota"}</button>
          <button className="button primary" disabled={workInProgress||Boolean(approved)} onClick={()=>void sync()}><RefreshCw className={syncing?"spin":""} size={16}/>{syncing?"Consultando...":"Atualizar pelo QuarkRH"}</button>
        </div>}
      </div>
      {(query||company!=="TODAS"||city!=="TODAS"||effectiveDifferenceOnly)&&<div className="aggregation-filter-summary">
        <span>{tab==="base"?filtered.length:filteredMonthly.length} colaborador(es) nos filtros</span>
        <button className="button secondary" onClick={()=>{setQuery("");setCompany("TODAS");setCity("TODAS");setDifferenceOnly(false);}}>Limpar filtros</button>
      </div>}
      {tab==="base"?<BaseTable rows={filtered} loading={loading} maskCpf={app.settings.maskCpf} onEdit={startEdit}/>:monthlyView?
        <MonthlyTable key={`${competence}:${syncRevision}`} rows={filteredMonthly} maskCpf={app.settings.maskCpf} differenceOnly={effectiveDifferenceOnly} syncing={workInProgress} approved={Boolean(approved)} onSaved={reloadMonthly} active={active}/>:
        <div className="table-empty" role={monthlyError?"alert":"status"}>{monthlyError||"Carregando apuração do mês…"}
          {monthlyError&&<button className="button secondary" onClick={()=>void reloadMonthly()}>Recarregar apuração</button>}
        </div>}
    </section>
    <ConfirmationModal open={closingAction!==null} title={closingAction==="reopen"?"Reabrir fechamento do Agregamento?":"Aprovar fechamento do Agregamento?"}
      description={closingAction==="reopen"?"A apuração volta à revisão. O Excel da versão aprovada continua disponível no histórico."
        :`A versão vai guardar os ${monthly.length} pagamentos da competência inteira. Revise as ocorrências e as fontes antes de confirmar.`}
      confirmLabel={closingAction==="reopen"?"Confirmar reabertura":"Confirmar aprovação"} onClose={()=>setClosingAction(null)} onConfirm={()=>void saveClosing()}/>
    {tab==="monthly"&&<div className="inline-warning aggregation-rule"><CalendarDays/><span><strong>Regra de cálculo</strong> Divisor fixo de 30 dias. Faltas, atestados, férias e manutenção de veículo são somados; até 3 dias não há desconto. A partir de 4 dias, todos os dias acumulados são descontados. Admissões e desligamentos continuam proporcionais ao período trabalhado.</span></div>}
    </>}
  </div>;
}
function BaseTable({rows,loading,maskCpf,onEdit}:{rows:AggregationBaseRecord[];loading:boolean;maskCpf:boolean;onEdit:(item:AggregationBaseRecord)=>void}){
  if(loading)return <div className="table-empty">Carregando base de Agregamento...</div>;
  return <div className="table-scroll"><table className="data-table aggregation-table"><thead><tr><th>Colaborador</th><th>CPF</th><th>Empresa</th><th>Cidade</th><th>Banco</th><th className="right">Valor base</th><th>Status</th><th>Observações</th><th>Ações</th></tr></thead><tbody>
    {rows.map(item=>{const active=item.activeOverride===null?item.employeeStatus==="ATIVO":item.activeOverride;return <tr key={item.id}><td><strong>{item.employeeName}</strong><small>{item.sourceLabel}</small></td><td className="mono">{formatCpf(item.cpf,maskCpf)}</td><td>{item.company}</td><td>{item.city}</td><td>{item.bank||"—"}</td><td className="right">{formatMoney(item.baseValue)}</td><td><StatusBadge status={active?"ATIVO":"DESLIGADO"}/>{item.activeOverride!==null&&<small className="manual-override">ajuste manual</small>}</td><td className="aggregation-notes-cell">{item.notes||"—"}</td><td><button className="icon-plain" title="Editar agregado" onClick={()=>onEdit(item)}><Pencil size={16}/></button></td></tr>})}
  </tbody></table>{!rows.length&&<div className="table-empty">Nenhum agregado corresponde aos filtros aplicados.</div>}</div>;
}

function MonthlyTable({ rows, maskCpf, differenceOnly, syncing, approved, onSaved, active }: {
  rows: AggregationMonthlyRecord[];
  maskCpf: boolean;
  differenceOnly: boolean;
  syncing: boolean;
  approved: boolean;
  onSaved: () => Promise<void>;
  active: boolean;
}) {
  const app = useApp();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [dialog, setDialog] = useState<AggregationMaintenanceDialogRequest | null>(null);
  const [usingFleet, setUsingFleet] = useState(false);
  const editingDisabled = syncing || usingFleet || approved;

  function clearDraft(id: string) {
    setDrafts(current => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  function requestAdjustment(item: AggregationMonthlyRecord, force = false) {
    if (editingDisabled || dialog) return;
    const raw = drafts[item.id] ?? String(item.maintenanceVehicleDays);
    const days = Number(raw);
    if (!raw.trim() || (days === item.maintenanceVehicleDays && !force)) {
      clearDraft(item.id);
      return;
    }
    if (!Number.isInteger(days) || days < 0 || days > 30) {
      clearDraft(item.id);
      app.toast("warning", "Confira os dias de manutenção", "Informe um número inteiro entre 0 e 30.");
      return;
    }
    setDialog({ kind: "confirm", item, days });
  }

  async function confirmAdjustment(item: AggregationMonthlyRecord, days: number) {
    await saveAggregationMaintenance(item.competence, item.aggregationId, days);
    await onSaved();
    app.toast("success", "Ajuste manual registrado", `${item.employeeName} · ${days} dia(s)`);
  }

  async function useAutomatic(item: AggregationMonthlyRecord) {
    if (editingDisabled || dialog) return;
    setUsingFleet(true);
    try {
      await useFleetMaintenance(item.competence, item.aggregationId);
      await onSaved();
      clearDraft(item.id);
      app.toast("success", "Dias automáticos da Frota selecionados", item.employeeName);
    } catch (caught) {
      app.toast("error", "Não foi possível usar os dias da Frota", caught instanceof Error ? caught.message : undefined);
    } finally {
      setUsingFleet(false);
    }
  }

  return <>
    <div className="table-scroll aggregation-monthly-scroll">
      <table className="data-table aggregation-table monthly" role="table" aria-label="Apuração mensal do Agregamento">
        <thead><tr><th>Data</th><th>Colaborador</th><th>CPF</th><th className="right">Valor base</th><th className="center">Faltas</th><th className="center">Atestados</th><th className="center">Férias</th><th className="center">Manutenção de veículo</th><th className="right">Valor a receber</th><th>Situação</th></tr></thead>
        <tbody role="rowgroup">{rows.map(item => <tr role="row" className={hasPaymentDifference(item) ? "row-warning" : undefined} key={item.id}>
          <td role="cell" data-label="Competência">{item.competence.split("-").reverse().join("/")}</td>
          <td role="cell" className="aggregation-person"><strong>{item.employeeName}</strong><small>{[item.company,item.city].filter(Boolean).join(" · ")}</small></td>
          <td role="cell" data-label="CPF" className="mono">{formatCpf(item.cpf, maskCpf)}</td>
          <td role="cell" data-label="Valor base" className="right">{formatMoney(item.baseValue)}</td>
          <td role="cell" data-label="Faltas" className="center">{item.absenceDays}</td>
          <td role="cell" data-label="Atestados" className="center">{item.medicalDays}</td>
          <td role="cell" data-label="Férias" className="center">{item.vacationDays}</td>
          <td role="cell" data-label="Manutenção de veículo" className="center aggregation-maintenance">
            <div className="fleet-maintenance-cell">
              {approved?<strong>{item.maintenanceVehicleDays} dia(s)</strong>:<input className="maintenance-days-input" type="number" min={0} max={30} step={1}
                aria-label={`Manutenção de veículo de ${item.employeeName}`} disabled={editingDisabled}
                value={drafts[item.id] ?? String(item.maintenanceVehicleDays)}
                onChange={event => setDrafts(current => ({ ...current, [item.id]: event.target.value }))}
                onBlur={() => requestAdjustment(item)}
                onKeyDown={event => {
                  if (event.key === "Enter") { event.preventDefault(); requestAdjustment(item); }
                  if (event.key === "Escape") clearDraft(item.id);
                }} />}
              <div className="fleet-maintenance-details">
                <div className="fleet-maintenance-source">
                  <span className={`status-badge ${item.maintenanceIsManual?"warning":item.fleetMaintenanceDays!=null?"success":item.employeeId?"neutral":"warning"}`}
                    title={item.fleetSyncedAt?`Frota consultada em ${new Date(item.fleetSyncedAt).toLocaleString("pt-BR")}`:undefined}>
                    {item.maintenanceIsManual?"Manual":item.fleetMaintenanceDays!=null?"Frota":item.employeeId?"Sem ajuste":"Vínculo pendente"}
                  </span>
                  {item.maintenanceIsManual&&item.fleetMaintenanceDays!=null&&<small>Frota · {item.fleetMaintenanceDays} dia(s)</small>}
                </div>
                <div className="fleet-maintenance-actions">
                  {!approved && item.maintenanceIsManual && item.fleetMaintenanceDays != null
                    ? <button type="button" className="fleet-maintenance-action" disabled={editingDisabled} onClick={() => void useAutomatic(item)}>Usar Frota</button>
                    : !approved && !item.maintenanceIsManual && <button type="button" className="fleet-maintenance-action" disabled={editingDisabled} onClick={() => requestAdjustment(item, true)}>Fixar manualmente</button>}
                  <button type="button" className="fleet-maintenance-action" disabled={syncing||usingFleet}
                    aria-label={`Histórico de manutenção de ${item.employeeName}`}
                    onClick={() => { if (!dialog) setDialog({ kind: "history", item }); }}>Histórico</button>
                </div>
              </div>
            </div>
          </td>
          <td role="cell" data-label="Valor a receber" className="right aggregation-payment"><strong>{formatMoney(item.amountDue)}</strong><small>{item.payableDays} dia(s) pagos</small></td>
          <td role="cell" data-label="Situação"><StatusBadge status={item.employmentStatus === "NAO_LOCALIZADO" ? "NÃO LOCALIZADO" : item.employmentStatus} /></td>
        </tr>)}</tbody>
      </table>
      {!rows.length && <div className="table-empty">{differenceOnly ? "Nenhum colaborador com diferença entre Valor base e Valor a receber nos filtros atuais." : "Nenhum fechamento salvo para esta competência. Clique em “Atualizar pelo QuarkRH”."}</div>}
    </div>
    {active && dialog && <AggregationMaintenanceDialog request={dialog} onConfirm={confirmAdjustment} onClose={() => {
      if (dialog.kind === "confirm") clearDraft(dialog.item.id);
      setDialog(null);
    }} />}
  </>;
}
