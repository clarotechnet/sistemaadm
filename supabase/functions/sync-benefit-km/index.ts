import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.114.0";
import { kmQuarkPeriods } from "../_shared/km-week.ts";
import { createMealRequester } from "../sync-benefit-meal/quark.ts";
import { kmQuarkBatch, type KmLink } from "./quark.ts";

const origin = "https://administrativo.clarotechnet.com.br";
const allowed = new Set([origin, "http://localhost:3000", "http://localhost:5173", "http://127.0.0.1:5174"]);

Deno.serve(async (request: Request) => {
  const host = request.headers.get("origin") ?? "";
  const headers = {
    "Access-Control-Allow-Origin": allowed.has(host) ? host : origin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });
  if (request.method === "OPTIONS") return new Response(null, { headers });
  if (request.method !== "POST") return reply({ error: "Método não permitido." }, 405);
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return reply({ error: "Sessão inválida." }, 401);
  const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: session, error: authError } = await client.auth.getUser(authorization.slice(7));
  if (authError || !session.user) return reply({ error: "Sessão inválida." }, 401);
  const { data: authorized, error: permissionError } = await client.rpc("is_rh_or_admin");
  if (!authorized || permissionError) return reply({ error: "Acesso restrito ao RH." }, 403);

  const { reference, ids, mode, periods } = await request.json().catch(() => null) ?? {};
  if ((mode !== "ponto" && mode !== "ferias") || !Array.isArray(ids) || !ids.length ||
    ids.length > (mode === "ferias" ? 15 : 1000) || ids.some(id => typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id))) {
    return reply({ error: "Selecione participantes válidos do KM." }, 400);
  }
  let dates;
  try { dates = kmQuarkPeriods(reference, new Date(), periods); }
  catch (error) { return reply({ error: error instanceof Error ? error.message : "Período inválido." }, 400); }

  // O navegador informa datas e IDs do RH. A base e o perfil do usuário delimitam a consulta.
  const { data, error } = await client.from("benefit_km_base")
    .select("employees!inner(id,external_id,external_unit_id)").eq("active", true)
    .eq("employees.status", "ATIVO").in("employee_id", ids)
    .overrideTypes<{ employees: KmLink }[], { merge: false }>();
  const people = (data ?? []).map(row => row.employees);
  if (error || people.length !== ids.length || people.some(p => !p.external_id || !p.external_unit_id)) {
    return reply({ error: "Confira os vínculos ativos na base do KM e no QuarkRH." }, 409);
  }
  const token = Deno.env.get("QUARK_AUTH_TOKEN")?.trim() ?? "", base = Deno.env.get("QUARK_API_URL")?.trim() || "https://api.quark.tec.br/rh/ext";
  if (!token) return reply({ error: "Integração com o QuarkRH indisponível." }, 503);
  try {
    const requester = createMealRequester({ base, token, deadline: Date.now() + 100_000 });
    const result = await kmQuarkBatch(people, dates, mode, requester);
    return reply({ ...result, checked: people.map(person => person.id) });
  } catch {
    return reply({ error: "Consulta incompleta no QuarkRH. Gere o relatório novamente." }, 502);
  }
});
