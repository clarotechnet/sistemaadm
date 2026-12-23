"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { UserProfile } from "../../src/types";
import { AppProvider } from "./state/AppContext";
import { AppShell, type AppRoute } from "./components/AppShell";
import { EmptyState, Toasts } from "./components/Common";
import { DashboardPage } from "./pages/DashboardPage";
import { PayrollPage } from "./pages/PayrollPage";
import { PdfToolsPage } from "./pages/PdfToolsPage";
import { ReportsPage } from "./pages/ReportsPage";
import { HistoryPage } from "./pages/HistoryPage";
import { UsersPage } from "./pages/UsersPage";
import { SettingsPage } from "./pages/SettingsPage";
import { EmployeeDocumentsPage } from "./pages/EmployeeDocumentsPage";
import { BenefitsPage, type BenefitsShortcut } from "./pages/BenefitsPage";
import { PayrollAuditPage } from "./pages/PayrollAuditPage";
import { SchedulesPage } from "./pages/SchedulesPage";
import { PremiacaoPage } from "./pages/PremiacaoPage";

const validRoutes:AppRoute[]=["dashboard","payroll","conferencia","documents","pdfs","reports","history","users","benefits","premiacao","escalas","settings"];
function routeFromPath(path=window.location.pathname):AppRoute{const value=path.split("/").filter(Boolean)[0] as AppRoute;return validRoutes.includes(value)?value:"dashboard"}
function benefitDestination() {
  const params=new URLSearchParams(window.location.search);
  const moduleName=params.get("revisar");
  const month=params.get("mes");
  return {
    shortcut:moduleName==="aggregation"||moduleName==="health"||moduleName==="dental"?moduleName:undefined,
    month:month&&/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)?month:undefined,
  } as {shortcut?:BenefitsShortcut;month?:string};
}
export function RHControlApp({user,initialRoute="dashboard"}:{user:UserProfile;initialRoute?:AppRoute}) {
  const [route,setRoute]=useState<AppRoute>(initialRoute);
  const [openPayrollImport,setOpenPayrollImport]=useState(false);
  const [visited,setVisited]=useState(()=>new Set<AppRoute>([initialRoute]));
  const [benefitTarget,setBenefitTarget]=useState(()=>({...(typeof window!=="undefined"&&initialRoute==="benefits"?benefitDestination():{}),request:0}));
  const currentRoute=useRef(initialRoute);
  const scrollPositions=useRef<Partial<Record<AppRoute,number>>>({});
  const activate=useCallback((next:AppRoute)=>{
    const previous=currentRoute.current;
    if(previous!==next){
      if(previous==="benefits"||previous==="escalas")scrollPositions.current[previous]=window.scrollY;
      currentRoute.current=next;
    }
    setVisited(old=>old.has(next)?old:new Set([...old,next]));
    if(next==="benefits"){
      const destination=benefitDestination();
      if(destination.shortcut)setBenefitTarget(old=>({...destination,request:old.request+1}));
    }
    setRoute(next);
  },[]);
  useEffect(()=>{
    const pop=()=>{setOpenPayrollImport(false);activate(routeFromPath());};
    window.addEventListener("popstate",pop);
    return()=>window.removeEventListener("popstate",pop);
  },[activate]);
  useLayoutEffect(()=>{
    if(route==="benefits"||route==="escalas")window.scrollTo(0,scrollPositions.current[route]??0);
  },[route]);
  const onImport=()=>{setOpenPayrollImport(true);history.pushState({},"","/payroll");activate("payroll")};
  const navigate=(next:AppRoute)=>{setOpenPayrollImport(false);activate(next)};
  const openPage=(next:AppRoute)=>{history.pushState({},"",next==="dashboard"?"/":`/${next}`);navigate(next);};
  const openReview=(shortcut:BenefitsShortcut,month:string)=>{
    history.pushState({},"",`/benefits?revisar=${shortcut}&mes=${month}`);
    navigate("benefits");
  };
  const rhAccess=["ADMINISTRADOR","RH"].includes(user.role);
  const page=route==="dashboard"?<DashboardPage navigate={openPage} onImport={onImport} onReview={openReview}/>:route==="payroll"?<PayrollPage initialTab={openPayrollImport?"imports":undefined}/>:route==="conferencia"?<PayrollAuditPage onImport={onImport}/>:route==="documents"?<EmployeeDocumentsPage/>:route==="pdfs"?<PdfToolsPage/>:route==="reports"?<ReportsPage/>:route==="history"?<HistoryPage/>:route==="users"?<UsersPage/>:route==="benefits"||route==="escalas"?(
    rhAccess?null:<EmptyState title="Acesso restrito" description="Esta consulta está disponível para a equipe de RH." />
  ):route==="premiacao"?(
    ["ADMINISTRADOR","RH"].includes(user.role)?<PremiacaoPage/>:<EmptyState title="Acesso restrito" description="A consulta de premiações está disponível para a equipe de RH." />
  ):<SettingsPage/>;
  return <AppProvider key={user.id} user={user}><AppShell route={route} onNavigate={navigate}>
    {rhAccess&&visited.has("benefits")&&<div hidden={route!=="benefits"}><BenefitsPage onImport={onImport} active={route==="benefits"} shortcut={benefitTarget.shortcut} reviewMonth={benefitTarget.month} reviewRequest={benefitTarget.request}/></div>}
    {rhAccess&&visited.has("escalas")&&<div hidden={route!=="escalas"}><SchedulesPage active={route==="escalas"}/></div>}
    {page}
  </AppShell><Toasts/></AppProvider>;
}
