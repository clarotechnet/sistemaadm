import { createSupabaseBrowserClient } from "../lib/supabase/client";
import { isScheduleMonth, type RhScheduleSnapshot, type RhScheduleSyncStatus } from "../../supabase/functions/_shared/rh-schedules";

export async function loadRhScheduleSnapshot(month: string): Promise<RhScheduleSnapshot | null> {
  if (!isScheduleMonth(month)) throw new Error("Informe uma competência válida.");
  const { data, error } = await createSupabaseBrowserClient().from("rh_schedule_snapshots")
    .select("schedule_month,schedules,revision,synced_at")
    .eq("schedule_month", `${month}-01`).maybeSingle();
  if (error) {
    if (["42P01", "PGRST205"].includes(error.code)) {
      throw new Error("A tabela de escalas ainda precisa ser instalada no Supabase RH.");
    }
    throw new Error("Não foi possível abrir a escala salva no RH.");
  }
  return data as RhScheduleSnapshot | null;
}

export async function syncRhSchedules(month: string): Promise<RhScheduleSyncStatus> {
  if (!isScheduleMonth(month)) throw new Error("Informe uma competência válida.");
  const { data, error } = await createSupabaseBrowserClient().functions.invoke<{ status: RhScheduleSyncStatus }>(
    "sync-rh-schedules", { body: { month } },
  );
  if (error) {
    const response: unknown = error.context;
    if (response instanceof Response) {
      if (response.status === 404) throw new Error("A função de atualização de escalas ainda precisa ser publicada no Supabase RH.");
      const payload = await response.clone().json().catch(() => null) as { error?: unknown } | null;
      if (typeof payload?.error === "string") throw new Error(payload.error);
    }
    throw new Error("Não foi possível atualizar a escala. Tente novamente.");
  }
  const status = data?.status;
  if (status === "updated" || status === "unchanged" || status === "missing") return status;
  throw new Error("A atualização retornou uma resposta inesperada.");
}
