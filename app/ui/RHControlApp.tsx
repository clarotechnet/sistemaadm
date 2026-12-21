"use client";

import { useEffect, useState } from "react";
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
  const module=params.get("revisar");
  const month=params.get("mes");
  return {
    shortcut:module==="aggregation"||module==="health"||module==="dental"?module:undefined,
    month:month&&/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)?month:undefined,
  } as {shortcut?:BenefitsShortcut;month?:string};
}
export function RHControlApp({user,initialRoute="dashboard"}:{user:UserProfile;initialRoute?:AppRoute}) {
  const [route,setRoute]=useState<AppRoute>(initialRoute);
  const [openPayrollImport,setOpenPayrollImport]=useState(false);
  const [benefitTarget,setBenefitTarget]=useState<{shortcut?:BenefitsShortcut;month?:string}>({});
  useEffect(()=>{
    const pop=()=>{setOpenPayrollImport(false);setRoute(routeFromPath());setBenefitTarget(benefitDestination());};
    setBenefitTarget(benefitDestination());
    window.addEventListener("popstate",pop);
    return()=>window.removeEventListener("popstate",pop);
  },[]);
  const onImport=()=>{setOpenPayrollImport(true);history.pushState({},"","/payroll");setRoute("payroll")};
  const navigate=(next:AppRoute)=>{setOpenPayrollImport(false);setBenefitTarget(benefitDestination());setRoute(next)};
  const openPage=(next:AppRoute)=>{history.pushState({},"",next==="dashboard"?"/":`/${next}`);navigate(next);};
  const openReview=(shortcut:BenefitsShortcut,month:string)=>{
    history.pushState({},"",`/benefits?revisar=${shortcut}&mes=${month}`);
    navigate("benefits");
  };
  const page=route==="dashboard"?<DashboardPage navigate={openPage} onImport={onImport} onReview={openReview}/>:route==="payroll"?<PayrollPage initialTab={openPayrollImport?"imports":undefined}/>:route==="conferencia"?<PayrollAuditPage onImport={onImport}/>:route==="documents"?<EmployeeDocumentsPage/>:route==="pdfs"?<PdfToolsPage/>:route==="reports"?<ReportsPage/>:route==="history"?<HistoryPage/>:route==="users"?<UsersPage/>:route==="benefits"?<BenefitsPage key={`${benefitTarget.shortcut}:${benefitTarget.month}`} onImport={onImport} shortcut={benefitTarget.shortcut} reviewMonth={benefitTarget.month}/>:route==="escalas"?(
    ["ADMINISTRADOR","RH"].includes(user.role)?<SchedulesPage/>:<EmptyState title="Acesso restrito" description="A consulta de escalas está disponível para a equipe de RH." />
  ):route==="premiacao"?(
    ["ADMINISTRADOR","RH"].includes(user.role)?<PremiacaoPage/>:<EmptyState title="Acesso restrito" description="A consulta de premiações está disponível para a equipe de RH." />
  ):<SettingsPage/>;
  return <AppProvider user={user}><AppShell route={route} onNavigate={navigate}>{page}</AppShell><Toasts/></AppProvider>;
}
