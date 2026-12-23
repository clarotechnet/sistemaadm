import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.114.0";
import { buildMealRows, isMealDate, maxMealPlannedDays, mealPeriod, mealQuarkDetailsPending, mealToday, MEAL_QUARK_BATCH_SIZE, type MealCoverage, type MealEmployee, type MealEvent, type MealQuarkDetails } from "../_shared/meal-domain.ts";
import { lookupMealQuarkDetails } from "./details.ts";
import { createMealRequester, fetchMealUnit } from "./quark.ts";
import { isMealMonth, type MealRateVersion } from "../_shared/meal-policy.ts";
import { mealDaysFromSchedules, type ScheduleEmployeeLink } from "../_shared/meal-schedule-days.ts";
import type { RhScheduleSnapshot } from "../_shared/rh-schedules.ts";

const origin = "https://administrativo.clarotechnet.com.br";
const allowed = new Set([origin, "http://localhost:3000", "http://localhost:5173", "http://127.0.0.1:5174"]);
const fields = "id,full_name,cpf,department,job_title,status,external_id,external_unit_id,external_unit_name,mapped_city";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const missingTable = (code?: string) => code === "42P01" || code === "PGRST205";
function reply(request: Request, body: unknown, status = 200) {
  const requestOrigin = request.headers.get("origin") ?? "";
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": allowed.has(requestOrigin) ? requestOrigin : origin, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", Vary: "Origin" } });
}
Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return reply(request, {});
  if (!["GET", "POST"].includes(request.method)) return reply(request, { error: "Método não permitido." }, 405);
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return reply(request, { error: "Não autenticado." }, 401);
  const url = Deno.env.get("SUPABASE_URL") ?? "", key = Deno.env.get("SUPABASE_ANON_KEY") ?? "", secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const token = Deno.env.get("QUARK_AUTH_TOKEN")?.trim() ?? "", base = Deno.env.get("QUARK_API_URL")?.trim() || "https://api.quark.tec.br/rh/ext";
  const userClient = createClient(url, key, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: { user }, error: authError } = await userClient.auth.getUser(authorization.slice(7));
  if (authError || !user) return reply(request, { error: "Sessão inválida." }, 401);
  const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: profile, error: profileError } = await admin.from("profiles").select("full_name,role,status").eq("id", user.id).single();
  if (profileError || profile?.status !== "ATIVO" || !["RH", "ADMINISTRADOR"].includes(profile?.role)) return reply(request, { error: "Acesso negado." }, 403);
  if (request.method === "GET") {
    const { error } = await admin.from("benefit_meal_rate_versions").select("id").limit(0);
    return error ? reply(request, { error: "Instale a edição de valores de Vale Alimentação no Supabase RH." }, 503) : reply(request, { ok: true, calculationVersion: 2, rateRulesVersion: 1 });
  }
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply(request, { error: "Dados inválidos." }, 400);
  if (body.action === "save_rates") {
    if (!isMealMonth(String(body.month ?? ""))) return reply(request, { error: "Competência dos valores inválida." }, 400);
    const { data, error } = await admin.rpc("save_benefit_meal_rates", { p_actor: user.id, p_city: String(body.city ?? ""), p_month: String(body.month) + "-01", p_changes: body.changes, p_note: String(body.note ?? "") });
    if (error) return reply(request, { error: error.message }, error.message.includes("mudaram durante") ? 409 : 400);
    return reply(request, { ok: true, ...data });
  }
  if (body.action === "save_workdays") {
    const { month, employeeId, days } = body;
    if (typeof month !== "string" || !isMealMonth(month) || typeof employeeId !== "string" || !uuid.test(employeeId)
      || (days !== null && (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > maxMealPlannedDays(month)))) {
      return reply(request, { error: "Informe um funcionário, a competência e uma quantidade válida de dias." }, 400);
    }
    const benefitMonth = month + "-01";
    let { error } = await admin.rpc("save_benefit_meal_workday", {
      p_month: benefitMonth, p_employee: employeeId, p_days: days, p_actor: user.id,
    });
    if (error?.code === "PGRST202") {
      const table = admin.from("benefit_meal_workday_overrides");
      ({ error } = days === null
        ? await table.delete().eq("benefit_month", benefitMonth).eq("employee_id", employeeId)
        : await table.upsert({ benefit_month: benefitMonth, employee_id: employeeId, days, updated_by: user.id, updated_at: new Date().toISOString() },
          { onConflict: "benefit_month,employee_id" }));
    }
    if (error) return reply(request, { error: missingTable(error.code) ? "Instale os ajustes de dias previstos no Supabase RH." : error.message }, 400);
    return reply(request, { ok: true });
  }
  if (body.action === "quark_details") {
    const runId = typeof body.runId === "string" ? body.runId : "";
    const employeeIds: unknown[] = Array.isArray(body.employeeIds) ? body.employeeIds : [];
    if (!uuid.test(runId) || !employeeIds.length || employeeIds.length > MEAL_QUARK_BATCH_SIZE ||
        !employeeIds.every((id): id is string => typeof id === "string" && uuid.test(id)) ||
        new Set(employeeIds).size !== employeeIds.length) {
      return reply(request, { error: "Informe uma apuração e um lote válido de funcionários." }, 400);
    }
    if (!token) return reply(request, { error: "Integração QuarkRH não configurada." }, 503);
    try {
      const { data: run, error: runError } = await admin.from("benefit_meal_runs").select("status,period_start,queried_through").eq("id", runId).maybeSingle();
      if (runError) throw runError;
      if (!run || !["SUCCESS", "PARTIAL"].includes(run.status)) return reply(request, { error: "Abra uma apuração salva para consultar os detalhes." }, 404);

      const { data: rows, error: rowError } = await admin.from("benefit_meal_rows")
        .select("snapshot_employee_id,employee_id,quark_details").eq("run_id", runId).in("snapshot_employee_id", employeeIds);
      if (rowError) throw rowError;
      if (rows.length !== employeeIds.length) return reply(request, { error: "Alguns funcionários não pertencem a esta apuração." }, 400);
      const pending = rows.filter(mealQuarkDetailsPending);
      const linkedIds = pending.flatMap(row => row.employee_id ? [row.employee_id] : []);
      const links = new Map<string, { external_id: string; external_unit_id: string }>();
      if (linkedIds.length) {
        const { data, error } = await admin.from("employees").select("id,external_id,external_unit_id").in("id", linkedIds);
        if (error) throw error;
        for (const link of data) links.set(link.id, link);
      }
      const deadline = Date.now() + 26000;
      const query = createMealRequester({ base, token, deadline, intervalMs: 1200 });
      const result: { employee_id: string; details: MealQuarkDetails | null }[] = rows
        .filter(row => !mealQuarkDetailsPending(row))
        .map(row => ({ employee_id: row.snapshot_employee_id, details: row.quark_details }));
      let paused: string | undefined;
      for (const row of pending) {
        if (Date.now() >= deadline) {
          paused = "A consulta atingiu o limite de tempo. Use o botão para continuar com os dados que faltam.";
          break;
        }
        const link = links.get(row.employee_id);
        const previous = row.quark_details as MealQuarkDetails | null;
        const lookup = await lookupMealQuarkDetails(
          query, link?.external_unit_id, link?.external_id,
          { start: run.period_start, end: run.queried_through }, previous,
        );
        let update = admin.from("benefit_meal_rows").update({ quark_details: lookup.details })
          .eq("run_id", runId).eq("snapshot_employee_id", row.snapshot_employee_id);
        update = previous ? update.eq("quark_details->>updated_at", previous.updated_at) : update.is("quark_details", null);
        const { data: saved, error } = await update.select("quark_details").maybeSingle();
        if (error) throw error;
        let current = saved;
        if (!current) {
          const concurrent = await admin.from("benefit_meal_rows").select("quark_details")
            .eq("run_id", runId).eq("snapshot_employee_id", row.snapshot_employee_id).maybeSingle();
          if (concurrent.error) throw concurrent.error;
          current = concurrent.data;
        }
        result.push({ employee_id: row.snapshot_employee_id, details: current?.quark_details ?? previous });
        if (lookup.paused) { paused = lookup.paused; break; }
      }
      return reply(request, { rows: result, paused });
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      const message = ["42703", "PGRST204"].includes(code ?? "")
        ? "Instale a atualização de benefícios e afastamentos no Supabase RH."
        : "Não foi possível consultar os detalhes desta apuração.";
      return reply(request, { error: message }, 503);
    }
  }
  const action = body.action || "sync";
  if (action !== "sync" && action !== "close_early" && action !== "reopen") return reply(request, { error: "Ação inválida." }, 400);
  if (!token) return reply(request, { error: "Integração QuarkRH não configurada." }, 503);
  const today = mealToday();
  let period;
  try {
    period = mealPeriod(String(body.start ?? ""), String(body.end ?? ""));
    if (period.start > today) throw new Error("O período selecionado ainda não começou.");
  } catch (error) { return reply(request, { error: error instanceof Error ? error.message : "Período inválido." }, 400); }
  const retryFrom = body.retryFrom;
  if (retryFrom !== undefined && (action !== "sync" || typeof retryFrom !== "string" || !uuid.test(retryFrom))) {
    return reply(request, { error: "Selecione uma consulta parcial válida para continuar." }, 400);
  }
  const requestedCutoff = typeof body.closeThrough === "string" ? body.closeThrough : "";
  if (action === "close_early" && (!isMealDate(requestedCutoff) || requestedCutoff < period.start || requestedCutoff >= period.end || requestedCutoff > today)) {
    return reply(request, { error: "Escolha uma data de corte entre o início do período e hoje, anterior ao fechamento normal." }, 400);
  }
  let through = period.end < today ? period.end : today;
  let earlyClosed = false;
  let runId: string | null = null;
  try {
    const benefitMonth = period.benefitMonth + "-01";
    const latestSavedRun = () => admin.from("benefit_meal_runs").select("id,status,queried_through,coverage,early_closed")
      .eq("period_start", period.start).eq("period_end", period.end).eq("benefit_month", benefitMonth)
      .in("status", ["SUCCESS", "PARTIAL"]).order("started_at", { ascending: false }).order("id").limit(1).maybeSingle();
    const { data: prior, error: priorError } = await latestSavedRun();
    if (priorError) throw priorError;
    if (action === "close_early") {
      through = requestedCutoff;
      earlyClosed = true;
    } else if (action === "reopen") {
      if (!prior?.early_closed) return reply(request, { error: "O fechamento mudou. Recarregue a última consulta." }, 409);
    } else if (prior?.early_closed) {
      through = prior.queried_through;
      earlyClosed = true;
    }
    const priorCoverage = new Map<string, MealCoverage>();
    const priorEvents = new Map<string, MealEvent[]>();
    if (retryFrom) {
      if (prior?.id !== retryFrom || prior.status !== "PARTIAL") {
        return reply(request, { error: "A apuração mudou. Recarregue a última consulta antes de tentar novamente." }, 409);
      }
      through = prior.queried_through;
      for (const item of prior.coverage as MealCoverage[]) priorCoverage.set(item.unit_id, item);
      for (let offset = 0; ; offset += 1000) {
        const {data, error: eventsError} = await admin.from("benefit_meal_events")
          .select("snapshot_employee_id,event_type,source_id,start_date,end_date,hours")
          .eq("run_id", retryFrom).order("id").range(offset, offset + 999);
        if (eventsError) throw eventsError;
        for (const {snapshot_employee_id, ...event} of data ?? []) {
          const list = priorEvents.get(snapshot_employee_id) ?? [];
          list.push({ ...event, employee_id: snapshot_employee_id });
          priorEvents.set(snapshot_employee_id, list);
        }
        if (!data || data.length < 1000) break;
      }
    }
    const [{ data: ratesData, error: ratesError }, { data: savedSchedule, error: scheduleError }, { error: workdayError }] = await Promise.all([
      admin.rpc("get_benefit_meal_rates", { p_month: benefitMonth }),
      admin.from("rh_schedule_snapshots").select("schedules,revision").eq("schedule_month", benefitMonth).maybeSingle(),
      admin.from("benefit_meal_workday_overrides").select("employee_id").limit(0),
    ]);
    if (ratesError) throw ratesError;
    if (workdayError) throw missingTable(workdayError.code) ? new Error("Instale a atualização de dias previstos no Supabase RH.") : workdayError;
    if (scheduleError && !missingTable(scheduleError.code)) throw scheduleError;
    const schedule = savedSchedule as Pick<RhScheduleSnapshot, "schedules" | "revision"> | null;
    const rates = (ratesData ?? []) as MealRateVersion[];
    const employees: MealEmployee[] = [];
    let employeeFields = fields;
    for (let offset = 0; offset < 50000; offset += 1000) {
      let { data, error } = await admin.from("employees").select(employeeFields).order("id").range(offset, offset + 999)
        .overrideTypes<MealEmployee[], { merge: false }>();
      if (error?.code === "42703" && employeeFields === fields) {
        // The mapping module can be installed separately. Until then, retain the
        // existing operational-city lookup from the original unit name.
        employeeFields = fields.replace(",mapped_city", "");
        ({ data, error } = await admin.from("employees").select(employeeFields).order("id").range(offset, offset + 999)
          .overrideTypes<MealEmployee[], { merge: false }>());
      }
      if (error) throw error;
      employees.push(...(data ?? []));
      if (!data || data.length < 1000) break;
      if (offset === 49000) throw new Error("Cadastro excede o limite de 50 mil funcionários.");
    }
    if (!employees.length) throw new Error("Nenhum funcionário cadastrado. Sincronize os funcionários primeiro.");
    const scheduleLinks: ScheduleEmployeeLink[] = [];
    if (schedule) for (let offset = 0; ; offset += 1000) {
      const { data, error } = await admin.from("rh_schedule_employee_links").select("schedule_login,employee_id")
        .order("schedule_login").range(offset, offset + 999);
      if (error && !missingTable(error.code)) throw error;
      scheduleLinks.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    const scheduledDays = schedule ? mealDaysFromSchedules(employees, schedule.schedules, period.benefitMonth, scheduleLinks) : [];
    // Interrupted attempts never block a period permanently or replace old snapshots.
    const { error: cleanupError } = await admin.from("benefit_meal_runs").update({ status: "ERROR", completed_at: new Date().toISOString(), error_message: "Consulta anterior interrompida antes da conclusão." }).eq("status", "RUNNING").lt("started_at", new Date(Date.now() - 10 * 60000).toISOString());
    if (cleanupError) throw cleanupError;
    const { data: run, error: runError } = await admin.from("benefit_meal_runs").insert({ period_start: period.start, period_end: period.end, benefit_month: benefitMonth, queried_through: through, early_closed: earlyClosed, triggered_by: user.id, triggered_by_name: profile.full_name, rate_version_ids: rates.map(rate => rate.id) }).select("id").single();
    if (runError) throw new Error(runError.code === "23505" ? "Já existe uma consulta em andamento para este período. Aguarde." : runError.message);
    runId = run.id;
    const latest = await latestSavedRun();
    if (latest.error) throw latest.error;
    if (latest.data?.id !== prior?.id) throw new Error("A apuração mudou. Recarregue a última consulta antes de continuar.");
    const byUnit = new Map<string, Map<string, string>>();
    for (const employee of employees) if (employee.external_id && employee.external_unit_id) {
      const map = byUnit.get(employee.external_unit_id) ?? new Map<string, string>();
      if (map.has(employee.external_id)) throw new Error("Vínculo QuarkRH duplicado no cadastro. Corrija antes de atualizar.");
      map.set(employee.external_id, employee.id); byUnit.set(employee.external_unit_id, map);
    }
    const results: Awaited<ReturnType<typeof fetchMealUnit>>[] = [];
    const deadline = Date.now() + 105000, requester = createMealRequester({ base, token, deadline });
    for (const [unit, map] of byUnit) {
      const saved = priorCoverage.get(unit);
      results.push(await fetchMealUnit({
        base, token, unit, employees: map, bounds: { start: period.start, end: through }, deadline, requester,
        prior: saved ? { coverage: saved, events: [...map.values()].flatMap(id => priorEvents.get(id) ?? []) } : undefined,
      }));
    }
    const events = results.flatMap(result => result.events), coverage = results.map(result => result.coverage);
    const rows = buildMealRows(employees, events, coverage, { start: period.start, end: through }, { periodEnd: earlyClosed ? through : period.end, rates, benefitMonth: period.benefitMonth });
    const warnings = results.flatMap(result => result.coverage.issues.map(message => `Unidade ${result.coverage.unit_id}: ${message}`));
    if (!earlyClosed && through < period.end) warnings.unshift(`Período ainda aberto: ocorrências consultadas somente até ${through.split("-").reverse().join("/")}.`);
    const { error: saveError } = await admin.rpc("complete_benefit_meal_planned_run", {
      p_run_id: runId, p_actor: user.id, p_rows: rows, p_events: events, p_coverage: coverage, p_warnings: warnings,
      p_schedule_days: scheduledDays, p_schedule_revision: schedule?.revision ?? null,
    });
    if (saveError) throw saveError;
    return reply(request, { ok: true, runId, rows: rows.length, earlyClosed, queriedThrough: through });
  } catch (error) {
    const failure = error as { code?: string; message?: string } | null;
    const message = failure?.code === "PGRST202" ? "Instale as atualizações de Vale Alimentação no banco RH. A consulta anterior foi preservada." : error instanceof Error ? error.message : failure?.message || "Não foi possível concluir a atualização.";
    if (runId) await admin.from("benefit_meal_runs").update({ status: "ERROR", completed_at: new Date().toISOString(), error_message: message.slice(0, 1000) }).eq("id", runId).eq("status", "RUNNING");
    return reply(request, { error: message }, 502);
  }
});
