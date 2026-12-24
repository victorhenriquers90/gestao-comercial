import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Factory } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { SupplierPanel } from "@/components/supplier-panel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { clickableRow, DataTable, EmptyState, KpiCard, PageHeader, Pager, PageSkeleton, QueryError, Td, Th, toggleSort, type SortState } from "@/components/shared";
import { SearchField, Toolbar } from "@/components/toolbar";
import { useDebounced } from "@/hooks/use-debounced";
import { useSearchId } from "@/hooks/use-search-id";
import { pageTitle } from "@/lib/constants";
import { formatBRL, formatDoc, formatPhone } from "@/lib/format";
import { parseCnpj, maskCnpj } from "@/lib/document";
import { can } from "@/lib/permissions";
import { mensagemDeErro } from "@/lib/run-action";
import { listSuppliersFn, saveSupplierFn } from "@/lib/server/party";
import { getTenantFn } from "@/lib/server/session";

export const Route = createFileRoute("/app/fornecedores")({
  head: () => ({ meta: [{ title: pageTitle("Fornecedores") }] }),
  component: FornecedoresPage,
});

const PAGE_SIZE = 100;

function FornecedoresPage() {
  const qc = useQueryClient();
  const searchId = useSearchId();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<SortState<"name" | "total_bought" | "orders" | "open_balance">>({
    key: "name",
    dir: "asc",
  });
  function onSort(key: typeof sort.key) {
    setSort((s) => toggleSort(s, key));
    setPage(0);
  }
  const [open, setOpen] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [form, setForm] = useState({
    legalName: "",
    tradeName: "",
    document: "",
    email: "",
    phone: "",
    representative: "",
    notes: "",
  });
  // Mesmo padrão de clientes.tsx: razão social vazia só rejeitava no
  // servidor (toast depois do Salvar, sem indicação de qual campo).
  const [legalNameError, setLegalNameError] = useState<string | null>(null);
  function validateLegalName(value: string) {
    const ok = value.trim().length > 0;
    setLegalNameError(ok ? null : "Campo obrigatório.");
    return ok;
  }

  // keepPreviousData: igual Clientes -- sem ele cada letra digitada trocava a
  // chave da consulta, a pagina virava PageSkeleton e o campo de busca
  // perdia o foco.
  const termo = useDebounced(q.trim(), 250);
  const list = useQuery({
    queryKey: ["suppliers", "list", termo, page, sort],
    queryFn: () =>
      listSuppliersFn({
        data: { q: termo || undefined, sort: sort.key, dir: sort.dir, limit: PAGE_SIZE, offset: page * PAGE_SIZE },
      }),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const kpis = list.data?.kpis;
  const paginaVazia = !list.isPlaceholderData && list.data != null && items.length === 0 && page > 0;
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  // "Novo fornecedor" grava via saveSupplierFn, que exige suppliers.write --
  // financeiro tem so suppliers.read.
  const podeGerenciarFornecedores = tenant.data ? can(tenant.data.role, "suppliers.write") : false;

  useEffect(() => {
    if (searchId) setDetailId(searchId);
  }, [searchId]);

  useEffect(() => {
    // Fornecedores apagados/filtrados com a pagina N aberta: volta pro comeco em vez de mostrar "vazio".
    if (paginaVazia) setPage(0);
  }, [paginaVazia]);

  if (list.isPending) return <PageSkeleton />;
  if (list.error) return <QueryError error={list.error} fallback="Erro ao carregar fornecedores." />;

  return (
    <div>
      <PageHeader
        title="Fornecedores"
        description="Ficha 360, pedidos e contas a pagar vinculadas."
        actions={
          podeGerenciarFornecedores ? <Button onClick={() => setOpen(true)}>Novo fornecedor</Button> : undefined
        }
      />
      {kpis ? (
        <div className="mb-5 kpi-grid">
          <KpiCard label="Fornecedores" value={String(kpis.supplierCount)} />
          <KpiCard label="Total comprado" value={formatBRL(kpis.totalBought)} />
          <KpiCard
            label="A pagar"
            value={formatBRL(kpis.openBalance)}
            tone={kpis.openBalance ? "warning" : "default"}
          />
          <KpiCard label="Com saldo em aberto" value={String(kpis.debtorCount)} />
        </div>
      ) : null}
      <Toolbar>
        <SearchField
          label="Buscar fornecedor por razão social, nome fantasia ou CNPJ"
          placeholder="Razão social, nome fantasia ou CNPJ"
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(0);
          }}
        />
      </Toolbar>
      {!items.length ? (
        // Busca sem resultado nao e "nenhum fornecedor cadastrado".
        termo ? (
          <EmptyState
            title={`Nenhum fornecedor encontrado para “${termo}”`}
            description="Confira a grafia ou busque pelo CNPJ."
            action={
              <Button variant="outline" onClick={() => { setQ(""); setPage(0); }}>
                Limpar busca
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Factory}
            title="Nenhum fornecedor cadastrado"
            description="Cadastre o primeiro fornecedor para emitir pedidos de compra."
            action={
              podeGerenciarFornecedores ? (
                <Button onClick={() => setOpen(true)}>Cadastrar primeiro fornecedor</Button>
              ) : undefined
            }
          />
        )
      ) : (
        <div className={list.isPlaceholderData ? "opacity-60 transition-opacity" : undefined} aria-busy={list.isPlaceholderData}>
        <DataTable
          headers={
            <tr>
              <Th sortKey="name" sort={sort} onSort={onSort}>Fornecedor</Th>
              <Th>CNPJ</Th>
              <Th>Contato</Th>
              <Th className="col-num" sortKey="total_bought" sort={sort} onSort={onSort}>Comprado</Th>
              <Th className="col-num" sortKey="orders" sort={sort} onSort={onSort}>Pedidos</Th>
              <Th className="col-num" sortKey="open_balance" sort={sort} onSort={onSort}>A pagar</Th>
            </tr>
          }
        >
          {items.map((s) => (
            <tr
              key={s.id}
              className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/50"
              {...clickableRow(() => setDetailId(s.id))}
            >
              <Td>
                <p className="font-medium">{s.tradeName || s.legalName}</p>
                <p className="text-xs text-muted-foreground">{s.legalName}</p>
              </Td>
              <Td>{formatDoc(s.document)}</Td>
              <Td>{s.phone ? formatPhone(s.phone) : (s.email ?? "—")}</Td>
              <Td className="tabular col-num">{formatBRL(s.totalBought)}</Td>
              <Td className="tabular col-num">{s.orders}</Td>
              <Td className="tabular col-num">{formatBRL(s.openBalance)}</Td>
            </tr>
          ))}
        </DataTable>
        <Pager page={page} pageSize={PAGE_SIZE} shown={items.length} total={total} onPage={setPage} />
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Novo fornecedor</DialogTitle>
          </DialogHeader>
          <div className="grid gap-block">
            <Field label="Razão social" error={legalNameError ?? undefined}>
              <Input
                value={form.legalName}
                aria-invalid={legalNameError != null}
                onChange={(e) => {
                  setForm({ ...form, legalName: e.target.value });
                  if (legalNameError && e.target.value.trim()) setLegalNameError(null);
                }}
                onBlur={(e) => validateLegalName(e.target.value)}
              />
            </Field>
            <Field label="Nome fantasia">
              <Input value={form.tradeName} onChange={(e) => setForm({ ...form, tradeName: e.target.value })} />
            </Field>
            <Field label="CNPJ">
              <Input
                value={form.document}
                inputMode="numeric"
                placeholder="00.000.000/0000-00"
                onChange={(e) => setForm({ ...form, document: maskCnpj(e.target.value) })}
              />
            </Field>
            <Field label="E-mail">
              <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <Field label="Telefone">
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </Field>
            <Field label="Representante">
              <Input
                value={form.representative}
                onChange={(e) => setForm({ ...form, representative: e.target.value })}
              />
            </Field>
            <Textarea
              placeholder="Observações"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </div>
          <DialogFooter>
            <Button
              disabled={salvando}
              onClick={async () => {
                if (salvando) return;
                if (!validateLegalName(form.legalName)) return;
                setSalvando(true);
                try {
                  parseCnpj(form.document);
                  await saveSupplierFn({ data: form });
                  toast.success("Fornecedor salvo.");
                  setOpen(false);
                  void qc.invalidateQueries({ queryKey: ["suppliers"] });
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
      <SupplierPanel
        supplierId={detailId}
        open={detailId != null}
        onOpenChange={(o) => {
          if (!o) setDetailId(null);
        }}
      />
    </div>
  );
}
