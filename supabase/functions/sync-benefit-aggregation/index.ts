import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.114.0";
import { createMealRequester, quarkRosterKey, QuarkHttpError, type MealRequester } from "../sync-benefit-meal/quark.ts";

const PROD_ORIGIN="https://administrativo.clarotechnet.com.br";
const allowedOrigins=new Set([PROD_ORIGIN,"http://localhost:3000","http://localhost:5173"]);
const defaultApiUrl="https://api.quark.tec.br/rh/ext";
type Obj=Record<string,unknown>;
type EventType="FALTA"|"ATESTADO"|"FERIAS";
type EventRow={cpf:string;event_type:EventType;source_event_id:string;start_date:string;end_date:string;days:number;hours:number;description:string};
type SourceCheckpoint = {
  events:EventRow[];
  checked_at:string|null;
  source?:"QUARK_API"|"GOOGLE_SHEETS";
  issue?:string;
  checked_employees?:string[];
  updated_through?:string;
};
type UnitCheckpoint = Partial<Record<EventType, SourceCheckpoint>>;
const eventTypes:readonly EventType[] = ["FALTA","ATESTADO","FERIAS"];

const asObj=(v:unknown):Obj=>v&&typeof v==="object"&&!Array.isArray(v)?v as Obj:{};
const asText=(v:unknown)=>typeof v==="string"||typeof v==="number"?String(v).trim():"";
const asNumber=(v:unknown)=>{const n=Number(v);return Number.isFinite(n)?n:0};
function extractList(value:unknown):Obj[]{
  if(Array.isArray(value)){
    if(value.some(item=>!item||typeof item!=="object"||Array.isArray(item)))throw new Error("Lista QuarkRH com registros inválidos.");
    return value as Obj[];
  }
  const o=asObj(value);
  for(const key of ["dados","content","data","items","results","result","records","registros","lista","colaboradores","espelhos","espelhosPonto","dias"]){
    if(Array.isArray(o[key]))return extractList(o[key]);
  }
  for(const nested of Object.values(o))if(nested&&typeof nested==="object"&&!Array.isArray(nested)){
    try{return extractList(nested)}catch{ /* Try the next list wrapper. */ }
  }
  throw new Error("Lista não reconhecida na resposta do QuarkRH.");
}
function cors(request:Request){
  const origin=request.headers.get("origin")??"";
  return {"Access-Control-Allow-Origin":allowedOrigins.has(origin)?origin:PROD_ORIGIN,
    "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
}
const json=(request:Request,body:unknown,status=200)=>new Response(JSON.stringify(body),{
  status,headers:{...cors(request),"Content-Type":"application/json"}
});
function parseDate(value:unknown){
  const s=asText(value);
  let m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);if(m)return `${m[1]}-${m[2]}-${m[3]}`;
  m=s.match(/^(\d{2})[/-](\d{2})[/-](\d{4})/);if(m)return `${m[3]}-${m[2]}-${m[1]}`;
  return"";
}
function monthBounds(competence:string){
  const m=competence.match(/^(\d{4})-(\d{2})$/);if(!m)throw new Error("Competência inválida. Use AAAA-MM.");
  const year=Number(m[1]),month=Number(m[2]);if(month<1||month>12)throw new Error("Competência inválida.");
  const last=new Date(Date.UTC(year,month,0)).getUTCDate(),lastText=String(last).padStart(2,"0");
  return{start:`${m[1]}-${m[2]}-01`,end:`${m[1]}-${m[2]}-${lastText}`,
    apiStart:`01-${m[2]}-${m[1]}`,apiEnd:`${lastText}-${m[2]}-${m[1]}`,
    espelhoStart:`01/${m[2]}/${m[1]}`,espelhoEnd:`${lastText}/${m[2]}/${m[1]}`};
}
function overlapDays(start:string,end:string,monthStart:string,monthEnd:string){
  const a=Math.max(Date.parse(start+"T00:00:00Z"),Date.parse(monthStart+"T00:00:00Z"));
  const b=Math.min(Date.parse(end+"T00:00:00Z"),Date.parse(monthEnd+"T00:00:00Z"));
  return b<a?0:Math.round((b-a)/86400000)+1;
}
function eventDays(row:Obj,start:string,end:string,bounds:ReturnType<typeof monthBounds>){
  const overlap=overlapDays(start,end,bounds.start,bounds.end);if(overlap<=0)return 0;
  const explicit=asNumber(row.totalDias??row.quantidadeDias);
  return Math.min(30,explicit>0?Math.min(explicit,overlap):overlap);
}
async function paged(request:MealRequester,unit:string,path:(page:number)=>string,max=100){
  const out:Obj[]=[];
  for(let page=1;page<=max;page++){
    const payload=await request(path(page),unit);
    const rows=extractList(payload);
    const pages=findPositiveIntDeep(payload,new Set(["TOTALPAGINAS","TOTALPAGES","QUANTIDADEPAGINAS","PAGES"]));
    out.push(...rows);
    if(pages?page>=pages:rows.length<100)return out;
  }
  throw new Error("Consulta QuarkRH incompleta: limite de páginas atingido.");
}
function normalizeApiToken(value:unknown){
  return asText(value).normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-zA-Z0-9]+/g,"").toUpperCase();
}
function durationMinutes(value:unknown){
  const raw=asText(value).replace("−","-").replace("–","-");
  if(!raw)return 0;
  const clock=raw.match(/^(-)?(\d{1,6}):(\d{2})(?::(\d{2}))?$/);
  if(clock){
    const sign=clock[1]?-1:1,h=Number(clock[2]),m=Number(clock[3]),s=Number(clock[4]??0);
    if(m>59||s>59)return 0;
    return sign*(h*60+m+(s>=30?1:0));
  }
  const iso=raw.match(/^(-)?PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if(iso){
    const sign=iso[1]?-1:1,h=Number(iso[2]??0),m=Number(iso[3]??0),s=Number(iso[4]??0);
    return sign*(h*60+m+Math.round(s/60));
  }
  const numeric=Number(raw.replace(",","."));
  return Number.isFinite(numeric)?numeric:0;
}
function findPositiveIntDeep(value:unknown,keys:Set<string>):number{
  if(!value||typeof value!=="object"||Array.isArray(value))return 0;
  const obj=value as Obj;
  for(const [key,item] of Object.entries(obj)){
    if(keys.has(normalizeApiToken(key))){
      const n=Number(item);if(Number.isInteger(n)&&n>0)return n;
    }
  }
  for(const item of Object.values(obj)){
    const n=findPositiveIntDeep(item,keys);if(n>0)return n;
  }
  return 0;
}
function collectDailyAbsences(payload:unknown,unit:string,employeeMap:Map<string,string>,bounds:ReturnType<typeof monthBounds>){
  const events:EventRow[]=[];const seen=new Set<string>();
  const walk=(value:unknown,parentExternalId="")=>{
    if(Array.isArray(value)){for(const item of value)walk(item,parentExternalId);return}
    if(!value||typeof value!=="object")return;
    const obj=value as Obj;let externalId=parentExternalId;
    const collaborator=asObj(obj.colaborador);
    externalId=asText(collaborator.id)||asText(obj.colaboradorId)||asText(obj.colaborador_id)||asText(obj.idColaborador)||externalId;
    const day=parseDate(obj.dia);
    const discountType=normalizeApiToken(obj.tipoDesconto);
    const absenceMinutes=durationMinutes(obj.horasAusencia);
    if(day&&day>=bounds.start&&day<=bounds.end&&discountType==="FALTA"&&absenceMinutes!==0&&externalId){
      const cpf=employeeMap.get(externalId);
      const sourceId=`espelho:${unit}:${externalId}:${day}`;
      if(cpf&&!seen.has(sourceId)){
        seen.add(sourceId);
        events.push({cpf,event_type:"FALTA",source_event_id:sourceId,start_date:day,end_date:day,days:1,
          hours:Math.round(Math.abs(absenceMinutes)/60*100)/100,
          description:`Falta no Espelho de Ponto do QuarkRH (${asText(obj.horasAusencia)||"duração informada"})`});
      }
    }
    for(const item of Object.values(obj))if(item&&typeof item==="object")walk(item,externalId);
  };
  walk(payload);return events;
}
function parseCsv(text:string){
  const rows:string[][]=[];let row:string[]=[],cell="",quoted=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'&&text[i+1]==='"'){cell+='"';i+=1}
      else if(ch==='"')quoted=false;
      else cell+=ch;
    }else if(ch==='"')quoted=true;
    else if(ch===","){row.push(cell);cell=""}
    else if(ch==="\n"){row.push(cell.replace(/\r$/,""));rows.push(row);row=[];cell=""}
    else cell+=ch;
  }
  if(cell||row.length){row.push(cell.replace(/\r$/,""));rows.push(row)}
  return rows;
}
async function fetchSheetFaltas(sheetId:string,byUnit:Map<string,Map<string,string>>,bounds:ReturnType<typeof monthBounds>){
  if(!sheetId)throw new Error("QUARK_FALTAS_SHEET_ID não configurado.");
  const url=`https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv&sheet=faltas`;
  const response=await fetch(url,{headers:{"Accept":"text/csv","User-Agent":"RH-Control-Aggregation/2.0"},signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw new Error(`Google Sheets respondeu HTTP ${response.status} ao consultar a aba faltas.`);
  const rows=parseCsv(await response.text());if(rows.length<2)throw new Error("A aba faltas do Google Sheets está vazia.");
  const headers=rows[0].map(h=>normalizeApiToken(h)),idx=(name:string)=>headers.indexOf(normalizeApiToken(name));
  const unitIdx=idx("Unidade_ID"),employeeIdx=idx("Colaborador_ID"),dayIdx=idx("Dia"),faltasIdx=idx("Faltas");
  if([unitIdx,employeeIdx,dayIdx,faltasIdx].some(i=>i<0))throw new Error("A aba faltas não possui o layout esperado.");
  const bySheetUnit=new Map<string,{events:EventRow[];latestDate:string}>();
  const seen=new Set<string>();
  for(const row of rows.slice(1)){
    const unit=asText(row[unitIdx]),externalId=asText(row[employeeIdx]),day=parseDate(row[dayIdx]);
    if(!byUnit.has(unit)||!externalId||!day||day<bounds.start||day>bounds.end)continue;
    const cpf=byUnit.get(unit)?.get(externalId);if(!cpf)continue;
    const result=bySheetUnit.get(unit)??{events:[],latestDate:day};
    if(day>result.latestDate)result.latestDate=day;
    bySheetUnit.set(unit,result);
    const minutes=durationMinutes(row[faltasIdx]);if(minutes===0)continue;
    const sourceId=`faltas-sheet:${unit}:${externalId}:${day}`;if(seen.has(sourceId))continue;seen.add(sourceId);
    result.events.push({cpf,event_type:"FALTA",source_event_id:sourceId,start_date:day,end_date:day,days:1,
      hours:Math.round(Math.abs(minutes)/60*100)/100,description:`Falta importada da aba faltas (${asText(row[faltasIdx])})`});
  }
  return bySheetUnit;
}
async function fetchEspelhoFaltas(request:MealRequester,unit:string,employeeMap:Map<string,string>,bounds:ReturnType<typeof monthBounds>){
  const events:EventRow[]=[];const seen=new Set<string>();
  const dateFormats:[string,string][]=[["inicio","fim"],["dataInicio","dataFim"],["dataInicial","dataFinal"]];
  let dateKeys:[string,string]|null=null;let firstPayload:unknown=null;const errors:string[]=[];
  for(const keys of dateFormats){
    const query=new URLSearchParams({page:"0",size:"50",[keys[0]]:bounds.espelhoStart,[keys[1]]:bounds.espelhoEnd});
    try{firstPayload=await request(`/v1/frequencias/espelho-ponto?${query}`,unit);dateKeys=keys;break}
    catch(error){
      if(!(error instanceof QuarkHttpError)||![400,422].includes(error.status))throw error;
      errors.push(error.message);
    }
  }
  if(!dateKeys||firstPayload===null)throw new Error(`Espelho de Ponto indisponível. ${errors.join(" | ").slice(0,900)}`);
  const append=(payload:unknown)=>{
    for(const event of collectDailyAbsences(payload,unit,employeeMap,bounds)){
      if(event.source_event_id&&!seen.has(event.source_event_id)){seen.add(event.source_event_id);events.push(event)}
    }
  };
  append(firstPayload);
  const totalPages=findPositiveIntDeep(firstPayload,new Set(["TOTALPAGINAS","TOTALPAGES","QUANTIDADEPAGINAS","PAGES"]));
  let count=extractList(firstPayload).length;
  for(let page=1;totalPages?page<totalPages:count>=50;page++){
    if(page>=100)throw new Error("Espelho de ponto incompleto: limite de páginas atingido.");
    const query=new URLSearchParams({page:String(page),size:"50",[dateKeys[0]]:bounds.espelhoStart,[dateKeys[1]]:bounds.espelhoEnd});
    const payload=await request(`/v1/frequencias/espelho-ponto?${query}`,unit);
    count=extractList(payload).length;
    append(payload);
  }
  return events;
}
async function fetchMedical(request:MealRequester,unit:string,employeeMap:Map<string,string>,bounds:ReturnType<typeof monthBounds>){
  const events:EventRow[]=[];const rows=await paged(request,unit,page=>`/v1/saude-ocupacional/atestado-medico?page=${page}&size=100`);
  for(const row of rows){
    const externalId=asText(asObj(row.colaborador).id),cpf=employeeMap.get(externalId);if(!cpf)continue;
    const start=parseDate(row.dataAtestado),end=parseDate(row.dataTerminoAtestado)||start;if(!start||!end)continue;
    const days=eventDays(row,start,end,bounds);if(days<=0)continue;
    events.push({cpf,event_type:"ATESTADO",source_event_id:asText(row.id),start_date:start,end_date:end,days,
      hours:asNumber(row.quantidadeHoras),description:asText(asObj(row.tipo).nome)||asText(asObj(row.tipo).denominacao)||"Atestado"});
  }
  return events;
}
async function fetchVacations(request:MealRequester,unit:string,employees:Map<string,string>,bounds:ReturnType<typeof monthBounds>,deadline:number,prior?:SourceCheckpoint):Promise<SourceCheckpoint>{
  const checked=new Set(prior?.checked_employees??[]);
  const events=[...(prior?.events??[])];
  let issue="";
  for(const [externalId,cpf] of employees){
    if(checked.has(externalId))continue;
    if(Date.now()>=deadline){issue="Tempo limite da consulta atingido.";break;}
    try{
      const rows=await paged(request,unit,page=>`/v1/ferias/${encodeURIComponent(externalId)}?page=${page}`,20);
      for(const row of rows){
        const start=parseDate(row.inicio),end=parseDate(row.fim)||start;if(!start||!end)continue;
        const days=eventDays(row,start,end,bounds);if(days<=0)continue;
        events.push({cpf,event_type:"FERIAS",source_event_id:asText(row.id),start_date:start,end_date:end,days,
          hours:0,description:asText(asObj(row.tipo).denominacao)||"Férias"});
      }
      checked.add(externalId);
    }catch(error){issue=error instanceof Error?error.message:"Consulta de férias indisponível.";}
  }
  const complete=checked.size===employees.size;
  return {events,checked_employees:[...checked],checked_at:complete?new Date().toISOString():null,
    source:"QUARK_API",issue:complete?undefined:`${employees.size-checked.size} vínculo(s) pendente(s). ${issue}`};
}
async function fetchSource(load:()=>Promise<EventRow[]>):Promise<SourceCheckpoint>{
  try{return {events:await load(),checked_at:new Date().toISOString(),source:"QUARK_API"};}
  catch(error){return {events:[],checked_at:null,issue:error instanceof Error?error.message:"Consulta indisponível."};}
}
Deno.serve(async(request:Request)=>{
  if(request.method==="OPTIONS")return new Response("ok",{headers:cors(request)});
  if(request.method!=="POST")return json(request,{error:"Método não permitido."},405);
  const authorization=request.headers.get("Authorization");
  if(!authorization?.startsWith("Bearer "))return json(request,{error:"Não autenticado."},401);
  const body=await request.json().catch(()=>null) as {competence?:string;retryFrom?:string}|null;
  const competence=asText(body?.competence),retryFrom=body?.retryFrom;
  if(retryFrom!==undefined&&!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(retryFrom)){
    return json(request,{error:"Selecione uma tentativa válida para continuar."},400);
  }
  let bounds;
  try{bounds=monthBounds(competence)}catch(e){return json(request,{error:e instanceof Error?e.message:"Competência inválida."},400)}

  const supabaseUrl=Deno.env.get("SUPABASE_URL")??"",anonKey=Deno.env.get("SUPABASE_ANON_KEY")??"",
    serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
  const quarkToken=Deno.env.get("QUARK_AUTH_TOKEN")?.trim()??"",
    quarkBase=(Deno.env.get("QUARK_API_URL")?.trim()||defaultApiUrl).replace(/\/$/,""),
    faltasSheetId=Deno.env.get("QUARK_FALTAS_SHEET_ID")?.trim()??"";
  if(!quarkToken)return json(request,{error:"QUARK_AUTH_TOKEN não configurado."},503);
  const token=authorization.slice(7);
  const userClient=createClient(supabaseUrl,anonKey,{global:{headers:{Authorization:authorization}}});
  const {data:{user},error:userError}=await userClient.auth.getUser(token);
  if(userError||!user)return json(request,{error:"Sessão inválida."},401);
  const admin=createClient(supabaseUrl,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:profile}=await admin.from("profiles").select("full_name,role,status").eq("id",user.id).single();
  if(!profile||profile.status!=="ATIVO"||!["ADMINISTRADOR","RH"].includes(profile.role))return json(request,{error:"Acesso negado."},403);
  let runId:string|null=null;
  try{
    const {error:expired}=await admin.from("benefit_aggregation_sync_runs")
      .update({status:"ERROR",completed_at:new Date().toISOString(),error_message:"A consulta foi interrompida antes de concluir."})
      .eq("competence",bounds.start).eq("status","RUNNING").eq("checkpoint_version",true)
      .lt("started_at",new Date(Date.now()-5*60000).toISOString());
    if(expired)throw expired;
    const latestRun=()=>admin.from("benefit_aggregation_sync_runs").select("id,status")
      .eq("competence",bounds.start).eq("checkpoint_version",true).neq("status","RUNNING")
      .order("started_at",{ascending:false}).order("id").limit(1).maybeSingle();
    const priorUnits=new Map<string,{roster_key:string;result:UnitCheckpoint}>();
    if(retryFrom){
      const {data:prior,error}=await latestRun();
      if(error)throw error;
      if(prior?.id!==retryFrom||!["PARTIAL","ERROR"].includes(prior.status)){
        return json(request,{error:"A apuração mudou. Recarregue a última consulta antes de tentar novamente."},409);
      }
      const {data,error:unitsError}=await admin.from("benefit_aggregation_quark_units").select("unit_id,roster_key,result").eq("run_id",retryFrom);
      if(unitsError)throw unitsError;
      for(const unit of data??[])priorUnits.set(unit.unit_id,unit);
    }
    const {data:run,error:runError}=await admin.from("benefit_aggregation_sync_runs").insert({
      competence:bounds.start,status:"RUNNING",checkpoint_version:true,triggered_by:user.id,triggered_by_name:profile.full_name,
    }).select("id").single();
    if(runError?.code==="23505")return json(request,{error:"Já existe uma consulta em andamento nesta competência."},409);
    if(runError)throw runError;
    runId=run.id;
    if(retryFrom){
      const latest=await latestRun();
      if(latest.error)throw latest.error;
      if(latest.data?.id!==retryFrom)throw new Error("A apuração mudou. Recarregue a última consulta.");
    }

    const byUnit=new Map<string,Map<string,string>>();
    let unlinked=0;
    for(let offset=0;;offset+=1000){
      const {data,error}=await admin.from("benefit_aggregation_base")
        .select("id,cpf,employees(external_id,external_unit_id)").order("id").range(offset,offset+999)
        .overrideTypes<{id:string;cpf:string;employees:{external_id:string|null;external_unit_id:string|null}|null}[],{merge:false}>();
      if(error)throw error;
      for(const row of data??[]){
        const unit=asText(row.employees?.external_unit_id),external=asText(row.employees?.external_id);
        if(!unit||!external){unlinked++;continue;}
        const employees=byUnit.get(unit)??new Map<string,string>();
        if(employees.has(external))throw new Error("Vínculo QuarkRH duplicado no cadastro de Agregamento.");
        employees.set(external,row.cpf);
        byUnit.set(unit,employees);
      }
      if(!data||data.length<1000)break;
    }
    const warnings:string[]=[];
    if(unlinked)warnings.push(`${unlinked} agregado(s) sem vínculo QuarkRH.`);
    if(!byUnit.size)warnings.push("Nenhuma unidade tem vínculos QuarkRH na base de Agregamento.");

    const checkpoints=new Map<string,{roster_key:string;result:UnitCheckpoint}>();
    const persist=async(unit:string,checkpoint:{roster_key:string;result:UnitCheckpoint})=>{
      const {error}=await admin.from("benefit_aggregation_quark_units")
        .upsert({run_id:runId,unit_id:unit,...checkpoint},{onConflict:"run_id,unit_id"});
      if(error)throw error;
    };
    for(const [unit,employees] of byUnit){
      const rosterKey=await quarkRosterKey(employees);
      const previous=priorUnits.get(unit);
      const result=previous?.roster_key===rosterKey?{...previous.result}:{};
      checkpoints.set(unit,{roster_key:rosterKey,result});
    }
    const reusable=[...checkpoints].filter(([,checkpoint])=>Object.keys(checkpoint.result).length);
    if(reusable.length){
      const {error}=await admin.from("benefit_aggregation_quark_units").insert(reusable.map(([unit,checkpoint])=>({
        run_id:runId,unit_id:unit,...checkpoint,
      })));
      if(error)throw error;
    }
    const deadline=Date.now()+105000,query=createMealRequester({base:quarkBase,token:quarkToken,deadline,intervalMs:300});
    for(const [unit,employees] of byUnit){
      const checkpoint=checkpoints.get(unit)!;
      const {result}=checkpoint;
      if(!result.FALTA?.checked_at)result.FALTA=await fetchSource(()=>fetchEspelhoFaltas(query,unit,employees,bounds));
      if(!result.ATESTADO?.checked_at)result.ATESTADO=await fetchSource(()=>fetchMedical(query,unit,employees,bounds));
      await persist(unit,checkpoint);
    }
    for(const [unit,employees] of byUnit){
      const checkpoint=checkpoints.get(unit)!;
      if(!checkpoint.result.FERIAS?.checked_at){
        checkpoint.result.FERIAS=await fetchVacations(query,unit,employees,bounds,deadline,checkpoint.result.FERIAS);
        await persist(unit,checkpoint);
      }
    }
    const missingAbsences=new Map([...byUnit].filter(([unit])=>!checkpoints.get(unit)?.result.FALTA?.checked_at));
    if(faltasSheetId&&missingAbsences.size){
      let fallback:Awaited<ReturnType<typeof fetchSheetFaltas>>|undefined;
      try{fallback=await fetchSheetFaltas(faltasSheetId,missingAbsences,bounds);}
      catch(error){warnings.push(error instanceof Error?error.message:"A planilha de faltas também está indisponível.");}
      for(const [unit,sheet] of fallback??[]){
        const checkpoint=checkpoints.get(unit)!;
        checkpoint.result.FALTA={events:sheet.events,source:"GOOGLE_SHEETS",checked_at:new Date().toISOString(),updated_through:sheet.latestDate};
        await persist(unit,checkpoint);
      }
    }
    const coverage=[...checkpoints].map(([unit,checkpoint])=>({
      unit_id:unit,
      sources:eventTypes.map(type=>{
        const result=checkpoint.result[type];
        if(!result?.checked_at)warnings.push(`Unidade ${unit} · ${type}: ${result?.issue??"Consulta pendente."}`);
        if(result?.updated_through)warnings.push(`Unidade ${unit} · faltas da planilha até ${result.updated_through.split("-").reverse().join("/")}.`);
        return {type,checked_at:result?.checked_at??null,source:result?.source??null,issue:result?.issue??null,updated_through:result?.updated_through??null};
      }),
    }));
    const pendingUnits=coverage.filter(unit=>unit.sources.some(source=>!source.checked_at)).length;
    const partial=pendingUnits>0||!byUnit.size;
    const events=[...checkpoints.values()].flatMap(({result})=>eventTypes.flatMap(type=>result[type]?.events??[]));
    const {data:result,error:saveError}=await admin.rpc("finish_benefit_aggregation_quark_run",{
      p_run:runId,p_actor:user.id,p_events:events,p_coverage:coverage,p_warning:warnings.join(" "),p_partial:partial,
    });
    if(saveError)throw saveError;
    return json(request,{ok:true,partial,pendingUnits,rows:Number(result?.rows??0),events:Number(result?.events??0),
      faltas:events.filter(event=>event.event_type==="FALTA").length,atestados:events.filter(event=>event.event_type==="ATESTADO").length,
      ferias:events.filter(event=>event.event_type==="FERIAS").length,warnings});
  }catch(error){
    const failure=error as {code?:string;message?:string}|null;
    const message=["42P01","42703","PGRST204","PGRST202","PGRST205"].includes(failure?.code??"")
      ?"Instale a atualização do Agregamento no banco do RH."
      :failure?.message??"Falha ao salvar a apuração.";
    if(runId)await admin.from("benefit_aggregation_sync_runs").update({
      status:"ERROR",error_message:message.slice(0,1000),completed_at:new Date().toISOString()
    }).eq("id",runId).eq("status","RUNNING");
    return json(request,{error:message},502);
  }
});
