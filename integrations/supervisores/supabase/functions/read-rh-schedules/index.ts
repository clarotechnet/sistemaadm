import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { timingSafeEqual } from "node:crypto";
import { createClient } from "npm:@supabase/supabase-js@2.114.0";

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const encoder = new TextEncoder();

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return reply({ error: "Método não permitido." }, 405);
  const configured = Deno.env.get("RH_SCHEDULES_TOKEN");
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!configured || !url || !key) return reply({ error: "Integração do RH indisponível." }, 503);

  const expected = encoder.encode(configured);
  const provided = encoder.encode(request.headers.get("x-rh-schedule-token") ?? "");
  if (provided.length !== expected.length || !timingSafeEqual(expected, provided)) {
    return reply({ error: "Acesso negado." }, 403);
  }

  const body = await request.json().catch(() => null);
  if (typeof body?.month !== "string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(body.month)) {
    return reply({ error: "Informe uma competência válida." }, 400);
  }

  // schedule_uploads is the source shown as official in Supervisores.
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, count, error } = await admin.from("schedule_uploads")
    .select("city,sector,schedule_month,source_sheet,payload", { count: "exact" })
    .eq("schedule_month", `${body.month}-01`).order("city").order("sector");
  if (error || !data || count !== data.length) return reply({ error: "Consulta de escalas oficiais incompleta." }, 502);
  return reply({ schedules: data });
});
