import { createSupabaseBrowserClient } from "../lib/supabase/client";

export const adjustmentKinds = {
  MAINTENANCE:"Manutenção de veículo", MEAL_RATE:"Diária do Vale Alimentação", MEAL_DAYS:"Dias previstos do Vale Alimentação",
  HEALTH_COPART:"Coparticipação de Saúde", DENTAL_COPART:"Coparticipação de Odonto",
  CLOSING_APPROVED:"Aprovação do Agregamento", CLOSING_REOPENED:"Reabertura do Agregamento", SCHEDULE_LINK:"Vínculo com Escalas",
} as const;
export type AdjustmentKind = keyof typeof adjustmentKinds;
type AdjustmentValue = number|string|null|{daily_value:number;fixed_days:number|null};
export type BenefitAdjustment = {
  id:string;competence:string;kind:AdjustmentKind;subject:string;employee_name:string|null;previous_value:AdjustmentValue;
  new_value:AdjustmentValue;actor_name:string|null;changed_at:string;
};
export const benefitHistoryPageSize=50;

export async function listBenefitAdjustments(filters:{competence:string;employee:string;kind:AdjustmentKind|"";offset:number}) {
  let query=createSupabaseBrowserClient().from("benefit_adjustments_feed")
    .select("id,competence,kind,subject,employee_name,previous_value,new_value,actor_name,changed_at");
  if(filters.competence)query=query.eq("competence",filters.competence+"-01");
  if(filters.kind)query=query.eq("kind",filters.kind);
  const employee=filters.employee.trim().replace(/[%_*\\]/g,"");
  if(employee)query=query.ilike("employee_name",`%${employee}%`);
  const {data,error}=await query.order("changed_at",{ascending:false}).order("id",{ascending:false})
    .range(filters.offset,filters.offset+benefitHistoryPageSize);
  if(error?.code==="PGRST205"||error?.code==="42P01")throw new Error("O histórico de alterações aguarda a atualização do banco do RH.");
  if(error)throw new Error(error.message);
  return {rows:(data??[]).slice(0,benefitHistoryPageSize) as BenefitAdjustment[],more:(data?.length??0)>benefitHistoryPageSize};
}
