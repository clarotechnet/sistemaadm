"use client";

import { useMemo } from "react";
import { FilterX } from "lucide-react";
import { emptyKmFilters, type KmMember, type KmParticipantFilters } from "../../../src/modules/benefits/km";
import { normalizeText } from "../../../src/utils/text";
import { MultiSelectFilter } from "../components/MultiSelectFilter";

function options(members: KmMember[], field: "department" | "city", missing: string) {
  const labels = new Map<string, string>();
  for (const { employee } of members) {
    const label = employee[field]?.trim() ?? "";
    const key = normalizeText(label);
    if (!labels.has(key)) labels.set(key, label || missing);
  }
  return Array.from(labels, ([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
}

type Props = {
  members: KmMember[];
  filters: KmParticipantFilters;
  onChange: (filters: KmParticipantFilters) => void;
  onClear?: () => void;
  pendingOnly?: boolean;
  disabled?: boolean;
};

export function KmFilters({ members, filters, onChange, onClear, pendingOnly, disabled }: Props) {
  const departments = useMemo(() => options(members, "department", "Setor não informado"), [members]);
  const cities = useMemo(() => options(members, "city", "Cidade não informada"), [members]);
  const active = filters.departments.length || filters.cities.length || filters.name || filters.cpf || filters.plate || pendingOnly;

  return <fieldset className="km-filters" aria-label="Filtros do KM" disabled={disabled}>
    <MultiSelectFilter label="Setor" allLabel="Todos os setores" pluralLabel="setores"
      options={departments} values={filters.departments} onChange={values => onChange({ ...filters, departments: values })}
      searchable searchPlaceholder="Pesquisar setor"/>
    <label>CPF
      <input type="search" inputMode="numeric" autoComplete="off" placeholder="Buscar CPF" value={filters.cpf}
        onChange={event => onChange({ ...filters, cpf: event.target.value })}/>
    </label>
    <MultiSelectFilter label="Cidade" allLabel="Todas as cidades" pluralLabel="cidades"
      options={cities} values={filters.cities} onChange={values => onChange({ ...filters, cities: values })}
      searchable searchPlaceholder="Pesquisar cidade"/>
    <label>Nome
      <input type="search" placeholder="Buscar nome" autoComplete="off" value={filters.name}
        onChange={event => onChange({ ...filters, name: event.target.value })}/>
    </label>
    <label>Placa
      <input type="search" placeholder="ABC1D23" value={filters.plate} autoComplete="off"
        onChange={event => onChange({ ...filters, plate: event.target.value.toUpperCase() })}/>
    </label>
    <button type="button" className="button secondary" disabled={!active} onClick={() => { onChange(emptyKmFilters); onClear?.(); }}>
      <FilterX size={15}/>Limpar filtros
    </button>
  </fieldset>;
}
