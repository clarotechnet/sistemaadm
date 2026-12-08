import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

test("Agregamento retoma somente fontes e férias pendentes e recompõe o resultado sem zerar a apuração",async()=>{
  const entry=new URL("../supabase/functions/sync-benefit-aggregation/index.ts",import.meta.url);
  const code=(await readFile(entry,"utf8")).replace('import "jsr:@supabase/functions-js/edge-runtime.d.ts";',"")
    .replace("npm:@supabase/supabase-js@2.114.0",import.meta.resolve("@supabase/supabase-js"))
    .replace("../sync-benefit-meal/quark.ts",new URL("../sync-benefit-meal/quark.ts",entry).href);
  const compiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  const previousFetch=globalThis.fetch,previousDeno=globalThis.Deno;
  const actor="10000000-0000-4000-8000-000000000001";
  const runs=[],checkpoints=[],calls=[],finalizations=[];
  const employees=[["u1","person-a","52998224725"],["u2","person-b","11144477735"],["u3","person-c","12345678909"],["u3","person-d","39053344705"]]
    .map(([unit,external,cpf],index)=>({id:String(index),cpf,employees:{external_id:external,external_unit_id:unit}}));
  const config={SUPABASE_URL:"https://agregamento.example.invalid",SUPABASE_ANON_KEY:"test-public",SUPABASE_SERVICE_ROLE_KEY:"test-service",
    QUARK_AUTH_TOKEN:"test-quark",QUARK_API_URL:"https://quark.example.invalid"};
  let handler,broken=true;
  globalThis.Deno={env:{get:key=>config[key]},serve:listener=>{handler=listener;}};
  globalThis.fetch=async(input,options)=>{
    const url=new URL(input),path=url.pathname,table=path.split("/").at(-1),method=options?.method??"GET";
    if(url.hostname==="agregamento.example.invalid"){
      if(path==="/auth/v1/user")return Response.json({id:actor});
      if(table==="profiles")return Response.json({role:"RH",status:"ATIVO",full_name:"RH Teste"});
      if(table==="benefit_aggregation_base")return Response.json(employees);
      if(table==="benefit_aggregation_sync_runs"){
        if(method==="PATCH")return new Response(null,{status:204});
        if(method==="POST"){
          const run={...JSON.parse(options.body),id:crypto.randomUUID()};
          runs.push(run);
          return Response.json({id:run.id},{status:201});
        }
        const latest=runs.findLast(run=>run.status!=="RUNNING");
        return Response.json(latest?[{id:latest.id,status:latest.status}]:[]);
      }
      if(table==="benefit_aggregation_quark_units"){
        if(method==="GET")return Response.json(checkpoints.filter(row=>"eq."+row.run_id===url.searchParams.get("run_id")));
        const body=JSON.parse(options.body);
        for(const row of Array.isArray(body)?body:[body]){
          const index=checkpoints.findIndex(item=>item.run_id===row.run_id&&item.unit_id===row.unit_id);
          if(index<0)checkpoints.push(row);else checkpoints[index]=row;
        }
        return new Response(null,{status:201});
      }
      if(table==="finish_benefit_aggregation_quark_run"){
        const body=JSON.parse(options.body);
        runs.find(run=>run.id===body.p_run).status=body.p_partial?"PARTIAL":"SUCCESS";
        finalizations.push(body);
        return Response.json({rows:body.p_partial?0:4,events:body.p_events.length});
      }
    }
    if(url.hostname==="quark.example.invalid"){
      const unit=new Headers(options.headers).get("Unidade-ID");
      calls.push([unit,path]);
      if(path.endsWith("espelho-ponto")){
        return Response.json({totalPages:1,content:unit==="u1"?[{dia:"2026-11-03",colaborador:{id:"person-a"},tipoDesconto:"FALTA",horasAusencia:"08:00"}]:[]});
      }
      if(broken&&((unit==="u2"&&path.endsWith("atestado-medico"))||path.endsWith("person-d")))return new Response(null,{status:503});
      return Response.json([]);
    }
    throw new Error("Chamada não prevista no teste");
  };
  try{
    await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
    const consult=retryFrom=>handler(new Request("https://agregamento.example.invalid/functions/v1/sync-benefit-aggregation",{
      method:"POST",headers:{authorization:"Bearer test-session","content-type":"application/json"},
      body:JSON.stringify({competence:"2026-11",retryFrom}),
    }));
    const first=await consult();
    assert.equal(first.status,200);
    assert.equal((await first.json()).pendingUnits,2);
    assert.equal(finalizations[0].p_partial,true);
    assert.equal(checkpoints.length,3);
    assert.deepEqual(checkpoints.find(row=>row.unit_id==="u3").result.FERIAS.checked_employees,["person-c"]);
    const saved=runs[0].id;
    broken=false;
    calls.length=0;
    const second=await consult(saved);
    assert.equal(second.status,200);
    assert.equal((await second.json()).partial,false);
    assert.deepEqual(calls,[["u2","/v1/saude-ocupacional/atestado-medico"],["u3","/v1/ferias/person-d"]]);
    assert.deepEqual(finalizations[1].p_events,finalizations[0].p_events);
    assert.equal(finalizations[1].p_events[0].event_type,"FALTA");
    assert.equal((await consult(saved)).status,409);
  }finally{
    globalThis.fetch=previousFetch;
    globalThis.Deno=previousDeno;
  }
});
