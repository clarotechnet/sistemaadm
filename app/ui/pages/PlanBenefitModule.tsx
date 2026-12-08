"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { currentMonth, MonthPicker } from "../components/MonthPicker";
import { Download, History, Pencil, Plus, Search, Trash2, Upload, X } from "lucide-react";
import type { ComparisonKind } from "../../../src/modules/comparisons/processor";
import { isPlanCoparticipationOnly, parsePlanBase, parsePlanCoparticipation, parsePlanInvoice, parsePlanValue, planBaseAtMonth, planBaseLocation, planCoparticipationsAtMonth, type PlanBaseInput, type PlanBaseStatus, type PlanBaseVersion } from "../../../src/modules/benefits/plan-base";
import { listPlanBase, savePlanBase, savePlanCoparticipation } from "../../../src/services/benefit-plan-base";
import { exportPlanBaseExcel } from "../../../src/services/benefit-plan-export";
import { listEmployees } from "../../../src/services/employee-documents";
import { readExcel } from "../../../src/services/excel";
import type { Employee } from "../../../src/types";
import { formatCpf, normalizeCpf } from "../../../src/utils/cpf";
import { formatMoney } from "../../../src/utils/money";
import { normalizeHeader } from "../../../src/utils/text";
import { ConfirmationModal, MetricCard } from "../components/Common";
import { MultiSelectFilter } from "../components/MultiSelectFilter";
import { useApp } from "../state/AppContext";
import { PlanComparison } from "./PlanComparison";
import "./plan-benefit.css";

type Draft = Omit<PlanBaseInput,"value"> & {value:string;invoice:string;coparticipation:string;coparticipationMonth:string;effectiveFrom:string};
type EmployeeLocation = Pick<Employee,"city"|"externalUnitName">;
const emptyDraft=(month:string):Draft=>({cpf:"",name:"",company:"",city:"",department:"",plan:"",value:"",invoice:"",coparticipation:"",coparticipationMonth:month,status:"ATIVO",notes:"",metadata:{},effectiveFrom:month});
const labelStatus=(status:PlanBaseStatus)=>status==="PENDENTE"?"PENDENTE RH":status;
const emptyVersions:PlanBaseVersion[]=[];
const invoiceText=(value:unknown)=>{
  try { const amount=parsePlanInvoice(value);return amount===null?"":amount.toFixed(2).replace(".",","); }
  catch { return String(value??""); }
};
const invoiceLabel=(value:unknown)=>{
  try { return formatMoney(parsePlanInvoice(value)); }
  catch { return "Conferir fatura"; }
};
const copartLabel=(value:unknown)=>{
  try { return formatMoney(parsePlanCoparticipation(value)); }
  catch { return "Conferir coparticipação"; }
};
const filterOptions=(labels:Iterable<string>,missing:string)=>{
  const options=new Map<string,string>();
  for(const value of labels){const label=value.trim();const key=normalizeHeader(label);if(!options.has(key))options.set(key,label||missing);}
  return [...options].map(([value,label])=>({value,label})).sort((a,b)=>a.label.localeCompare(b.label,"pt-BR"));
};

export function PlanBenefitModule({kind,onImport,initialMonthly=false}:{kind:ComparisonKind;onImport?:()=>void;initialMonthly?:boolean}) {
  const app=useApp(),{toast}=app;
  const [tab,setTab]=useState<"base"|"monthly">(initialMonthly?"monthly":"base");
  const [month,setMonth]=useState(currentMonth),[query,setQuery]=useState(""),[status,setStatus]=useState("TODOS"),[history,setHistory]=useState(false);
  const scopeKey=history?"history":month;
  const [baseResult,setBaseResult]=useState<{key:string;versions:PlanBaseVersion[];error:string}|null>(null);
  const [optionVersions,setOptionVersions]=useState<PlanBaseVersion[]>([]);
  const baseRequest=useRef(0);
  const versions=baseResult?.key===scopeKey?baseResult.versions:emptyVersions;
  const error=baseResult?.key===scopeKey?baseResult.error:"";
  const loading=baseResult?.key!==scopeKey;
  const latest=app.planBases[kind],latestError=app.planBaseErrors[kind];
  const healthPlan=kind==="health";
  const [companies,setCompanies]=useState<string[]>([]);
  const [cities,setCities]=useState<string[]>([]),[departments,setDepartments]=useState<string[]>([]),[plans,setPlans]=useState<string[]>([]);
  const [employeeLocations,setEmployeeLocations]=useState<ReadonlyMap<string,EmployeeLocation>|null>(null);
  const [locationError,setLocationError]=useState(false),[locationAttempt,setLocationAttempt]=useState(0);
  const [draft,setDraft]=useState<Draft|null>(null),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false);
  const originalDraft=useRef<Draft|null>(null);
  const [copartDraft,setCopartDraft]=useState<{row:PlanBaseVersion;month:string;value:string}|null>(null),copartInput=useRef<HTMLInputElement>(null),copartOpen=copartDraft!==null;
  const [target,setTarget]=useState<PlanBaseVersion|null>(null),[preview,setPreview]=useState<{records:PlanBaseInput[];issues:string[];source:string}|null>(null);
  const refreshPlanBase=app.refreshPlanBase;
  const reload=useCallback(async(afterWrite=false)=>{
    if(tab==="monthly")return refreshPlanBase(kind,afterWrite);
    const request=++baseRequest.current;
    if(afterWrite)void refreshPlanBase(kind,true);
    try{
      const data=await listPlanBase(kind,undefined,history?null:{month});
      if(request===baseRequest.current){
        setBaseResult({key:scopeKey,versions:data,error:""});
        if(data.length)setOptionVersions(previous=>{
          const known=new Map(previous.map(row=>[row.cpf,row]));
          for(const row of data)if(!known.has(row.cpf))known.set(row.cpf,row);
          return [...known.values()];
        });
      }
    }catch(caught){
      if(request===baseRequest.current)setBaseResult({key:scopeKey,versions:[],error:caught instanceof Error?caught.message:"Falha ao carregar a base."});
    }
  },[tab,kind,history,month,scopeKey,refreshPlanBase]);
  useEffect(()=>{
    const timer=setTimeout(()=>void reload(),0);
    return()=>{clearTimeout(timer);baseRequest.current++;};
  },[reload]);
  useEffect(()=>{
    if(!healthPlan||tab!=="base"||employeeLocations)return;
    let active=true;
    void listEmployees().then(employees=>{
      if(!active)return;
      setEmployeeLocations(new Map(employees.map(({cpf,city,externalUnitName})=>[normalizeCpf(cpf),{city,externalUnitName}])));
      setLocationError(false);
    },()=>{if(active)setLocationError(true);});
    return()=>{active=false;};
  },[healthPlan,tab,employeeLocations,locationAttempt]);
  useEffect(()=>{if(copartOpen)copartInput.current?.focus();},[copartOpen]);
  const current=useMemo(()=>planBaseAtMonth(versions,month),[versions,month]);
  const coparts=useMemo(()=>new Map(planCoparticipationsAtMonth(versions,month).map(row=>[row.cpf,row.metadata.coparticipation])),[versions,month]);
  const locationsLoading=healthPlan&&employeeLocations===null&&!locationError;
  const filterVersions=useMemo(()=>[...versions,...(latest??[]),...optionVersions],[versions,latest,optionVersions]);
  const locations=useMemo(()=>new Map(filterVersions.map(row=>[row.id,planBaseLocation(row,healthPlan?employeeLocations?.get(row.cpf):undefined)])),[filterVersions,healthPlan,employeeLocations]);
  const locationsForFilters=[...locations.values()];
  const active=current.filter(row=>row.status==="ATIVO"),pending=current.filter(row=>row.status==="PENDENTE");
  const scope=history?versions:current;
  const text=query.trim().toLocaleLowerCase("pt-BR"),digits=query.replace(/\D/g,"");
  const visible=scope.map(row=>({row,location:locations.get(row.id)??planBaseLocation(row)})).filter(({row,location})=>{
    return (status==="TODOS"?(history||row.status!=="EXCLUIDO"):row.status===status)
      &&(!healthPlan||!companies.length||companies.includes(normalizeHeader(location.companyGroup)))
      &&(!cities.length||cities.includes(normalizeHeader(location.city)))
      &&(!departments.length||departments.includes(normalizeHeader(row.department)))
      &&(!plans.length||plans.includes(normalizeHeader(row.plan)))
      &&(!text||[row.name,location.company,location.city,row.plan,row.department,row.notes].some(value=>value.toLocaleLowerCase("pt-BR").includes(text))||Boolean(digits&&row.cpf.includes(digits)));
  });
  const filtered=Boolean(query||(healthPlan&&companies.length)||cities.length||departments.length||plans.length||status!=="TODOS");
  const state=kind==="health"?app.savedHealth:app.savedDental;
  const openEditor=(row:PlanBaseVersion)=>{
    setEditing(true);
    const next:Draft={...row,value:row.value===null?"":row.value.toFixed(2).replace(".",","),invoice:invoiceText(row.metadata.invoice),coparticipation:invoiceText(coparts.get(row.cpf)),coparticipationMonth:month,effectiveFrom:month};
    originalDraft.current=next;setDraft(next);
  };
  const openCopart=(row:PlanBaseVersion)=>{
    const period=history?String(row.metadata.coparticipationMonth??row.effectiveFrom):month;
    const value=planCoparticipationsAtMonth(versions,period).find(item=>item.cpf===row.cpf)?.metadata.coparticipation;
    setCopartDraft({row,month:period,value:invoiceText(value)});
  };
  const saveCopart=async()=>{
    if(!copartDraft)return;
    setBusy(true);
    try{
      const {row,month:period,value}=copartDraft;
      await savePlanCoparticipation(kind,row.cpf,period,value);
      await reload(true);setCopartDraft(null);
      app.addAudit({operation:"Atualizou coparticipação mensal",module:"Benefícios",result:`${kind} · ${period} · histórico preservado`,status:"SUCESSO"});
      toast("success","Coparticipação salva",`Detalhamento de ${period.split("-").reverse().join("/")} atualizado.`);
    }catch(e){toast("error","Não foi possível salvar a coparticipação",e instanceof Error?e.message:undefined);}finally{setBusy(false);}
  };
  const exportBase=async(template=false)=>{
    if(!template&&history)return;
    setBusy(true);
    try{
      const records=template?[]:visible.map(({row,location})=>({...row,company:location.company,city:location.city}));
      await exportPlanBaseExcel({kind,competence:month,records,versions,maskCpf:app.settings.maskCpf,template});
      if(!template)app.addAudit({operation:"Exportou base do plano para conferência da fatura",module:"Benefícios",result:`${kind} · ${month} · ${visible.length} cadastros nos filtros selecionados`,status:"SUCESSO"});
      toast("success",template?"Modelo baixado":"Base exportada",template?"Veja a aba Como importar para preencher e aplicar reajustes.":"O Excel inclui os cadastros filtrados, FATURA, OBS e a coparticipação da competência.");
    }catch(e){toast("error","Não foi possível exportar",e instanceof Error?e.message:undefined);}finally{setBusy(false);}
  };
  const save=async()=>{
    if(!draft)return;
    setBusy(true);
    try{
      const {invoice,coparticipation,coparticipationMonth,effectiveFrom,...fields}=draft;
      const metadata={...fields.metadata};delete metadata.coparticipationOnly;
      const record:PlanBaseInput={...fields,value:draft.status==="PENDENTE"?null:parsePlanValue(draft.value),metadata:{...metadata,invoice:parsePlanInvoice(invoice),coparticipation:parsePlanCoparticipation(coparticipation),coparticipationMonth}};
      const original=originalDraft.current;
      const baseFields=["cpf","name","company","city","department","plan","value","invoice","status","notes","effectiveFrom"] as const;
      const onlyCopart=Boolean(editing&&original&&!baseFields.some(key=>draft[key]!==original[key]));
      if(onlyCopart&&original&&coparticipation===original.coparticipation&&coparticipationMonth===original.coparticipationMonth){setDraft(null);toast("success","Nenhuma alteração para salvar");return;}
      const saveMonth=onlyCopart?coparticipationMonth:effectiveFrom;
      if(onlyCopart)await savePlanCoparticipation(kind,record.cpf,coparticipationMonth,coparticipation);
      else await savePlanBase(kind,saveMonth,[record]);
      await reload(true);setDraft(null);
      app.addAudit({operation:onlyCopart?"Atualizou coparticipação mensal":editing?"Alterou cadastro do plano":"Adicionou cadastro do plano",module:"Benefícios",result:`${kind==="health"?"Saúde":"Odonto"} · ${saveMonth} · histórico preservado`,status:"SUCESSO"});
      toast("success",onlyCopart?"Coparticipação salva":"Cadastro salvo",onlyCopart?`Detalhamento de ${saveMonth.split("-").reverse().join("/")} atualizado.`:"A alteração não modifica comparativos já salvos.");
    }catch(e){toast("error","Não foi possível salvar",e instanceof Error?e.message:undefined);}finally{setBusy(false);}
  };
  const importFile=async(file:File)=>{
    setBusy(true);
    try {const parsed=parsePlanBase(await readExcel(file,{preserveBlankRows:true}),kind,current);setPreview({records:parsed.records,issues:parsed.issues,source:file.name});}
    catch(e){toast("error","Não foi possível ler a base",e instanceof Error?e.message:undefined);}finally{setBusy(false);}
  };
  const confirmImport=async()=>{
    if(!preview)return;setBusy(true);
    try {await savePlanBase(kind,month,preview.records,preview.source);await reload(true);setPreview(null);toast("success","Base importada",`${preview.records.length} cadastro(s). Os ausentes no arquivo não foram excluídos nem desativados.`);app.addAudit({operation:"Importou base de plano",module:"Benefícios",result:`${kind} · ${preview.records.length} cadastros · vigência ${month}`,fileName:preview.source,status:preview.issues.length?"AVISO":"SUCESSO"});}
    catch(e){toast("error","Não foi possível importar",e instanceof Error?e.message:undefined);}finally{setBusy(false);}
  };
  const copySaved=()=>{
    const records=(state?.rows??[]).filter(row=>row.referenceValue!==null).map(row=>({cpf:row.cpf,name:row.name,company:"",city:"",department:"",plan:"",value:row.referenceValue,status:"ATIVO" as const,notes:"",metadata:{referenceFile:state?.fileName}}));
    if(!records.length){toast("warning","Não há referência salva para copiar");return;}
    setPreview({records,issues:[],source:`Referência salva: ${state!.fileName}`});
  };
  return <div className="stack-gap plan-benefit-module">
    <div className="tabs benefit-inner-tabs"><button className={tab==="base"?"active":""} onClick={()=>setTab("base")}>Base de dados</button><button className={tab==="monthly"?"active":""} onClick={()=>setTab("monthly")}>Conferência mensal</button></div>
    {tab==="monthly"?<PlanComparison kind={kind} onImport={onImport} initialFilter={initialMonthly?"DIVERGENTES":undefined}
      baseVersions={latestError?undefined:latest??undefined} baseLoading={!latest&&!latestError} baseError={latestError}/>:<>
      {error&&<div className="plan-base-error" role="alert">{error}<button className="button secondary" onClick={()=>void reload()}>Tentar novamente</button></div>}
      <div className="metrics-grid"><MetricCard label="CADASTROS NA VIGÊNCIA" value={current.length}/><MetricCard label="ATIVOS" value={active.length} tone="success"/><MetricCard label="DESCONTO PREVISTO" value={formatMoney(active.reduce((sum,row)=>sum+(row.value??0),0))}/><MetricCard label="PENDENTES RH" value={pending.length} tone={pending.length?"warning":"success"}/></div>
      <section className="surface"><div className="section-header"><div><h3>Base de dados · {kind==="health"?"Plano de Saúde":"Plano Odontológico"}</h3><p>CPF, plano e desconto mensal. A vigência exibe o histórico; a Conferência mensal usa o cadastro mais recente para qualquer folha.</p></div><button className="button primary" disabled={busy||Boolean(error)||loading} onClick={()=>{setEditing(false);setDraft(emptyDraft(month));}}><Plus/> Adicionar funcionário</button></div>
        <div className="plan-base-toolbar"><div className="search-box"><Search/><input aria-label="Pesquisar cadastro do plano" placeholder="Pesquisar nome, CPF, empresa ou OBS" value={query} onChange={e=>setQuery(e.target.value)}/></div><MonthPicker label="Vigência do plano" value={month} disabled={busy} onChange={setMonth}/><label className="field"><span>Situação</span><select value={status} onChange={e=>setStatus(e.target.value)}><option value="TODOS">Ativos, inativos e pendentes</option><option value="ATIVO">Ativos</option><option value="INATIVO">Inativos</option><option value="PENDENTE">Pendentes RH</option><option value="EXCLUIDO">Excluídos da base</option></select></label></div>
        <div className={`plan-base-filters${healthPlan?" plan-base-filters-health":""}`}>
          {healthPlan&&<MultiSelectFilter label="Empresa" allLabel="Todas as empresas" pluralLabel="empresas" options={locationsLoading?[]:filterOptions(locationsForFilters.map(location=>location.companyGroup),"Empresa não informada")} values={companies} onChange={setCompanies}/>}
          <MultiSelectFilter label="Cidade" allLabel="Todas as cidades" pluralLabel="cidades" options={locationsLoading?[]:filterOptions(locationsForFilters.map(location=>location.city),"Cidade não informada")} values={cities} onChange={setCities}/>
          <MultiSelectFilter label="Setor" allLabel="Todos os setores" pluralLabel="setores" options={filterOptions(filterVersions.map(row=>row.department),"Setor não informado")} values={departments} onChange={setDepartments}/>
          <MultiSelectFilter label="Plano" allLabel="Todos os planos" pluralLabel="planos" options={filterOptions(filterVersions.map(row=>row.plan),"Plano não informado")} values={plans} onChange={setPlans}/>
        </div>
        {healthPlan&&locationError&&<div className="plan-base-error" role="status">Não foi possível consultar cidades e empresas no cadastro de funcionários.<button className="button secondary" onClick={()=>{setLocationError(false);setLocationAttempt(value=>value+1);}}>Recarregar cadastro</button></div>}
        <div className="plan-base-actions"><label className="button secondary"><Upload/>{busy?"Aguarde...":"Importar base XLS/XLSX"}<input hidden type="file" accept=".xls,.xlsx" disabled={busy||Boolean(error)||loading} onChange={e=>{const f=e.target.files?.[0];if(f)void importFile(f);e.currentTarget.value="";}}/></label><button className="button secondary" disabled={busy||!state||Boolean(error)||loading} onClick={copySaved}>Copiar referência salva</button><label className="checkbox-line"><input type="checkbox" checked={history} onChange={e=>setHistory(e.target.checked)}/><History size={14}/> Mostrar histórico de versões</label>{filtered&&<button className="button secondary" onClick={()=>{setQuery("");setCompanies([]);setCities([]);setDepartments([]);setPlans([]);setStatus("TODOS");}}>Limpar filtros</button>}<span>{visible.length} registro(s)</span></div>
        <div className="plan-base-exports"><button className="button secondary" disabled={busy||Boolean(error)||loading||locationsLoading||history||!visible.length} title={history?"Desmarque Mostrar histórico de versões para exportar a base mensal.":"Exporta todos os cadastros nos filtros selecionados."} onClick={()=>void exportBase()}><Download/> Exportar base para fatura (.xlsx)</button><button className="button secondary" disabled={busy} onClick={()=>void exportBase(true)}><Download/> Baixar modelo de importação (.xlsx)</button><small>{history?"Desmarque Mostrar histórico de versões para exportar a base mensal.":"Para reajustar a Unimed, filtre o plano, exporte a base, altere os valores e reimporte na vigência desejada."}</small></div>
        <p className="plan-base-import-help">Obrigatórias: <strong>NOME, CPF e DESC FOLHA</strong> (ou VALOR). Opcionais: EMPRESA, CIDADE, SETOR, PLANO, FATURA, COPARTICIPACAO, COMPETENCIA COPARTICIPACAO, OBS e SITUACAO. A coparticipação é detalhada por mês e não é repetida no mês seguinte. A conferência usa DESC FOLHA, sem somar FATURA ou coparticipação.</p>
        {pending.length>0&&<div className="inline-warning plan-base-pending">Existem {pending.length} CPF(s) pendentes RH. Nenhum valor foi presumido para eles. Edite o cadastro depois da confirmação do RH.</div>}
        <div className="table-scroll plan-base-scroll"><table className="data-table plan-base-table" aria-busy={loading}>
          <thead><tr><th>Funcionário</th><th>CPF</th><th>Empresa / cidade</th><th>Plano / setor</th><th className="right">Desconto previsto</th><th className="right">Coparticipação<small className="block-muted">{history?"Mês do lançamento":month.split("-").reverse().join("/")}</small></th><th className="right">FATURA</th><th>OBS</th><th>Situação</th><th>Vigência</th><th>Atualizado em</th><th>Ações</th></tr></thead>
          <tbody>{visible.map(({row,location})=><tr key={row.id} className={row.status==="PENDENTE"?"row-warning":undefined}>
            <td data-label="Funcionário"><strong>{row.name}</strong><small className="block-muted">{row.source}</small></td>
            <td data-label="CPF" className="mono">{formatCpf(row.cpf,app.settings.maskCpf)}</td>
            <td data-label="Empresa / cidade">{location.company||"—"}<small className="block-muted">{location.city}</small></td>
            <td data-label="Plano / setor">{row.plan||"—"}<small className="block-muted">{row.department}</small></td>
            <td data-label="Desconto previsto" className="right">{formatMoney(row.value)}</td>
            <td data-label="Coparticipação" className="right"><button className="plan-copart-edit" aria-label={`Editar coparticipação de ${row.name} em ${String(history?(row.metadata.coparticipationMonth??row.effectiveFrom):month).split("-").reverse().join("/")}`} title="Editar coparticipação mensal" disabled={busy||loading||row.status==="PENDENTE"} onClick={()=>openCopart(row)}>{copartLabel(history?row.metadata.coparticipation:coparts.get(row.cpf))}<Pencil size={12}/></button>{history&&Object.hasOwn(row.metadata,"coparticipation")&&<small className="block-muted">{String(row.metadata.coparticipationMonth??row.effectiveFrom).split("-").reverse().join("/")}</small>}</td>
            <td data-label="FATURA" className="right">{invoiceLabel(row.metadata.invoice)}</td>
            <td data-label="OBS" className="plan-base-notes">{row.notes.length>80?<details><summary>{row.notes.slice(0,40)}…</summary><p>{row.notes}</p></details>:row.notes||"—"}</td>
            <td data-label="Situação"><span className={`status-badge ${row.status==="ATIVO"?"success":row.status==="PENDENTE"?"warning":"neutral"}`}>{labelStatus(row.status)}</span></td>
            <td data-label="Vigência">{row.effectiveFrom.split("-").reverse().join("/")}<small className="block-muted">Versão {row.revision}{isPlanCoparticipationOnly(row)?" · Coparticipação":""}</small></td>
            <td data-label="Atualizado em">{new Date(row.createdAt).toLocaleString("pt-BR")}<small className="block-muted">{row.createdByName}</small></td>
            <td data-label="Ações"><div className="row-actions"><button aria-label={`Editar ${row.name}`} title={isPlanCoparticipationOnly(row)?"Edite este lançamento na coluna Coparticipação.":`Editar / desativar ${row.name}`} disabled={busy||loading||isPlanCoparticipationOnly(row)} onClick={()=>openEditor(row)}><Pencil/></button>{row.status!=="EXCLUIDO"&&!isPlanCoparticipationOnly(row)&&<button aria-label={`Excluir ${row.name} da base`} title={`Excluir ${row.name} da base`} disabled={busy||row.status==="PENDENTE"} onClick={()=>setTarget(row)}><Trash2/></button>}</div></td>
          </tr>)}</tbody>
        </table>{!visible.length&&<div className="table-empty">{loading?"Carregando base...":"Nenhum cadastro na vigência e filtros selecionados."}</div>}</div>
      </section>
      {preview&&<section className="surface plan-import-preview" aria-label="Conferir importação da base"><h3>Conferir importação</h3><p>{preview.source} · vigência {month} · {preview.records.length} CPF(s) · {preview.records.filter(r=>r.status==="PENDENTE").length} pendente(s) RH · descontos ativos {formatMoney(preview.records.filter(r=>r.status==="ATIVO").reduce((s,r)=>s+(r.value??0),0))}</p><p>Confira a vigência antes de confirmar. Cadastros ausentes no arquivo não serão excluídos.</p>{preview.issues.length>0&&<ul>{preview.issues.map((issue,index)=><li key={index}>{issue}</li>)}</ul>}<div className="modal-actions"><button className="button secondary" disabled={busy} onClick={()=>setPreview(null)}>Cancelar</button><button className="button primary" disabled={busy||!preview.records.length} onClick={()=>void confirmImport()}>Confirmar importação</button></div></section>}
      {draft&&<div className="modal-backdrop"><div className="modal form-modal plan-base-editor" role="dialog" aria-modal="true" aria-label="Cadastro do plano"><div className="section-header"><h3>{editing?"Editar cadastro do plano":"Adicionar funcionário ao plano"}</h3><button className="icon-plain" disabled={busy} aria-label="Fechar cadastro do plano" onClick={()=>setDraft(null)}><X/></button></div><div className="plan-base-form">
        <label className="field"><span>Nome do funcionário</span><input value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label><label className="field"><span>CPF</span><input disabled={editing} value={draft.cpf} onChange={e=>setDraft({...draft,cpf:e.target.value})}/></label><label className="field"><span>Empresa</span><input value={draft.company} onChange={e=>setDraft({...draft,company:e.target.value})}/></label><label className="field"><span>Cidade</span><input value={draft.city} onChange={e=>setDraft({...draft,city:e.target.value})}/></label><label className="field"><span>Plano / operadora</span><input value={draft.plan} onChange={e=>setDraft({...draft,plan:e.target.value})}/></label><label className="field"><span>Setor / centro de custo</span><input value={draft.department} onChange={e=>setDraft({...draft,department:e.target.value})}/></label><label className="field"><span>Desconto mensal (R$)</span><input inputMode="decimal" disabled={draft.status==="PENDENTE"} value={draft.value} onChange={e=>setDraft({...draft,value:e.target.value})}/></label>
        <label className="field"><span>FATURA (R$) · opcional</span><input inputMode="decimal" placeholder="Não informada" value={draft.invoice} onChange={e=>setDraft({...draft,invoice:e.target.value})}/></label>
        <label className="field"><span>Coparticipação (R$) · opcional</span><input inputMode="decimal" placeholder="Não informada" disabled={draft.status==="PENDENTE"} value={draft.coparticipation} onChange={e=>setDraft({...draft,coparticipation:e.target.value})}/></label>
        <label className="field"><span>Competência da coparticipação</span><input type="month" value={draft.coparticipationMonth} onChange={e=>{const next=e.target.value;if(next)setDraft({...draft,coparticipationMonth:next,coparticipation:invoiceText(planCoparticipationsAtMonth(versions,next).find(row=>row.cpf===draft.cpf)?.metadata.coparticipation)});}}/></label>
        <p className="plan-copart-help">Coparticipação informativa do mês selecionado. O total usado na conferência é o Desconto mensal; a coparticipação não será somada novamente.</p>
        <label className="field"><span>Situação do plano</span><select aria-label="Situação do plano" value={draft.status} onChange={e=>setDraft({...draft,status:e.target.value as PlanBaseStatus})}><option value="ATIVO">Ativo</option><option value="INATIVO">Inativo</option><option value="EXCLUIDO">Excluído da base</option>{draft.status==="PENDENTE"&&<option value="PENDENTE">Pendente RH</option>}</select></label><label className="field"><span>Válido a partir de</span><input type="month" value={draft.effectiveFrom} onChange={e=>setDraft({...draft,effectiveFrom:e.target.value})}/></label>
        <label className="field plan-base-notes-field"><span>OBS · observações (opcional)</span><textarea aria-label="OBS · observações (opcional)" rows={3} maxLength={2000} value={draft.notes} onChange={e=>setDraft({...draft,notes:e.target.value})}/></label>
        {Array.isArray(draft.metadata.sourceConflicts)&&<div className="plan-base-conflicts"><strong>Dados originais pendentes RH</strong>{(draft.metadata.sourceConflicts as PlanBaseInput[]).map((row,i)=><p key={i}>Linha {String(row.metadata.sourceRow)}: {row.name} — {formatMoney(row.value)}</p>)}</div>}
      </div><p>A vigência organiza o histórico cadastral. A Conferência mensal usará esta nova versão para comparar qualquer folha, independentemente do mês. Comparativos já salvos não são modificados.</p><div className="modal-actions"><button className="button secondary" disabled={busy} onClick={()=>setDraft(null)}>Cancelar</button><button className="button primary" disabled={busy} onClick={()=>void save()}>Salvar cadastro</button></div></div></div>}
      {copartDraft&&<div className="modal-backdrop"><form className="modal form-modal plan-copart-modal" role="dialog" aria-modal="true" aria-label="Editar coparticipação mensal" onSubmit={e=>{e.preventDefault();void saveCopart();}}>
        <div className="section-header"><h3>Coparticipação mensal</h3><button type="button" className="icon-plain" aria-label="Fechar coparticipação" disabled={busy} onClick={()=>setCopartDraft(null)}><X/></button></div>
        <p>{copartDraft.row.name} · {formatCpf(copartDraft.row.cpf,app.settings.maskCpf)}</p>
        <label className="field"><span>Competência da coparticipação</span><input type="month" disabled={busy} value={copartDraft.month} onChange={e=>{const next=e.target.value;if(next)setCopartDraft({...copartDraft,month:next,value:invoiceText(planCoparticipationsAtMonth(versions,next).find(row=>row.cpf===copartDraft.row.cpf)?.metadata.coparticipation)});}}/></label>
        <label className="field"><span>Coparticipação mensal (R$)</span><input ref={copartInput} inputMode="decimal" disabled={busy} placeholder="Não informada" value={copartDraft.value} onChange={e=>setCopartDraft({...copartDraft,value:e.target.value})}/></label>
        <p className="plan-copart-help">Este lançamento detalha somente o mês escolhido. Branco significa não informado; zero significa coparticipação zerada. O desconto cadastrado e os outros meses são preservados.</p>
        <div className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={()=>setCopartDraft(null)}>Cancelar</button><button type="submit" className="button primary" disabled={busy}>Salvar coparticipação</button></div>
      </form></div>}
      <ConfirmationModal open={Boolean(target)} danger title="Excluir da base sem apagar o histórico?" description={`Será criada uma versão excluída em ${month}, sem apagar o histórico. A Conferência mensal passa a considerar este CPF sem desconto previsto na base atual, para qualquer folha. Comparativos já salvos continuam disponíveis.`} confirmLabel="Excluir da base" onClose={()=>{if(!busy)setTarget(null);}} onConfirm={()=>{if(!target||busy)return;setBusy(true);void savePlanBase(kind,month,[{...target,status:"EXCLUIDO"}]).then(async()=>{await reload(true);setTarget(null);toast("success","Cadastro excluído da base","O histórico foi preservado.");}).catch(e=>toast("error","Não foi possível excluir",e instanceof Error?e.message:undefined)).finally(()=>setBusy(false));}}/>
    </>}
  </div>;
}
