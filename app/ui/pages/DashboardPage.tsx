"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Boxes, CheckCircle2, FileText, HeartPulse, Stethoscope, TriangleAlert, Upload } from "lucide-react";
import { loadAggregationOverview, loadAggregationSyncInfo, loadFleetSyncInfo } from "../../../src/services/benefit-aggregation";
import { planMonth } from "../../../src/modules/benefits/plan-base";
import { formatMoney } from "../../../src/utils/money";
import type { PlanComparisonState } from "../../../src/types";
import { useApp } from "../state/AppContext";
import { MetricCard } from "../components/Common";
import type { AppRoute } from "../components/AppShell";
import { currentMonth } from "../components/MonthPicker";
import { PayrollMonthPicker } from "../components/PayrollMonthPicker";
import type { BenefitsShortcut } from "./BenefitsPage";
import "./dashboard-review.css";

type DashboardAggregation = {
  month: string;
  result: Awaited<ReturnType<typeof loadAggregationOverview>> | null;
  quark: Awaited<ReturnType<typeof loadAggregationSyncInfo>> | null;
  fleet: Awaited<ReturnType<typeof loadFleetSyncInfo>> | null;
};
const dateTime = (value:string) => new Date(value).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Sao_Paulo"});

export function DashboardPage({ navigate, onImport, onReview }: {
  navigate: (route: AppRoute) => void;
  onImport: () => void;
  onReview: (target: BenefitsShortcut, month: string) => void;
}) {
  const { user, activePayroll, selectedCompetence, payrollLoading, health, dental, audits, planBaseErrors } = useApp();
  const canReview = user.role === "ADMINISTRADOR" || user.role === "RH";
  const month = selectedCompetence ? planMonth(selectedCompetence) : currentMonth();
  const [aggregation, setAggregation] = useState<DashboardAggregation|null>(null);
  useEffect(() => {
    if(!canReview||payrollLoading)return;
    let active=true;
    void Promise.allSettled([loadAggregationOverview(month),loadAggregationSyncInfo(month),loadFleetSyncInfo(month)])
      .then(([result,quark,fleet])=>{
        if(active)setAggregation({month,result:result.status==="fulfilled"?result.value:null,quark:quark.status==="fulfilled"?quark.value:null,fleet:fleet.status==="fulfilled"?fleet.value:null});
      });
    return()=>{active=false;};
  },[canReview,month,payrollLoading]);
  const current=aggregation?.month===month?aggregation:null;
  const aggregate=current?.result;
  const files=activePayroll?.sources?.map(source=>source.fileName)??[];
  const countPending=(health?.summary.missing??0)+(dental?.summary.missing??0);
  const hour=Number(new Intl.DateTimeFormat("pt-BR",{hour:"2-digit",hourCycle:"h23",timeZone:"America/Sao_Paulo"}).format(new Date()));
  const greeting=hour>=5&&hour<12?"Bom dia":hour>=12&&hour<18?"Boa tarde":"Boa noite";
  const quark=current?.quark;
  const fleet=current?.fleet;
  return <>
    <div className="page-heading dashboard-top">
      <div><h2>{greeting}, {user.name.split(" ")[0]}.</h2><p>Folha, conferências e fechamento da competência.</p></div>
      <div className="dashboard-top-actions"><PayrollMonthPicker/><button className="button primary" onClick={onImport}><Upload size={16}/> Nova importação</button></div>
    </div>
    {activePayroll ? <button className="active-file-banner" onClick={() => navigate("payroll")}>
      <span className="document-icon"><FileText size={19}/></span>
      <span><small>FOLHA EM EXIBIÇÃO · {activePayroll.competence}</small><strong>{files.length?files.join(" · "):activePayroll.fileName}</strong>
        <em>Importada em {dateTime(activePayroll.importedAt)} por {activePayroll.importedBy}</em></span>
      <span className="button secondary">Ver folha</span>
    </button> : <button className="active-file-banner empty" onClick={onImport}><Upload/><span><strong>{payrollLoading?"Carregando folha...":"Nenhuma folha em exibição"}</strong>
      <em>Importe a folha de pagamento para iniciar as conferências.</em></span><span className="button primary">Importar folha</span></button>}
    <div className="metrics-grid">
      <MetricCard label="COLABORADORES" value={activePayroll?.records.length ?? "—"} detail="na folha em exibição" />
      <MetricCard label="DIVERGÊNCIAS · SAÚDE" value={health?.summary.divergent ?? "—"} tone={health?.summary.divergent?"danger":"neutral"} />
      <MetricCard label="DIVERGÊNCIAS · ODONTO" value={dental?.summary.divergent ?? "—"} tone={dental?.summary.divergent?"danger":"neutral"} />
      <MetricCard label="AUSENTES OU PENDENTES" value={health&&dental?countPending:"—"} detail="ocorrências nas duas conferências" tone={countPending?"warning":"neutral"}/>
    </div>
    <div className="dashboard-columns">
      {canReview&&<section className="surface dashboard-review">
        <div className="section-header"><div><h3>Conferências e fechamento</h3><p>{month.split("-").reverse().join("/")}</p></div></div>
        <ReviewItem icon={<HeartPulse size={18}/>} label="Plano de Saúde" detail={planBaseErrors.health?"Base indisponível":planDetail(health)} action="Conferir divergências de Saúde" disabled={payrollLoading} onClick={()=>onReview("health",month)}/>
        <ReviewItem icon={<Stethoscope size={18}/>} label="Plano Odontológico" detail={planBaseErrors.dental?"Base indisponível":planDetail(dental)} action="Conferir divergências de Odonto" disabled={payrollLoading} onClick={()=>onReview("dental",month)}/>
        <ReviewItem icon={<Boxes size={18}/>} label="Agregamento"
          detail={!current?"Carregando apuração…":!aggregate?"Consulta indisponível":aggregate.approvedRevision?`Versão ${aggregate.approvedRevision} aprovada`
            :aggregate.rows?`${aggregate.differences} com diferença · ${aggregate.rows} pagamentos em revisão`:"Apuração aguardando atualização"}
          action="Revisar Agregamento" disabled={payrollLoading} onClick={()=>onReview("aggregation",month)}/>
        {current&&<div className="dashboard-integrations">
          <span><strong>QuarkRH</strong> {quark?.latestAttempt?.status==="PARTIAL"?"Consulta parcial":quark?.latestAttempt?.status==="ERROR"?"Última tentativa falhou":quark?.lastSuccess?"Consulta salva":quark?"Aguardando consulta":"Consulta indisponível"}
            {quark?.lastSuccess?.completed_at&&<small>Último sucesso em {dateTime(quark.lastSuccess.completed_at)}</small>}</span>
          <span><strong>Frota</strong> {!fleet?"Consulta indisponível":!fleet.configured?"Aguardando configuração":fleet.latestAttempt?.status==="ERROR"?"Última tentativa falhou":fleet.lastSuccess?"Consulta salva":"Aguardando consulta"}
            {fleet?.lastSuccess?.completed_at&&<small>Último sucesso em {dateTime(fleet.lastSuccess.completed_at)}</small>}</span>
        </div>}
      </section>}
      <section className="surface">
        <div className="section-header"><div><h3>Atividade recente</h3><p>Últimas operações da equipe</p></div><button className="link-button" onClick={()=>navigate("history")}>Ver histórico <ArrowRight size={14}/></button></div>
        {audits.length?<div className="activity-feed">{audits.slice(0,5).map(item=><div key={item.id}>
          <span className={`activity-mark ${item.status.toLowerCase()}`}>{item.status==="SUCESSO"?<CheckCircle2/>:<TriangleAlert/>}</span>
          <span><strong>{item.operation}</strong><small>{item.module} · {item.result}</small></span>
          <time>{dateTime(item.timestamp)}</time>
        </div>)}</div>:<div className="mini-empty"><FileText/><strong>Nenhuma atividade registrada</strong></div>}
      </section>
    </div>
  </>;
}

function planDetail(state: PlanComparisonState | null) {
  return state?`${state.summary.divergent} divergência(s) · ${state.summary.missing} ausente(s) ou pendente(s) · diferença ${formatMoney(state.summary.differenceTotal)}`:"Aguardando folha e base de dados";
}

function ReviewItem({icon,label,detail,action,disabled,onClick}:{icon:React.ReactNode;label:string;detail:string;action:string;disabled:boolean;onClick:()=>void}) {
  return <div className="dashboard-review-item">
    <span className="overview-icon">{icon}</span>
    <div><strong>{label}</strong><small>{detail}</small></div>
    <button className="button secondary" disabled={disabled} onClick={onClick}>{action}<ArrowRight size={14}/></button>
  </div>;
}
