"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, Link2, Search, X } from "lucide-react";
import type { Employee } from "../../../src/types";
import { listEmployees } from "../../../src/services/employee-documents";
import { listScheduleEmployeeLinks, saveScheduleEmployeeLink, scheduleRegistryEmployees } from "../../../src/services/rh-schedules";
import { matchScheduleEmployees, scheduleLoginKey, type ScheduleEmployeeLink, type ScheduleRegistry, type ScheduleRegistryEmployee } from "../../../supabase/functions/_shared/meal-schedule-days";
import type { RhScheduleSnapshot } from "../../../supabase/functions/_shared/rh-schedules";
import { normalizeText } from "../../../src/utils/text";
import { formatCpf, normalizeCpf } from "../../../src/utils/cpf";
import { useApp } from "../state/AppContext";

export function ScheduleLinksDialog({snapshot,onClose,onRegistryChanged}:{snapshot:RhScheduleSnapshot;onClose:()=>void;onRegistryChanged?:(registry:ScheduleRegistry)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const candidate=useRef<HTMLElement>(null);
  const employeeSearch=useRef<HTMLInputElement>(null);
  const employeeResults=useRef<HTMLDivElement>(null);
  const employeeField=useId();
  const app=useApp();
  const [employees,setEmployees]=useState<Employee[]>([]);
  const [links,setLinks]=useState<ScheduleEmployeeLink[]|null>(null);
  const [error,setError]=useState("");
  const [attempt,setAttempt]=useState(0);
  const [query,setQuery]=useState("");
  const [pendingOnly,setPendingOnly]=useState(false);
  const [login,setLogin]=useState("");
  const [employeeQuery,setEmployeeQuery]=useState("");
  const [employeeId,setEmployeeId]=useState("");
  const [busy,setBusy]=useState(false);

  useEffect(()=>{
    const element=dialog.current;
    element?.showModal();
    return()=>element?.close();
  },[]);
  useEffect(()=>{
    if(!login)return;
    candidate.current?.scrollIntoView({block:"nearest"});
    employeeSearch.current?.focus({preventScroll:true});
    employeeSearch.current?.select();
  },[login]);
  useEffect(()=>{
    let active=true;
    void Promise.all([listEmployees(),listScheduleEmployeeLinks()]).then(([people,existing])=>{
      if(active){setEmployees(people);setLinks(existing);setError("");onRegistryChanged?.({employees:scheduleRegistryEmployees(people),links:existing});}
    },caught=>{if(active)setError(caught instanceof Error?caught.message:"Não foi possível carregar os vínculos.");});
    return()=>{active=false;};
  },[attempt,onRegistryChanged]);

  const registry=useMemo(()=>scheduleRegistryEmployees(employees),[employees]);
  const roster=useMemo(()=>{
    const byLogin=new Map<string,{login:string;names:string[];place:string;count:number;matched:ScheduleRegistryEmployee|null}>();
    let missing=0;
    for(const {schedule,person,employee} of matchScheduleEmployees(registry,snapshot.schedules,links??[])){
      const key=scheduleLoginKey(person.login);
      if(!key){if(!employee)missing++;continue;}
      const current=byLogin.get(key);
      if(current){current.count++;current.matched=null;if(!current.names.includes(person.name))current.names.push(person.name);}
      else byLogin.set(key,{login:key,names:[person.name],place:`${schedule.city} · ${schedule.sector}`,count:1,matched:employee});
    }
    return {rows:[...byLogin.values()].sort((a,b)=>a.names[0].localeCompare(b.names[0],"pt-BR")),missing};
  },[snapshot,registry,links]);
  const byLogin=new Map(links?.map(link=>[link.schedule_login,link.employee_id]));
  const names=new Map(employees.map(person=>[person.id,person.name]));
  const visible=roster.rows.filter(row=>(!pendingOnly||(!byLogin.has(row.login)&&!row.matched)||row.count>1)
    &&normalizeText([row.login,row.names.join(" "),row.place].join(" ")).includes(normalizeText(query)));
  const selected=roster.rows.find(row=>row.login===login);
  const prior=byLogin.get(login)??null;
  const assignedElsewhere=new Set(links?.filter(link=>link.schedule_login!==login).map(link=>link.employee_id));
  const searchTerms=normalizeText(employeeQuery).split(" ").filter(Boolean);
  const cpfQuery=/^[\d.\s-]+$/.test(employeeQuery)?employeeQuery.replace(/\D/g,""):"";
  const matching=employees.filter(person=>{
    if(person.id===employeeId)return true;
    if(assignedElsewhere.has(person.id))return false;
    if(cpfQuery)return normalizeCpf(person.cpf).includes(cpfQuery);
    const text=normalizeText([person.name,person.city,person.department,person.cpf].join(" "));
    return searchTerms.every(term=>text.includes(term));
  });
  const displayedCandidates=[...matching.filter(person=>person.id===prior),...matching.filter(person=>person.id!==prior)].slice(0,100);

  function changeEmployeeQuery(value: string) {
    setEmployeeQuery(value);
    setEmployeeId("");
    if(employeeResults.current)employeeResults.current.scrollTop=0;
  }

  async function confirm(employee: string|null) {
    if(!login||busy)return;
    setBusy(true);
    setError("");
    try{
      await saveScheduleEmployeeLink(snapshot,login,employee,prior);
      const nextLinks=[...(links??[]).filter(link=>link.schedule_login!==login),...(employee?[{schedule_login:login,employee_id:employee}]:[])];
      setLinks(nextLinks);
      onRegistryChanged?.({employees:registry,links:nextLinks});
      setLogin("");
      app.toast("success",employee?"Vínculo confirmado":"Vínculo removido","A próxima apuração do Vale Alimentação considera essa mudança.");
    }catch(caught){
      setError(caught instanceof Error?caught.message:"Não foi possível salvar o vínculo.");
    }finally{setBusy(false);}
  }

  return <dialog ref={dialog} className="rh-operations-dialog" aria-labelledby="schedule-links-title" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <div className="section-header">
      <div><h3 id="schedule-links-title">Vínculos com o cadastro do RH</h3><p>O cadastro localizado define a cidade e os dias da escala usados no Vale Alimentação.</p></div>
      <button type="button" className="icon-plain rh-link-close" aria-label="Fechar vínculos" disabled={busy} onClick={onClose}><X size={18}/></button>
    </div>
    <div className="rh-operations-dialog-body">
      {error&&<div className="plan-base-error" role="alert">{error}<button className="button secondary" disabled={busy} onClick={()=>{setError("");setAttempt(value=>value+1);}}>Recarregar vínculos</button></div>}
      {!links&&!error&&<p role="status">Carregando vínculos…</p>}
      {links&&<>
        <div className="rh-operations-filters">
          <div className="search-box"><Search size={16}/><input aria-label="Pesquisar na escala" placeholder="Nome, cidade ou login" value={query} onChange={event=>setQuery(event.target.value)}/></div>
          <label className="checkbox-line"><input type="checkbox" checked={pendingOnly} onChange={event=>setPendingOnly(event.target.checked)}/> Somente pendentes</label>
        </div>
        {roster.missing>0&&<p className="rh-link-notice">
          <AlertTriangle size={17} aria-hidden="true"/>
          <span><strong>{roster.missing} registro(s) sem login e sem cadastro identificado.</strong> Cadastre o login em Supervisores para confirmar os vínculos pendentes.</span>
        </p>}
        {selected&&<section ref={candidate} className="rh-link-candidate" aria-label="Confirmar vínculo">
          <h4>{selected.names.join(" / ")} · {login}</h4>
          <div className="rh-link-picker">
            <label htmlFor={employeeField}>Funcionário do RH</label>
            <div className="search-box rh-link-search">
              <Search size={16} aria-hidden="true"/>
              <input ref={employeeSearch} id={employeeField} value={employeeQuery} onChange={event=>changeEmployeeQuery(event.target.value)} placeholder="Digite o nome, CPF, cidade ou setor" autoComplete="off" disabled={busy||selected.count!==1}/>
              {employeeQuery&&<button type="button" className="icon-plain rh-link-clear" aria-label="Limpar busca do funcionário" disabled={busy||selected.count!==1} onClick={()=>{changeEmployeeQuery("");employeeSearch.current?.focus();}}><X size={16}/></button>}
            </div>
            <p role="status">
              {matching.length===0?"Nenhum funcionário encontrado. Tente parte do nome ou o CPF.":matching.length>displayedCandidates.length?`Mostrando ${displayedCandidates.length} de ${matching.length} funcionários. Refine a busca.`:`${matching.length} funcionário(s) encontrado(s). Selecione o cadastro.`}
            </p>
            {displayedCandidates.length>0&&<div ref={employeeResults} className="rh-link-results" role="group" aria-label="Funcionários encontrados">
              {displayedCandidates.map(person=><label key={person.id} className="rh-link-option">
                <input type="radio" name={`${employeeField}-results`} value={person.id} checked={employeeId===person.id} onChange={()=>setEmployeeId(person.id)} disabled={busy||selected.count!==1}/>
                <span>{person.name}<small>{[person.city,person.department,formatCpf(person.cpf,app.settings.maskCpf)].filter(Boolean).join(" · ")}</small></span>
              </label>)}
            </div>}
          </div>
          <div className="form-actions"><button className="button secondary" disabled={busy} onClick={()=>setLogin("")}>Cancelar</button>
            {prior&&<button className="button secondary" disabled={busy} onClick={()=>void confirm(null)}>Remover vínculo</button>}
            <button className="button primary" disabled={busy||!employeeId||employeeId===prior||selected.count!==1} onClick={()=>void confirm(employeeId)}><Link2 size={16}/> Confirmar vínculo</button>
          </div>
        </section>}
        {visible.length ? <div className="table-scroll rh-link-table-scroll">
          <table className="data-table rh-link-table" role="table">
            <colgroup><col/><col className="rh-link-employee-column"/><col className="rh-link-action-column"/></colgroup>
            <thead><tr><th scope="col">Colaborador na escala</th><th scope="col">Cadastro do RH</th><th scope="col">Ação</th></tr></thead>
            <tbody>{visible.map(row=>{
              const linked=byLogin.get(row.login);
              return <tr key={row.login} role="row">
                <td><strong>{row.names.join(" / ")}</strong><small className="block-muted">{row.login} · {row.place}</small></td>
                <td>
                  <span className="rh-link-mobile-label" aria-hidden="true">Cadastro do RH</span>
                  {row.count>1?"Login repetido na competência":linked?names.get(linked)??"Vínculo salvo":row.matched?<>{row.matched.full_name}<small className="block-muted">Localizado pelo nome</small></>:"Confirmação pendente"}
                </td>
                <td><button type="button" className="button secondary" disabled={busy||(row.count>1&&!linked)} onClick={()=>{changeEmployeeQuery(names.get(linked??"")??row.matched?.full_name??row.names[0]);setEmployeeId(linked??row.matched?.id??"");setLogin(row.login);}}>
                  {linked?"Editar vínculo":"Vincular"}
                </button></td>
              </tr>;
            })}</tbody>
          </table>
        </div> : <p className="table-empty">Nenhum login nos filtros atuais.</p>}
      </>}
    </div>
  </dialog>;
}
