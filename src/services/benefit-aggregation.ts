import { createSupabaseBrowserClient } from "../lib/supabase/client";
import type { AggregationBaseRecord, AggregationMonthlyRecord, EmployeeStatus } from "../types";

type AggregationUnitCoverage = {
  unit_id:string;sources:{type:"FALTA"|"ATESTADO"|"FERIAS";checked_at:string|null;source:string|null;issue:string|null;updated_through:string|null}[];
};
type AggregationSyncRun={id:string;status:"RUNNING"|"SUCCESS"|"PARTIAL"|"ERROR";started_at:string;completed_at:string|null;triggered_by_name:string;processed_count:number;warning_message:string|null;unit_coverage?:AggregationUnitCoverage[];checkpoint_version?:boolean};
export type AggregationSyncInfo={lastSuccess:AggregationSyncRun|null;latestAttempt:AggregationSyncRun|null};
export async function loadAggregationSyncInfo(competence:string):Promise<AggregationSyncInfo>{
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(competence))throw new Error("Competência inválida.");
  const db=createSupabaseBrowserClient(),fields="id,status,started_at,completed_at,triggered_by_name,processed_count,warning_message";
  const lastQuery=db.from("benefit_aggregation_sync_runs").select(fields).eq("competence",competence+"-01").eq("status","SUCCESS").not("completed_at","is",null).order("completed_at",{ascending:false}).order("id").limit(1).maybeSingle();
  const latestQuery=(columns:string)=>db.from("benefit_aggregation_sync_runs").select(columns).eq("competence",competence+"-01").order("started_at",{ascending:false}).order("id").limit(1).maybeSingle();
  const [last,latest]=await Promise.all([lastQuery,latestQuery(fields+",unit_coverage,checkpoint_version").then(result=>
    ["42703","PGRST204"].includes(result.error?.code??"")?latestQuery(fields):result,
  )]);
  if(last.error||latest.error)throw new Error(last.error?.message??latest.error!.message);
  return{lastSuccess:last.data as AggregationSyncRun|null,latestAttempt:latest.data as AggregationSyncRun|null};
}

type BaseRow = {
  id:string; source_label:string; company:string; city:string; employee_name:string; cpf:string;
  bank:string; base_value:number|string; notes:string; employee_id:string|null; source:"ARQUIVO"|"MANUAL";
  active_override:boolean|null; employees?:{status:EmployeeStatus;admission_date:string|null;termination_date:string|null}|null;
};
type MonthlyRow = {
  id:string; competence:string; aggregation_id:string; employee_id:string|null; cpf:string; employee_name:string;
  company:string; city:string; base_value:number|string; employment_status:EmployeeStatus|"NAO_LOCALIZADO";
  admission_date:string|null; termination_date:string|null; absence_days:number|string; medical_days:number|string;
  vacation_days:number|string; maintenance_vehicle_days:number|string; employment_days:number|string; payable_days:number|string; amount_due:number|string;
  calculation_note:string; synced_at:string;
  fleet_maintenance_days?:number|null; fleet_synced_at?:string|null; fleet_run_id?:string|null; maintenance_is_manual?:boolean;
};

const baseFromRow=(row:BaseRow):AggregationBaseRecord=>({
  id:row.id,sourceLabel:row.source_label,company:row.company,city:row.city,employeeName:row.employee_name,cpf:row.cpf,
  bank:row.bank,baseValue:Number(row.base_value??0),notes:row.notes??"",employeeId:row.employee_id,source:row.source,
  activeOverride:row.active_override,employeeStatus:row.employees?.status??null,
  admissionDate:row.employees?.admission_date??null,terminationDate:row.employees?.termination_date??null,
});
const monthlyFromRow=(row:MonthlyRow):AggregationMonthlyRecord=>({
  id:row.id,competence:row.competence.slice(0,7),aggregationId:row.aggregation_id,employeeId:row.employee_id,
  cpf:row.cpf,employeeName:row.employee_name,company:row.company,city:row.city,baseValue:Number(row.base_value??0),
  employmentStatus:row.employment_status,admissionDate:row.admission_date,terminationDate:row.termination_date,
  absenceDays:Number(row.absence_days??0),medicalDays:Number(row.medical_days??0),vacationDays:Number(row.vacation_days??0),
  maintenanceVehicleDays:Number(row.maintenance_vehicle_days??0),employmentDays:Number(row.employment_days??30),payableDays:Number(row.payable_days??30),amountDue:Number(row.amount_due??0),
  calculationNote:row.calculation_note??"",syncedAt:row.synced_at,
  fleetMaintenanceDays:row.fleet_maintenance_days??null,fleetSyncedAt:row.fleet_synced_at??null,
  fleetRunId:row.fleet_run_id??null,maintenanceIsManual:row.maintenance_is_manual??false,
});

export type AggregationDraft = { rows: AggregationMonthlyRecord[]; signature: string | null };
export async function loadAggregationDraft(competence: string): Promise<AggregationDraft> {
  const {data,error}=await createSupabaseBrowserClient().rpc("get_benefit_aggregation_draft",{p_competence:fleetCompetence(competence)});
  if(error?.code==="PGRST202")return {rows:await listAggregationMonthly(competence),signature:null};
  if(error)throw new Error(error.message);
  const draft=data as {rows:MonthlyRow[];signature:string};
  return {rows:draft.rows.map(monthlyFromRow).sort((a,b)=>a.employeeName.localeCompare(b.employeeName,"pt-BR")),signature:draft.signature};
}

export type AggregationClosing = {
  id:string; revision:number; row_count:number; approved_at:string; approved_by_name:string;
  reopened_at:string|null; reopened_by_name:string|null;
};
export async function listAggregationClosings(competence:string):Promise<AggregationClosing[]|null> {
  const {data,error}=await createSupabaseBrowserClient().from("benefit_aggregation_closings")
    .select("id,revision,row_count,approved_at,approved_by_name,reopened_at,reopened_by_name")
    .eq("competence",fleetCompetence(competence)).order("revision",{ascending:false});
  if(error?.code==="PGRST205"||error?.code==="42P01")return null;
  if(error)throw new Error(error.message);
  return (data??[]) as AggregationClosing[];
}
export async function changeAggregationClosing(competence:string,change:{signature:string}|{reopenId:string}) {
  const {error}=await createSupabaseBrowserClient().rpc("change_benefit_aggregation_closing",{
    p_competence:fleetCompetence(competence),p_signature:"signature" in change?change.signature:null,
    p_reopen_id:"reopenId" in change?change.reopenId:null,
  });
  if(error)throw new Error(error.message);
}

export async function loadApprovedAggregation(competence:string,id:string) {
  const {data,error}=await createSupabaseBrowserClient().from("benefit_aggregation_closings")
    .select("snapshot_rows,sources").eq("competence",fleetCompetence(competence)).eq("id",id).single();
  if(error)throw new Error(error.message);
  return {rows:(data.snapshot_rows as MonthlyRow[]).map(monthlyFromRow).sort((a,b)=>a.employeeName.localeCompare(b.employeeName,"pt-BR")),
    sources:data.sources as {payroll_sources:{file_name:string}[];quark_run?:{completed_at:string}|null;fleet_run?:{completed_at:string}|null}};
}

export type AggregationOverview = {rows:number;differences:number;approvedRevision:number|null};
export async function loadAggregationOverview(competence:string):Promise<AggregationOverview> {
  const {data,error}=await createSupabaseBrowserClient().rpc("get_aggregation_overview",{p_competence:fleetCompetence(competence)});
  if(error?.code==="PGRST202"){
    const rows=await listAggregationMonthly(competence);
    return {rows:rows.length,differences:rows.filter(row=>Math.abs(row.baseValue-row.amountDue)>0.005).length,approvedRevision:null};
  }
  if(error)throw new Error(error.message);
  return data as AggregationOverview;
}

export async function listAggregationBase():Promise<AggregationBaseRecord[]>{
  const supabase=createSupabaseBrowserClient();
  const {data,error}=await supabase.from("benefit_aggregation_base")
    .select("id,source_label,company,city,employee_name,cpf,bank,base_value,notes,employee_id,source,active_override,employees(status,admission_date,termination_date)")
    .order("employee_name");
  if(error)throw error;
  return ((data??[]) as unknown as BaseRow[]).map(baseFromRow);
}

export async function saveAggregationBase(record:Partial<AggregationBaseRecord>&{employeeName:string;cpf:string;company:string;city:string;baseValue:number}){
  const supabase=createSupabaseBrowserClient();
  const payload={
    source_label:record.sourceLabel??[record.company,record.city].filter(Boolean).join(" "),
    company:record.company.trim().toUpperCase(),
    city:record.city.trim().toUpperCase(),
    employee_name:record.employeeName.trim().toUpperCase(),
    cpf:record.cpf.replace(/\D/g,""),
    bank:(record.bank??"").trim().toUpperCase(),
    base_value:Number(record.baseValue)||0,
    notes:(record.notes??"").trim(),
    active_override:record.activeOverride??null,
    source:record.source??"MANUAL",
  };
  if(record.id){
    const {error}=await supabase.from("benefit_aggregation_base").update(payload).eq("id",record.id);
    if(error)throw error;
  }else{
    const {error}=await supabase.from("benefit_aggregation_base").insert(payload);
    if(error)throw error;
  }
}

export async function upsertAggregationBase(records:Array<{sourceLabel:string;company:string;city:string;employeeName:string;cpf:string;bank:string;baseValue:number;notes:string}>){
  const supabase=createSupabaseBrowserClient();
  const payload=records.map(record=>({
    source_label:record.sourceLabel,company:record.company,city:record.city,employee_name:record.employeeName,
    cpf:record.cpf.replace(/\D/g,""),bank:record.bank,base_value:record.baseValue,notes:record.notes,source:"ARQUIVO",
  }));
  for(let index=0;index<payload.length;index+=100){
    const {error}=await supabase.from("benefit_aggregation_base").upsert(payload.slice(index,index+100),{onConflict:"cpf"});
    if(error)throw error;
  }
}

export async function listAggregationMonthly(competence:string):Promise<AggregationMonthlyRecord[]>{
  const supabase=createSupabaseBrowserClient();
  const month=competence.match(/^\d{4}-\d{2}$/)?.[0];
  if(!month)return [];
  const [monthly,fleet,manual]=await Promise.all([
    supabase.from("benefit_aggregation_monthly").select("*").eq("competence",month+"-01").order("employee_name"),
    supabase.from("benefit_aggregation_fleet_days").select("aggregation_id,days,synced_at,run_id").eq("competence",month+"-01"),
    supabase.from("benefit_aggregation_monthly_overrides").select("aggregation_id").eq("competence",month+"-01"),
  ]);
  if(monthly.error||fleet.error||manual.error)throw monthly.error??fleet.error??manual.error;
  const fleetById=new Map((fleet.data??[]).map(row=>[row.aggregation_id,row]));
  const manualIds=new Set((manual.data??[]).map(row=>row.aggregation_id));
  return ((monthly.data??[]) as MonthlyRow[]).map(row=>({
    ...monthlyFromRow(row),fleetMaintenanceDays:fleetById.get(row.aggregation_id)?.days??null,
    fleetSyncedAt:fleetById.get(row.aggregation_id)?.synced_at??null,
    fleetRunId:fleetById.get(row.aggregation_id)?.run_id??null,
    maintenanceIsManual:manualIds.has(row.aggregation_id),
  }));
}

export type FleetSyncRun={id:string;status:"RUNNING"|"SUCCESS"|"ERROR";started_at:string;completed_at:string|null;triggered_by_name:string;processed_count:number;manual_preserved_count:number;warning_message:string|null;error_message:string|null};
export type FleetSyncInfo={configured:boolean;lastSuccess:FleetSyncRun|null;latestAttempt:FleetSyncRun|null};
const fleetCompetence=(value:string)=>{
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(value))throw new Error("Competência inválida.");
  return value+"-01";
};
export async function loadFleetSyncInfo(competence:string):Promise<FleetSyncInfo>{
  const {data,error}=await createSupabaseBrowserClient().rpc("benefit_frota_sync_status",{p_competence:fleetCompetence(competence)});
  if(error)throw error;
  const result=data as {configured:boolean;last_success:FleetSyncRun|null;latest_attempt:FleetSyncRun|null};
  return {configured:result.configured===true,lastSuccess:result.last_success,latestAttempt:result.latest_attempt};
}
export async function syncFleetMaintenance(competence:string){
  const {data,error}=await createSupabaseBrowserClient().rpc("sync_benefit_frota_maintenance",{p_competence:fleetCompetence(competence)});
  if(error)throw error;
  const result=data as {ok:boolean;rows:number;manual_preserved:number;warning:string|null;error?:string};
  if(!result?.ok)throw new Error(result?.error??"Não foi possível atualizar os dias da Frota.");
  return result;
}
export async function useFleetMaintenance(competence:string,aggregationId:string){
  const {error}=await createSupabaseBrowserClient().rpc("use_benefit_frota_maintenance",{p_competence:fleetCompetence(competence),p_aggregation_id:aggregationId});
  if(error)throw error;
}

export async function saveAggregationMaintenance(competence:string,aggregationId:string,days:number){
  const {data,error}=await createSupabaseBrowserClient().rpc("confirm_benefit_aggregation_maintenance",{
    p_competence:fleetCompetence(competence),p_aggregation_id:aggregationId,p_days:days,
  });
  if(error?.code==="PGRST202")throw new Error("A confirmação de ajustes precisa ser instalada no Supabase do RH.");
  if(error)throw new Error(error.message);
  return data as {ok?:boolean;rows?:number;maintenanceVehicleDays?:number};
}

export type AggregationMaintenanceChange={
  id:string;
  event_kind:"MANUAL"|"FROTA"|"USAR_FROTA"|"INICIAL_FROTA"|"INICIAL_MANUAL"|"ULTIMA_CONSULTA";
  previous_days:number|null;
  new_days:number;
  previous_source:"MANUAL"|"FROTA"|"SEM_AJUSTE"|null;
  recorded_by_name:string|null;
  recorded_at:string;
  fleet_run_id:string|null;
  source_as_of:string|null;
  manual_preserved:boolean;
};

export async function listAggregationMaintenanceHistory(item:AggregationMonthlyRecord){
  const month=fleetCompetence(item.competence);
  const supabase=createSupabaseBrowserClient();
  const history:AggregationMaintenanceChange[]=[];
  const pageSize=500;
  for(let offset=0;;offset+=pageSize){
    const {data,error}=await supabase.from("benefit_aggregation_maintenance_history")
      .select("id,event_kind,previous_days,new_days,previous_source,recorded_by_name,recorded_at,fleet_run_id,source_as_of,manual_preserved")
      .eq("competence",month).eq("aggregation_id",item.aggregationId)
      .order("recorded_at",{ascending:false}).order("id",{ascending:false})
      .range(offset,offset+pageSize-1);
    if(["PGRST205","42P01","42703"].includes(error?.code??""))throw new Error("Atualize o histórico de manutenção no Supabase do RH para consultar as origens.");
    if(error)throw new Error(error.message);
    const page=(data??[]) as AggregationMaintenanceChange[];
    history.push(...page);
    if(page.length<pageSize)break;
  }
  // Uma reconsulta com os mesmos dias atualiza a linha, sem gerar outro ajuste.
  // Usa a execução específica do colaborador, inclusive quando outra consulta o ignorou por conflito.
  const hasSync=history.some(change=>change.fleet_run_id===item.fleetRunId &&
    (change.event_kind==="FROTA"||change.event_kind==="INICIAL_FROTA"));
  if(item.fleetRunId && item.fleetSyncedAt && item.fleetMaintenanceDays!=null && !hasSync){
    const {data}=await supabase.from("benefit_aggregation_fleet_sync_runs")
      .select("triggered_by_name,source_as_of")
      .eq("id",item.fleetRunId).eq("competence",month).eq("status","SUCCESS").maybeSingle();
    // A linha da apuração já comprova data e valor, mesmo se o nome estiver indisponível.
    history.push({
      id:item.fleetRunId,event_kind:"ULTIMA_CONSULTA",previous_days:null,previous_source:null,
      new_days:item.fleetMaintenanceDays,recorded_by_name:data?.triggered_by_name??null,
      recorded_at:item.fleetSyncedAt,fleet_run_id:item.fleetRunId,source_as_of:data?.source_as_of??null,manual_preserved:false,
    });
    history.sort((a,b)=>Date.parse(b.recorded_at)-Date.parse(a.recorded_at));
  }
  return history;
}

function safeSheetName(value:string,fallback:string){
  const invalid="\\/?*[]:";
  const clean=[...value].map(char=>invalid.includes(char)?" ":char).join("").replace(/\s+/g," ").trim()||fallback;
  return clean.slice(0,31);
}
export async function exportAggregationPaymentExcel(rows:AggregationMonthlyRecord[],competence:string,revision?:number){
  if(!rows.length)throw new Error("Não há pagamentos para exportar com os filtros atuais.");
  const XLSX=await import("xlsx");
  const workbook=XLSX.utils.book_new();
  workbook.Props={Author:"RH TechNET",Company:"TechNET",Title:"Pagamento de Agregamento "+competence+(revision===undefined?"":" · versão "+revision)};
  const grouped=new Map<string,AggregationMonthlyRecord[]>();
  for(const row of rows){
    const key=row.company.trim()||"SEM EMPRESA";
    if(!grouped.has(key))grouped.set(key,[]);
    grouped.get(key)!.push(row);
  }
  const usedNames=new Set<string>();
  for(const [company,companyRows] of [...grouped.entries()].sort(([a],[b])=>a.localeCompare(b,"pt-BR"))){
    const data=companyRows.slice().sort((a,b)=>a.employeeName.localeCompare(b.employeeName,"pt-BR")).map(row=>[
      row.cpf.replace(/\D/g,"").padStart(11,"0"),
      Number(row.amountDue.toFixed(2)),
    ]);
    const worksheet=XLSX.utils.aoa_to_sheet([["CPF","Valor a receber"],...data]);
    worksheet["!cols"]=[{wch:16},{wch:18}];
    worksheet["!autofilter"]={ref:"A1:B"+(data.length+1)};
    for(let rowIndex=2;rowIndex<=data.length+1;rowIndex+=1){
      const cpfCell=worksheet["A"+rowIndex];
      if(cpfCell){cpfCell.t="s";cpfCell.z="@";cpfCell.v=String(cpfCell.v??"").padStart(11,"0")}
      const valueCell=worksheet["B"+rowIndex];
      if(valueCell){valueCell.t="n";valueCell.z="#,##0.00"}
    }
    let sheetName=safeSheetName(company,"EMPRESA"),suffix=2;
    while(usedNames.has(sheetName)){sheetName=safeSheetName(company+" "+suffix,"EMPRESA");suffix+=1}
    usedNames.add(sheetName);
    XLSX.utils.book_append_sheet(workbook,worksheet,sheetName);
  }
  const output=XLSX.write(workbook,{type:"array",bookType:"xlsx",compression:true});
  const {downloadFile}=await import("../utils/download");
  downloadFile(output,"pagamento_agregamento_"+competence+(revision===undefined?"":"_v"+revision)+".xlsx","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}
export async function syncAggregationMonth(competence:string,retryFrom?:string){
  const supabase=createSupabaseBrowserClient();
  const {data,error}=await supabase.functions.invoke("sync-benefit-aggregation",{body:{competence,...(retryFrom?{retryFrom}:{})}});
  if(error){
    const context=(error as {context?:unknown}).context;
    if(context instanceof Response){
      try{
        const payload=await context.clone().json() as {error?:string;message?:string;espelhoError?:string};
        const detail=payload.error??payload.message??payload.espelhoError;
        if(detail)throw new Error(detail);
      }catch(parsed){
        if(parsed instanceof Error&&parsed.message!==error.message)throw parsed;
      }
    }
    throw error;
  }
  const body=(data??{}) as {ok?:boolean;error?:string;rows?:number;events?:number;faltas?:number;atestados?:number;ferias?:number;partial?:boolean;pendingUnits?:number;warnings?:string[]};
  if(!body.ok)throw new Error(body.error??"Não foi possível atualizar o Agregamento pelo QuarkRH.");
  return body;
}
