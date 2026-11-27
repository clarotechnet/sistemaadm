import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Run both real handlers with their HTTP boundaries intercepted.
async function loadHandler(path, env) {
  const file = new URL(path, import.meta.url);
  const source = (await readFile(file, "utf8"))
    .replace('import "jsr:@supabase/functions-js/edge-runtime.d.ts";', "")
    .replace("npm:@supabase/supabase-js@2.114.0", import.meta.resolve("@supabase/supabase-js"))
    .replace("../_shared/rh-schedules.ts", new URL("../_shared/rh-schedules.ts", file).href);
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  let handler;
  const runtime = { env: { get: key => env[key] }, serve: callback => { handler = callback; } };
  globalThis.Deno = runtime;
  await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
  return async request => {
    const previous = globalThis.Deno;
    try {
      globalThis.Deno = runtime;
      return await handler(request);
    } finally {
      globalThis.Deno = previous;
    }
  };
}

test("only approved RH can refresh the official month and missing or incomplete queries preserve the saved copy", async t => {
  const oldDeno = globalThis.Deno;
  t.after(() => { globalThis.Deno = oldDeno; });
  const rhUrl = "https://rh.example.invalid", sourceUrl = "https://supervisores.example.invalid";
  const exportUrl = `${sourceUrl}/functions/v1/read-rh-schedules`;
  const token = "fictional-schedule-bridge-key";
  const actor = "11111111-1111-4111-8111-111111111111";
  const month = "2026-12";
  const officialSchedule = {
    city: "fortaleza", sector: "desconexao", schedule_month: `${month}-01`,
    source_sheet: "Desconexão 2026-12 - 5X2",
    payload: { dates: ["2026-12-01"], people: [{ name: "TESTE", fixedRest: "TERÇA", assignments: { "2026-12-01": "M.2" } }] },
  };
  let sourceRecords = [officialSchedule], sourceCount = 1;
  let role = "RH", userStatus = "ATIVO", writes = 0, bridgeCalls = 0;
  let savedCopy = null, revision = 0, concurrentUpdate = false;
  const out = await loadHandler("../integrations/supervisores/supabase/functions/read-rh-schedules/index.ts", {
    SUPABASE_URL: sourceUrl, SUPABASE_SERVICE_ROLE_KEY: "source-service", RH_SCHEDULES_TOKEN: token,
  });
  const sync = await loadHandler("../supabase/functions/sync-rh-schedules/index.ts", {
    SUPABASE_URL: rhUrl, SUPABASE_ANON_KEY: "rh-anon", SUPABASE_SERVICE_ROLE_KEY: "rh-service",
    SUPERVISORES_SCHEDULES_URL: exportUrl, RH_SCHEDULES_TOKEN: token,
  });

  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(String(input));
    const headers = new Headers(options?.headers);
    if (url.href === exportUrl) {
      bridgeCalls++;
      assert.equal(headers.get("x-rh-schedule-token"), token);
      assert.equal(headers.get("authorization"), null);
      assert.equal(options.redirect, "error");
      return out(new Request(input, options));
    }
    if (url.origin === sourceUrl) {
      assert.equal(url.pathname, "/rest/v1/schedule_uploads");
      assert.equal(options?.method, "GET");
      assert.equal(headers.get("authorization"), "Bearer source-service");
      assert.match(headers.get("prefer"), /count=exact/);
      assert.equal(url.searchParams.get("schedule_month"), `eq.${month}-01`);
      assert.ok(url.searchParams.get("select").split(",").includes("source_sheet"));
      const range = sourceRecords.length ? `0-${sourceRecords.length - 1}/${sourceCount}` : `*/${sourceCount}`;
      return Response.json(sourceRecords, { headers: { "Content-Range": range } });
    }
    assert.equal(url.origin, rhUrl);
    if (url.pathname.endsWith("/auth/v1/user")) {
      assert.equal(headers.get("authorization"), "Bearer current-user");
      return Response.json({ id: actor });
    }
    if (url.pathname.endsWith("/profiles")) return Response.json([{ role, status: userStatus }]);
    if (url.pathname.endsWith("/rh_schedule_snapshots")) return Response.json(revision ? [{ revision }] : []);
    assert.equal(url.pathname, "/rest/v1/rpc/save_rh_schedule_snapshot");
    const body = JSON.parse(options.body);
    assert.equal(body.p_month, `${month}-01`);
    assert.equal(body.p_actor, actor);
    assert.equal(body.p_expected_revision, revision);
    if (concurrentUpdate) return Response.json({ code: "40001", message: "Concurrent change" }, { status: 409 });
    if (JSON.stringify(savedCopy) === JSON.stringify(body.p_schedules)) return Response.json(false);
    savedCopy = body.p_schedules;
    revision++;
    writes++;
    return Response.json(true);
  });

  const payload = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month }) };
  const syncRequest = (body = { month }) => new Request(`${rhUrl}/functions/v1/sync-rh-schedules`, {
    ...payload, headers: { ...payload.headers, Authorization: "Bearer current-user" }, body: JSON.stringify(body),
  });
  assert.equal((await out(new Request(exportUrl, payload))).status, 403);
  assert.equal((await sync(new Request(rhUrl, payload))).status, 401);
  role = "CONSULTA";
  assert.equal((await sync(syncRequest())).status, 403);
  role = "RH";
  userStatus = "PENDENTE";
  assert.equal((await sync(syncRequest())).status, 403);
  userStatus = "ATIVO";
  assert.equal((await sync(syncRequest({ month: "2026-13" }))).status, 400);
  assert.equal(bridgeCalls, 0);

  assert.deepEqual(await (await sync(syncRequest())).json(), { status: "updated" });
  assert.equal(savedCopy[0].workCycle, "5×2");
  assert.equal(savedCopy[0].people[0].fixedRest, "TERÇA");
  assert.equal(savedCopy[0].people[0].assignments["2026-12-01"], "M.2");
  assert.deepEqual(await (await sync(syncRequest())).json(), { status: "unchanged" });
  sourceCount = 2;
  assert.equal((await sync(syncRequest())).status, 502);
  sourceRecords = [];
  sourceCount = 0;
  assert.deepEqual(await (await sync(syncRequest())).json(), { status: "missing" });
  assert.equal(writes, 1);
  assert.equal(revision, 1);
  sourceRecords = [officialSchedule];
  sourceCount = 1;
  concurrentUpdate = true;
  assert.equal((await sync(syncRequest())).status, 409);
  assert.equal(writes, 1);
});
