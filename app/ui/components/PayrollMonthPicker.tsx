"use client";

import { planMonth } from "../../../src/modules/benefits/plan-base";
import { useApp } from "../state/AppContext";
import { MonthPicker } from "./MonthPicker";

export function PayrollMonthPicker() {
  const app = useApp();
  return <MonthPicker label="Competência da folha" className="competence-filter"
    value={app.selectedCompetence ? planMonth(app.selectedCompetence) : ""}
    months={app.payrollMonths.map(month => planMonth(month.competence))}
    onChange={month => {
      const match = app.payrollMonths.find(option => planMonth(option.competence) === month);
      if (match) void app.selectCompetence(match.competence);
    }} disabled={app.payrollLoading || !app.payrollMonths.length} emptyLabel="Nenhuma competência"
    hint={app.payrollLoading ? "Carregando folha..." : `${app.payrollMonths.length} competência(s) disponível(is)`} />;
}
