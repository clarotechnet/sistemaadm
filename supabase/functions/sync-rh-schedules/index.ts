import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.114.0";
import { isScheduleMonth, readOfficialSchedules } from "../_shared/rh-schedules.ts";

const origins = new Set([
  "https://administrativo.clarotechnet.com.br", "http://localhost:3000", "http://localhost:5173", "http://127.0.0.1:5174",
]);
const authOptions = { persistSession: false, autoRefreshToken: false };

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin") ?? "";
  const headers = {
    "Access-Control-Allow-Origin": origins.has(origin) ? origin : "https://administrativo.clarotechnet.com.br",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });
  if (request.method === "OPTIONS") return new Response(null, { headers });
  if (request.method !== "POST") return reply({ error: "Método não permitido." }, 405);
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return reply({ error: "Sessão inválida." }, 401);

  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return reply({ error: "Integração de escalas indisponível." }, 503);
  const auth = createClient(url, anon, { auth: authOptions });
  const { data: { user }, error: authError } = await auth.auth.getUser(token);
  if (authError || !user) return reply({ error: "Sessão inválida." }, 401);
  const admin = createClient(url, service, { auth: authOptions });
  const { data: profile, error: profileError } = await admin.from("profiles").select("role,status").eq("id", user.id).maybeSingle();
  if (profileError || profile?.status !== "ATIVO" || !["RH", "ADMINISTRADOR"].includes(profile.role)) {
    return reply({ error: "Acesso negado." }, 403);
  }

  const body = await request.json().catch(() => null);
  const month: unknown = body?.month;
  if (!isScheduleMonth(month)) return reply({ error: "Informe uma competência válida." }, 400);
  const sourceUrl = Deno.env.get("SUPERVISORES_SCHEDULES_URL")?.trim();
  const sourceToken = Deno.env.get("RH_SCHEDULES_TOKEN");
  if (!sourceUrl?.startsWith("https://") || !sourceToken) {
    return reply({ error: "A conexão de escalas com Supervisores ainda precisa ser configurada." }, 503);
  }

  const { data: snapshot, error: loadError } = await admin.from("rh_schedule_snapshots").select("revision")
    .eq("schedule_month", `${month}-01`).maybeSingle();
  if (loadError) return reply({ error: "Não foi possível abrir a tabela de escalas do RH. Confira a instalação da migração." }, 503);

  let result: { schedules?: unknown } | null;
  try {
    const response = await fetch(sourceUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-rh-schedule-token": sourceToken },
      body: JSON.stringify({ month }),
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return reply({ error: "Não foi possível consultar as escalas oficiais em Supervisores." }, 502);
    result = await response.json();
  } catch {
    return reply({ error: "Não foi possível receber a escala de Supervisores." }, 502);
  }

  let schedules: ReturnType<typeof readOfficialSchedules>;
  try {
    schedules = readOfficialSchedules(result?.schedules, month);
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "Supervisores devolveu uma escala inválida." }, 502);
  }

  if (!schedules.length) return reply({ status: "missing" });
  const { data: changed, error: saveError } = await admin.rpc("save_rh_schedule_snapshot", {
    p_month: `${month}-01`, p_schedules: schedules, p_actor: user.id, p_expected_revision: snapshot?.revision ?? 0,
  });
  if (saveError?.code === "40001") return reply({ error: "Outra consulta já atualizou este mês. Reabra a competência para ver a cópia mais recente." }, 409);
  if (saveError || typeof changed !== "boolean") return reply({ error: "Não foi possível salvar a escala no RH." }, 503);
  return reply({ status: changed ? "updated" : "unchanged" });
});
