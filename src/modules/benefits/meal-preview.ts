import { MEAL_OPEN_PERIOD_NOTE, type MealPeriod, type MealRow } from "../../../supabase/functions/_shared/meal-domain";
import type { MealRun } from "../../services/benefit-meal";

type MealPreviewRun = Pick<MealRun, "period_end" | "queried_through" | "early_closed">;

export function isMealPreviewRun(run: MealPreviewRun | null | undefined) {
  return Boolean(run && !run.early_closed && run.queried_through < run.period_end);
}

export function mealPreviewWindow(period: MealPeriod, today: string, run: MealPreviewRun | null) {
  if (period.start > today || (run ? !isMealPreviewRun(run) : today >= period.end)) return null;
  return {
    daysRemaining: Math.max(0, (Date.parse(period.end) - Date.parse(today)) / 86400000),
    updateThrough: today < period.end ? today : period.end,
  };
}

// Estimates are presentation data. A saved payment remains pending until the
// official calculation has covered the entire occurrence period.
export function mealPaymentDisplay(row: MealRow, previewRun: MealPreviewRun | null = null) {
  const saved = { payableDays: row.payable_days, amount: row.amount_due, estimated: false };
  if (!isMealPreviewRun(previewRun) || row.calculation_version == null || row.calculation_status !== "PENDING"
    || row.employment_status !== "ATIVO" || row.issues.length || !row.calculation_notes?.length
    || row.calculation_notes.some(note => note !== MEAL_OPEN_PERIOD_NOTE)) return saved;

  const { planned_work_days: planned, daily_value: daily, deduction_days: deduction } = row;
  if (planned == null || daily == null || deduction == null || row.absence_days == null
    || row.medical_days == null || row.overlap_days !== 0) return saved;

  const payableDays = Math.max(0, planned - deduction);
  return { payableDays, amount: payableDays * Math.round(daily * 100) / 100, estimated: true };
}

export function mealPaymentSummary(rows: readonly MealRow[], previewRun: MealPreviewRun | null = null) {
  let calculated = 0, estimated = 0, cents = 0;
  for (const row of rows) {
    const payment = mealPaymentDisplay(row, previewRun);
    if (payment.amount === null || (!payment.estimated && row.calculation_status !== "READY")) continue;
    cents += Math.round(payment.amount * 100);
    if (payment.estimated) estimated++;
    else calculated++;
  }
  return { calculated, estimated, pending: rows.length - calculated - estimated, total: cents / 100 };
}
