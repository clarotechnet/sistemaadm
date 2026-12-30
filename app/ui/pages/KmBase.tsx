"use client";

import { useMemo, useRef, useState } from "react";
import { Check, Pencil, Plus, X } from "lucide-react";
import { formatCpf } from "../../../src/utils/cpf";
import { normalizeText } from "../../../src/utils/text";
import { emptyKmFilters, filterKmMembers, formatKmLiters, parseKmLiters, type KmMember } from "../../../src/modules/benefits/km";
import type { Employee } from "../../../src/types";
import { saveKmMember, type KmRegistry } from "../../../src/services/benefit-km";
import { useApp } from "../state/AppContext";
import { KmFilters } from "./KmFilters";

const hasCpf = (person: Employee) => /^\d{11}$/.test(person.cpf ?? "");
const memberFor = (employee: Employee, plate: string): KmMember => ({ employee, plate, liters: null, active: hasCpf(employee) });

export function KmBase({ registry, onSave }: { registry: KmRegistry; onSave: (member: KmMember) => void }) {
  const app = useApp();
  const [filters, setFilters] = useState(emptyKmFilters);
  const [draft, setDraft] = useState<KmMember | null>(null);
  const [plate, setPlate] = useState("");
  const [liters, setLiters] = useState("");
  const [search, setSearch] = useState("");
  const employeeInput = useRef<HTMLInputElement>(null);
  const plateInput = useRef<HTMLInputElement>(null);
  const litersInput = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selected = registry.members.find(member => member.employee.id === draft?.employee.id);
  const candidates = useMemo(() => {
    const names = normalizeText(search);
    const digits = /^[\d.\s-]+$/.test(search) ? search.replace(/\D/g, "") : "";
    const existing = new Set(registry.members.map(member => member.employee.id));
    return registry.employees.filter(employee => employee.status === "ATIVO" && !existing.has(employee.id) &&
      (digits ? employee.cpf?.includes(digits) : normalizeText(employee.name).includes(names)));
  }, [registry, search]);

  function edit(member: KmMember | null) {
    setDraft(member);
    setPlate(member?.plate ?? "");
    setLiters(member?.liters == null ? "" : formatKmLiters(member.liters));
    setError("");
    setSearch("");
  }
  function choose(employee: Employee) {
    setDraft(memberFor(employee, plate));
    setError("");
    setSearch("");
    plateInput.current?.focus();
  }
  function changeEmployee() {
    setDraft(null);
    setError("");
    setSearch("");
    requestAnimationFrame(() => employeeInput.current?.focus());
  }
  async function save() {
    if (saving) return;
    const person = draft?.employee ?? (search.trim() && candidates.length === 1 ? candidates[0] : null);
    if (!person) {
      setError("Selecione um funcionário na lista do RH antes de adicionar ao KM.");
      employeeInput.current?.focus();
      return;
    }
    const member = { ...(draft ?? memberFor(person, plate)), plate, liters: parseKmLiters(liters) };
    if (member.active && !hasCpf(person)) {
      setError("Confira o CPF no cadastro do RH antes de ativar o KM. Ele vincula as consultas da Frota.");
      return;
    }
    if (!/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(plate)) {
      setError("Confira a placa. Use o padrão ABC1234 ou ABC1D23.");
      plateInput.current?.focus();
      return;
    }
    if ((member.active || liters.trim()) && member.liters === null) {
      setError("Informe os litros da semana, acima de zero e com até três casas decimais. Ex. 30 ou 27,5.");
      litersInput.current?.focus();
      return;
    }
    if (!draft && !member.active) {
      choose(person);
      return;
    }
    setSaving(true);
    try {
      await saveKmMember(member, Boolean(selected));
      onSave(member);
      app.addAudit({ operation: selected ? "Atualizou cadastro do KM" : "Incluiu participante do KM",
        module: "Benefícios", result: person.name + " · " + (member.active ? "Ativo" : "Inativo"), status: "SUCESSO" });
      app.toast("success", "Cadastro salvo no KM");
      edit(null);
      if (!selected) setFilters(emptyKmFilters);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível salvar.");
    } finally {
      setSaving(false);
    }
  }

  const visible = useMemo(() => filterKmMembers(registry.members, filters), [registry.members, filters]);
  const masked = app.settings.maskCpf;
  return <section className="panel km-panel">
    <div><h3>Base de dados do KM</h3><small>{registry.members.filter(member => member.active && member.employee.status === "ATIVO").length} participantes ativos</small></div>
    <form className="km-enrollment" onSubmit={event => { event.preventDefault(); void save(); }}>
      <fieldset disabled={saving}>
        {draft ? <div className="km-member">
          <div>
            <strong>{draft.employee.name}</strong>
            <small>{formatCpf(draft.employee.cpf, masked)} · {draft.employee.department} · {draft.employee.city || "Cidade a conferir"}</small>
          </div>
          {!selected && <button type="button" className="button secondary" onClick={changeEmployee}>Trocar</button>}
        </div> : <div className="km-search">
          <label>Funcionário do RH
            <input ref={employeeInput} type="search" autoComplete="off" value={search} placeholder="Digite o nome ou CPF"
              onChange={event => { setSearch(event.target.value); setError(""); }}
              onKeyDown={event => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                if (candidates.length === 1) choose(candidates[0]);
                else setError(candidates.length ? "Selecione o funcionário desejado na lista." : "Confira o nome ou CPF no cadastro do RH.");
              }}/>
          </label>
        </div>}
        <label>Placa do veículo
          <input ref={plateInput} aria-label="Placa do veículo" placeholder="ABC1D23" value={plate} autoComplete="off"
            onChange={event => { setPlate(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0,7)); setError(""); }}/>
        </label>
        <label className="km-liters">Litros
          <input ref={litersInput} type="text" inputMode="decimal" placeholder="Ex. 30" value={liters}
            maxLength={8} onChange={event => { setLiters(event.target.value); setError(""); }}/>
        </label>
        {selected && draft && <label>Situação no KM
          <select value={draft.active ? "active" : "inactive"} onChange={event => setDraft({ ...draft, active: event.target.value === "active" })}>
            <option value="active">Ativo</option><option value="inactive">Inativo</option>
          </select>
        </label>}
        <button type="submit" className="button primary">
          {selected ? <Check size={15}/> : <Plus size={15}/>}{saving ? "Salvando…" : selected ? "Salvar alterações" : draft && !draft.active ? "Salvar como inativo" : "Adicionar ao KM"}
        </button>
        {draft && <button type="button" className="button secondary" onClick={() => edit(null)}><X size={15}/>Cancelar</button>}
      </fieldset>
      {draft && !hasCpf(draft.employee) && <p className="km-issue">Sem CPF completo no RH. Você pode salvar como inativo e ativar o KM depois de atualizar o CPF.</p>}
      {error && <p role="alert" className="km-issue">{error}</p>}
      {!draft && <div className="km-directory">
        <small role="status">{candidates.length === 1 ? "1 funcionário disponível" : candidates.length + " funcionários disponíveis"}</small>
        {candidates.length ? <div className="km-matches" role="group" aria-label="Funcionários encontrados">
          {candidates.map(person => <button type="button" key={person.id} disabled={saving} onClick={() => choose(person)}>
            <span><strong>{person.name}</strong>
              <small>{formatCpf(person.cpf, masked)} · {person.department || "—"} · {person.city || "Cidade a conferir"}</small>
            </span>
            <span>{hasCpf(person) ? "Selecionar" : "Sem CPF · inativo"}</span>
          </button>)}
        </div> : <p>Nenhum funcionário ativo disponível. Confira a busca ou use Editar na lista de participantes.</p>}
      </div>}
    </form>
    {registry.members.length > 0 && <>
      <KmFilters members={registry.members} filters={filters} onChange={setFilters} disabled={saving}/>
      <small role="status">Exibindo {visible.length} de {registry.members.length} participantes cadastrados</small>
    </>}
    <div className="table-scroll"><table className="data-table km-members">
      <thead><tr><th>Nome</th><th>CPF</th><th>Setor</th><th>Cidade</th><th>Placa</th><th>Litros</th><th>Situação</th><th>Ação</th></tr></thead>
      <tbody>{visible.map(member => {
        const { employee } = member;
        return <tr key={employee.id}>
          <td><strong>{employee.name}</strong></td><td className="mono">{formatCpf(employee.cpf, masked)}</td>
          <td>{employee.department || "—"}</td><td>{employee.city || "—"}</td><td className="mono">{member.plate}</td>
          <td>{member.liters == null ? <span className="km-issue">A definir</span> : formatKmLiters(member.liters)}</td>
          <td>{employee.status === "DESLIGADO" ? "Desligado" : member.active ? "Ativo" : "Inativo"}</td>
          <td><button disabled={saving} type="button" className="button secondary" onClick={() => edit(member)}
            aria-label={"Editar KM de " + employee.name}><Pencil size={14}/>Editar</button></td>
        </tr>;
      })}</tbody>
    </table></div>
    {!visible.length && <p className="km-empty">{registry.members.length ? "Nenhum participante neste filtro." : "Os participantes cadastrados aparecerão aqui."}</p>}
  </section>;
}

