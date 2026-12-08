"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link2, Search, X } from "lucide-react";
import type { Employee } from "../../../src/types";
import { listEmployees } from "../../../src/services/employee-documents";
import { listScheduleEmployeeLinks, saveScheduleEmployeeLink } from "../../../src/services/rh-schedules";
import { scheduleLoginKey, type ScheduleEmployeeLink } from "../../../supabase/functions/_shared/meal-schedule-days";
import type { RhScheduleSnapshot } from "../../../supabase/functions/_shared/rh-schedules";
import { normalizeText } from "../../../src/utils/text";
import { formatCpf } from "../../../src/utils/cpf";
import { useApp } from "../state/AppContext";

export function ScheduleLinksDialog({snapshot,onClose}:{snapshot:RhScheduleSnapshot;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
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
    let active=true;
    void Promise.all([listEmployees(),listScheduleEmployeeLinks()]).then(([people,existing])=>{
      if(active){setEmployees(people);setLinks(existing);setError("");}
    },caught=>{if(active)setError(caught instanceof Error?caught.message:"Não foi possível carregar os vínculos.");});
    return()=>{active=false;};
  },[attempt]);

  const roster=useMemo(()=>{
    const byLogin=new Map<string,{login:string;names:string[];place:string;count:number}>();
    let missing=0;
    for(const schedule of snapshot.schedules)for(const person of schedule.people){
      const key=scheduleLoginKey(person.login);
      if(!key){missing++;continue;}
      const current=byLogin.get(key);
      if(current){current.count++;if(!current.names.includes(person.name))current.names.push(person.name);}
      else byLogin.set(key,{login:key,names:[person.name],place:`${schedule.city} · ${schedule.sector}`,count:1});
    }
    return {rows:[...byLogin.values()].sort((a,b)=>a.names[0].localeCompare(b.names[0],"pt-BR")),missing};
  },[snapshot]);
  const byLogin=new Map(links?.map(link=>[link.schedule_login,link.employee_id]));
  const names=new Map(employees.map(person=>[person.id,person.name]));
  const visible=roster.rows.filter(row=>(!pendingOnly||!byLogin.has(row.login)||row.count>1)
    &&normalizeText([row.login,row.names.join(" "),row.place].join(" ")).includes(normalizeText(query)));
  const selected=roster.rows.find(row=>row.login===login);
  const prior=byLogin.get(login)??null;
  const assignedElsewhere=new Set(links?.filter(link=>link.schedule_login!==login).map(link=>link.employee_id));
  const matching=employees.filter(person=>person.id===employeeId||(!assignedElsewhere.has(person.id)
    &&normalizeText([person.name,person.city,person.department,person.cpf].join(" ")).includes(normalizeText(employeeQuery))));
  const displayedCandidates=[...matching.filter(person=>person.id===employeeId),...matching.filter(person=>person.id!==employeeId)].slice(0,100);

  async function confirm(employee: string|null) {
    if(!login||busy)return;
    setBusy(true);
    setError("");
    try{
      await saveScheduleEmployeeLink(snapshot,login,employee,prior);
      setLinks(current=>[...(current??[]).filter(link=>link.schedule_login!==login),...(employee?[{schedule_login:login,employee_id:employee}]:[])]);
      setLogin("");
      app.toast("success",employee?"Vínculo confirmado":"Vínculo removido","A próxima apuração do Vale Alimentação considera essa mudança.");
    }catch(caught){
      setError(caught instanceof Error?caught.message:"Não foi possível salvar o vínculo.");
    }finally{setBusy(false);}
  }

  return <dialog ref={dialog} className="rh-operations-dialog" aria-labelledby="schedule-links-title" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <div className="section-header"><div><h3 id="schedule-links-title">Vínculos com o cadastro do RH</h3><p>A próxima apuração usa o login confirmado para buscar os dias da escala.</p></div>
      <button type="button" className="icon-plain" aria-label="Fechar vínculos" disabled={busy} onClick={onClose}><X size={18}/></button>
    </div>
    <div className="rh-operations-dialog-body">
      {error&&<div className="plan-base-error" role="alert">{error}<button className="button secondary" disabled={busy} onClick={()=>{setError("");setAttempt(value=>value+1);}}>Recarregar vínculos</button></div>}
      {!links&&!error&&<p role="status">Carregando vínculos…</p>}
      {links&&<>
        <div className="rh-operations-filters">
          <div className="search-box"><Search size={16}/><input aria-label="Pesquisar na escala" placeholder="Nome, cidade ou login" value={query} onChange={event=>setQuery(event.target.value)}/></div>
          <label className="checkbox-line"><input type="checkbox" checked={pendingOnly} onChange={event=>setPendingOnly(event.target.checked)}/> Somente pendentes</label>
        </div>
        {roster.missing>0&&<p>{roster.missing} registro(s) sem login na escala. O vínculo por login exige o cadastro em Supervisores.</p>}
        {selected&&<section className="rh-link-candidate" aria-label="Confirmar vínculo">
          <h4>{selected.names.join(" / ")} · {login}</h4>
          <label className="field"><span>Buscar no cadastro do RH</span><input value={employeeQuery} onChange={event=>setEmployeeQuery(event.target.value)} placeholder="Nome, cidade, setor ou CPF" disabled={busy}/></label>
          <div className="field"><label htmlFor={employeeField}>Funcionário do RH</label><select id={employeeField} value={employeeId} onChange={event=>setEmployeeId(event.target.value)} disabled={busy||selected.count!==1}>
            <option value="">Selecione o cadastro</option>
            {displayedCandidates.map(person=><option key={person.id} value={person.id}>{person.name} · {[person.city,person.department,formatCpf(person.cpf,app.settings.maskCpf)].filter(Boolean).join(" · ")}</option>)}
          </select></div>
          {matching.length>100&&<p>Refine a busca para ver outras opções.</p>}
          <div className="form-actions"><button className="button secondary" disabled={busy} onClick={()=>setLogin("")}>Cancelar</button>
            {prior&&<button className="button secondary" disabled={busy} onClick={()=>void confirm(null)}>Remover vínculo</button>}
            <button className="button primary" disabled={busy||!employeeId||employeeId===prior||selected.count!==1} onClick={()=>void confirm(employeeId)}><Link2 size={16}/> Confirmar vínculo</button>
          </div>
        </section>}
        <div className="table-scroll"><table className="data-table"><thead><tr><th>Colaborador na escala</th><th>Cadastro do RH</th><th>Ação</th></tr></thead>
          <tbody>{visible.map(row=>{
            const linked=byLogin.get(row.login);
            return <tr key={row.login}><td><strong>{row.names.join(" / ")}</strong><small className="block-muted">{row.login} · {row.place}</small></td>
              <td>{row.count>1?"Login repetido na competência":linked?names.get(linked)??"Vínculo salvo":"Confirmação pendente"}</td>
              <td><button className="button secondary" disabled={busy||(row.count>1&&!linked)} onClick={()=>{setEmployeeQuery("");setEmployeeId(linked??"");setLogin(row.login);}}>
                {linked?"Editar vínculo":"Vincular"}
              </button></td></tr>;
          })}</tbody></table></div>
        {!visible.length&&<p className="table-empty">Nenhum login nos filtros atuais.</p>}
      </>}
    </div>
  </dialog>;
}
