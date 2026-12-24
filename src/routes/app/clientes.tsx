import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { clickableRow, DataTable, EmptyState, KpiCard, PageHeader, Pager, PageSkeleton, QueryError, Td, Th, toggleSort, type SortState } from "@/components/shared";
import { SearchField, Toolbar } from "@/components/toolbar";
import { CrmStageLabel } from "@/components/crm-stage";
import { CustomerPanel } from "@/components/customer-panel";
import { useDebounced } from "@/hooks/use-debounced";
import { useSearchId, useSearchParam } from "@/hooks/use-search-id";
import { CRM_STAGE_LABELS, CRM_STAGES, isCrmStage, pageTitle, type CrmStage } from "@/lib/constants";
import { formatBRL, formatDoc, formatPhone } from "@/lib/format";
import { parseBrDocument, maskCnpj, maskCpf } from "@/lib/document";
import { can } from "@/lib/permissions";
import { mensagemDeErro } from "@/lib/run-action";
import { listCustomersFn, saveCustomerFn } from "@/lib/server/party";
import { getTenantFn } from "@/lib/server/session";

export const Route = createFileRoute("/app/clientes")({
  head: () => ({ meta: [{ title: pageTitle("Clientes") }] }),
  component: ClientesPage,
});

const PAGE_SIZE = 100;

function ClientesPage() {
  const qc = useQueryClient();
  const searchId = useSearchId();
  // O quadro do CRM aponta pra ca (?etapa=) quando uma coluna tem mais cartoes do que cabe nela.
  const etapaDaUrl = useSearchParam("etapa");
  const [q, setQ] = useState("");
  const [etapa, setEtapa] = useState<CrmStage | "">(etapaDaUrl && isCrmStage(etapaDaUrl) ? etapaDaUrl : "");
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<SortState<"name" | "stage" | "total_bought" | "open_balance">>({
    key: "name",
    dir: "asc",
  });
  function onSort(key: typeof sort.key) {
    setSort((s) => toggleSort(s, key));
    setPage(0);
  }
  const [open, setOpen] = useState(false);
  // Risco menor que em compras/devolucoes (o documento e unico por empresa,
  // migration 0020, entao a duplicata esbarra na restricao) -- mas documento
  // em branco e permitido, e ai o duplo clique cria dois cadastros iguais.
  const [salvando, setSalvando] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [form, setForm] = useState({ kind: "pf", name: "", document: "", phone: "", email: "", city: "", creditLimit: 0, notes: "" });
  // Validação de campo: antes o nome vazio só rejeitava no servidor (toast
  // depois do clique em Salvar, sem indicação de QUAL campo). Erro some
  // assim que o campo deixa de estar vazio, não só no próximo Salvar --
  // feedback imediato de que corrigiu.
  const [nameError, setNameError] = useState<string | null>(null);
  function validateName(value: string) {
    const ok = value.trim().length > 0;
    setNameError(ok ? null : "Campo obrigatório.");
    return ok;
  }

  // keepPreviousData: sem ele cada letra digitada derrubava a pagina inteira
  // para o esqueleto e o campo de busca perdia o foco.
  const termo = useDebounced(q.trim(), 250);
  const list = useQuery({
    queryKey: ["customers", "list", termo, etapa, page, sort],
    queryFn: () =>
      listCustomersFn({
        data: {
          q: termo || undefined,
          stage: etapa || undefined,
          sort: sort.key,
          dir: sort.dir,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const kpis = list.data?.kpis;
  // O servidor manda total_bought e open_balance nulos pra quem nao tem
  // sales.store (caixa, pdv); as duas colunas somem juntas.
  const veTotais = kpis?.totalBought != null;
  const paginaVazia = !list.isPlaceholderData && list.data != null && items.length === 0 && page > 0;
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  // "Novo cliente" grava via saveCustomerFn, que exige customers.write --
  // caixa/financeiro tem so customers.read.
  const podeGerenciarClientes = tenant.data ? can(tenant.data.role, "customers.write") : false;

  useEffect(() => {
    if (searchId) setDetailId(searchId);
  }, [searchId]);

  useEffect(() => {
    if (etapaDaUrl && isCrmStage(etapaDaUrl)) {
      setEtapa(etapaDaUrl);
      setPage(0);
    }
  }, [etapaDaUrl]);

  useEffect(() => {
    // Clientes apagados/filtrados com a pagina N aberta: volta pro comeco em vez de mostrar "vazio".
    if (paginaVazia) setPage(0);
  }, [paginaVazia]);

  if (list.isPending) return <PageSkeleton />;
  if (list.error) return <QueryError error={list.error} fallback="Erro ao carregar clientes." />;

  return (
    <div>
      <PageHeader
        title="Clientes"
        description="Pessoa física, jurídica e histórico comercial."
        actions={podeGerenciarClientes ? <Button onClick={() => setOpen(true)}>Novo cliente</Button> : undefined}
      />
      {kpis ? (
        <div className="mb-5 kpi-grid">
          <KpiCard label="Clientes" value={String(kpis.customerCount)} />
          {kpis.totalBought != null ? (
            <KpiCard label="Total comprado" value={formatBRL(kpis.totalBought)} tone="success" />
          ) : null}
          {kpis.openBalance != null ? (
            <KpiCard
              label="Em aberto"
              value={formatBRL(kpis.openBalance)}
              tone={kpis.openBalance ? "warning" : "default"}
            />
          ) : null}
          {kpis.debtorCount != null ? <KpiCard label="Devedores" value={String(kpis.debtorCount)} /> : null}
        </div>
      ) : null}
      <Toolbar>
        <SearchField
          label="Buscar cliente por nome, documento ou telefone"
          placeholder="Nome, documento ou telefone"
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(0);
          }}
        />
        <Select
          className="w-auto min-w-44"
          aria-label="Filtrar por etapa do CRM"
          value={etapa}
          onChange={(e) => {
            setEtapa(e.target.value as CrmStage | "");
            setPage(0);
          }}
        >
          <option value="">Todas as etapas</option>
          {CRM_STAGES.map((s) => (
            <option key={s} value={s}>
              {CRM_STAGE_LABELS[s]}
            </option>
          ))}
        </Select>
      </Toolbar>
      {!items.length ? (
        // Busca/filtro sem resultado nao e "nenhum cliente cadastrado".
        termo || etapa ? (
          <EmptyState
            title={
              termo
                ? `Nenhum cliente encontrado para “${termo}”${etapa ? ` na etapa ${CRM_STAGE_LABELS[etapa]}` : ""}`
                : `Nenhum cliente na etapa ${etapa ? CRM_STAGE_LABELS[etapa] : ""}`
            }
            description="Confira a grafia, busque pelo documento ou telefone, ou mude a etapa."
            action={
              <Button
                variant="outline"
                onClick={() => {
                  setQ("");
                  setEtapa("");
                  setPage(0);
                }}
              >
                Limpar filtros
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Users}
            title="Nenhum cliente cadastrado"
            description="Cadastre o primeiro cliente para vender a prazo e usar o CRM."
            action={
              podeGerenciarClientes ? (
                <Button onClick={() => setOpen(true)}>Cadastrar primeiro cliente</Button>
              ) : undefined
            }
          />
        )
      ) : (
        <div className={list.isPlaceholderData ? "opacity-60 transition-opacity" : undefined} aria-busy={list.isPlaceholderData}>
        <DataTable
          headers={
            <tr>
              <Th sortKey="name" sort={sort} onSort={onSort}>Nome</Th>
              <Th>Documento</Th>
              <Th>Telefone</Th>
              <Th sortKey="stage" sort={sort} onSort={onSort}>CRM</Th>
              {veTotais ? (
                <Th className="col-num" sortKey="total_bought" sort={sort} onSort={onSort}>Total comprado</Th>
              ) : null}
              {veTotais ? (
                <Th className="col-num" sortKey="open_balance" sort={sort} onSort={onSort}>Em aberto</Th>
              ) : null}
            </tr>
          }
        >
          {items.map((c) => (
            <tr
              key={c.id}
              className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/50"
              {...clickableRow(() => setDetailId(c.id))}
            >
              <Td className="font-medium">{c.name}</Td>
              <Td>{formatDoc(c.document)}</Td>
              <Td className="tabular">{c.phone ? formatPhone(c.phone) : "—"}</Td>
              <Td>
                <CrmStageLabel stage={c.crm_stage} />
              </Td>
              {c.total_bought != null ? <Td className="tabular col-num">{formatBRL(c.total_bought)}</Td> : null}
              {c.open_balance != null ? <Td className="tabular col-num">{formatBRL(c.open_balance)}</Td> : null}
            </tr>
          ))}
        </DataTable>
        <Pager page={page} pageSize={PAGE_SIZE} shown={items.length} total={total} onPage={setPage} />
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Novo cliente</DialogTitle>
          </DialogHeader>
          <div className="grid gap-block">
            <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              <option value="pf">Pessoa física</option>
              <option value="pj">Pessoa jurídica</option>
            </Select>
            <Field label="Nome / Razão social" error={nameError ?? undefined}>
              <Input
                value={form.name}
                aria-invalid={nameError != null}
                onChange={(e) => {
                  setForm({ ...form, name: e.target.value });
                  if (nameError && e.target.value.trim()) setNameError(null);
                }}
                onBlur={(e) => validateName(e.target.value)}
              />
            </Field>
            <Field label={form.kind === "pj" ? "CNPJ" : "CPF"}>
              <Input
                value={form.document}
                inputMode="numeric"
                placeholder={form.kind === "pj" ? "00.000.000/0000-00" : "000.000.000-00"}
                onChange={(e) =>
                  setForm({
                    ...form,
                    document: form.kind === "pj" ? maskCnpj(e.target.value) : maskCpf(e.target.value),
                  })
                }
              />
            </Field>
            <Field label="Telefone / WhatsApp">
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </Field>
            <Field label="E-mail">
              <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <Field label="Cidade">
              <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </Field>
            <Field label="Limite de crédito">
              <Input type="number" value={form.creditLimit} onChange={(e) => setForm({ ...form, creditLimit: Number(e.target.value) })} />
            </Field>
            <Textarea placeholder="Observações" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
          <DialogFooter>
            <Button
              disabled={salvando}
              onClick={async () => {
                if (salvando) return;
                if (!validateName(form.name)) return;
                setSalvando(true);
                try {
                  parseBrDocument(form.document, form.kind === "pj" ? "cnpj" : "cpf");
                  await saveCustomerFn({
                    data: {
                      kind: form.kind,
                      name: form.name,
                      document: form.document,
                      phone: form.phone,
                      whatsapp: form.phone,
                      email: form.email,
                      city: form.city,
                      creditLimit: form.creditLimit,
                      notes: form.notes,
                    },
                  });
                  toast.success("Cliente salvo.");
                  setOpen(false);
                  void qc.invalidateQueries({ queryKey: ["customers"] });
                } catch (e) {
                  toast.error(mensagemDeErro(e));
                } finally {
                  setSalvando(false);
                }
              }}
            >
              {salvando ? "Salvando…" : "Salvar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CustomerPanel
        customerId={detailId}
        open={detailId != null}
        onOpenChange={(o) => {
          if (!o) setDetailId(null);
        }}
      />
    </div>
  );
}
