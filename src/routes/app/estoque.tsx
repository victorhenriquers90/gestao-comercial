import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Warehouse } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DataTable, EmptyState, KpiCard, PageHeader, Pager, PageSkeleton, QueryError, Td, TdActions, Th, ThActions, toggleSort, type SortState } from "@/components/shared";
import { SearchField, Toolbar } from "@/components/toolbar";
import { StockCountPanel } from "@/components/stock-count-panel";
import { useDebounced } from "@/hooks/use-debounced";
import { useSearchParam } from "@/hooks/use-search-id";
import { useSelection } from "@/hooks/use-selection";
import { STOCK_TYPE_LABELS, pageTitle } from "@/lib/constants";
import { formatBRL, formatDateTime, formatQty } from "@/lib/format";
import { mensagemDeErro } from "@/lib/run-action";
import { adjustStockFn, listMovementsFn, listStockFn, transferStockFn } from "@/lib/server/catalog";
import { getTenantFn } from "@/lib/server/session";
import { num } from "@/lib/utils";

export const Route = createFileRoute("/app/estoque")({
  head: () => ({ meta: [{ title: pageTitle("Estoque") }] }),
  component: EstoquePage,
});

const PAGE_SIZE = 100;

function EstoquePage() {
  const storeId = useSelection((s) => s.storeId);
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [movPage, setMovPage] = useState(0);
  const filtroDaUrl = useSearchParam("filtro");
  const [filter, setFilter] = useState<"all" | "low" | "zero" | "stale">("all");
  // O painel e o sino apontam para ca com ?filtro=baixo. No efeito, e nao no
  // valor inicial: o sino tambem e clicado com esta tela ja aberta.
  useEffect(() => {
    if (filtroDaUrl !== "baixo") return;
    setFilter("low");
    setAba("saldo");
    setPage(0);
  }, [filtroDaUrl]);
  const [aba, setAba] = useState("saldo");
  /** O indicador do topo filtra os saldos; clicar de novo tira o filtro. */
  function filtrarPor(f: "low" | "zero") {
    setFilter(aba === "saldo" && filter === f ? "all" : f);
    setAba("saldo");
    setPage(0);
  }
  const [sort, setSort] = useState<SortState<"name" | "quantity" | "min_stock" | "cost">>({
    key: "name",
    dir: "asc",
  });
  function onSort(key: typeof sort.key) {
    setSort((s) => toggleSort(s, key));
    setPage(0);
  }
  const [adj, setAdj] = useState<{ variantId: number; name: string } | null>(null);
  const [type, setType] = useState<"entrada" | "saida" | "ajuste" | "perda">("entrada");
  const [qty, setQty] = useState("1");
  const [note, setNote] = useState("");
  // Mesmo padrão de Clientes/Fornecedores/Produtos/Vendas: erro inline no
  // lugar de toast. Só obrigatório quando NÃO é transferência (toStore
  // vazio) -- mesma regra que o toast antigo já aplicava.
  const [noteError, setNoteError] = useState<string | null>(null);
  function validateNote(value: string, transferindo: string) {
    const ok = value.trim().length > 0 || transferindo !== "";
    setNoteError(ok ? null : "Campo obrigatório.");
    return ok;
  }
  const [toStore, setToStore] = useState("");
  const [registrando, setRegistrando] = useState(false);
  useEffect(() => {
    // Sem isto, tipo/quantidade/motivo digitados pra um produto ficavam
    // presos ao abrir "Ajustar" de outro produto.
    setType("entrada");
    setQty("1");
    setNote("");
    setNoteError(null);
    setToStore("");
  }, [adj]);

  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  // keepPreviousData: sem ele cada letra digitada derrubava a pagina inteira
  // para o esqueleto e o campo de busca perdia o foco.
  const termo = useDebounced(q.trim(), 250);
  const stock = useQuery({
    queryKey: ["stock", storeId, termo, filter, page, sort],
    queryFn: () =>
      listStockFn({
        data: {
          storeId: storeId ?? undefined,
          q: termo || undefined,
          filter,
          sort: sort.key,
          dir: sort.dir,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
  });
  const items = stock.data?.items ?? [];
  const total = stock.data?.total ?? 0;
  const kpis = stock.data?.kpis;
  const paginaVazia = !stock.isPlaceholderData && stock.data != null && items.length === 0 && page > 0;
  useEffect(() => {
    if (paginaVazia) setPage(0);
  }, [paginaVazia]);
  const moves = useQuery({
    queryKey: ["moves", storeId, movPage],
    queryFn: () =>
      listMovementsFn({
        data: { storeId: storeId ?? undefined, limit: PAGE_SIZE, offset: movPage * PAGE_SIZE },
      }),
    placeholderData: keepPreviousData,
  });
  const movItems = moves.data?.items ?? [];
  const movTotal = moves.data?.total ?? 0;
  const movPaginaVazia = !moves.isPlaceholderData && moves.data != null && movItems.length === 0 && movPage > 0;
  useEffect(() => {
    if (movPaginaVazia) setMovPage(0);
  }, [movPaginaVazia]);

  if (stock.isPending) return <PageSkeleton />;
  if (stock.error) return <QueryError error={stock.error} fallback="Erro ao carregar o estoque." />;

  return (
    <div>
      <PageHeader title="Estoque" description="Saldos, movimentações e transferência entre lojas." />
      {kpis ? (
        <div className="mb-5 kpi-grid">
          <KpiCard label="Itens em estoque" value={String(kpis.itemsCount)} />
          <KpiCard label="Valor em estoque" value={formatBRL(kpis.stockValue)} />
          <KpiCard
            label="Abaixo do mínimo"
            value={String(kpis.lowCount)}
            tone={kpis.lowCount ? "warning" : "default"}
            onClick={() => filtrarPor("low")}
            active={aba === "saldo" && filter === "low"}
          />
          <KpiCard
            label="Zerados"
            value={String(kpis.zeroCount)}
            tone={kpis.zeroCount ? "danger" : "default"}
            onClick={() => filtrarPor("zero")}
            active={aba === "saldo" && filter === "zero"}
          />
        </div>
      ) : null}
      <Tabs value={aba} onValueChange={setAba}>
        <TabsList>
          <TabsTrigger value="saldo">Saldos</TabsTrigger>
          <TabsTrigger value="mov">Movimentações</TabsTrigger>
          <TabsTrigger value="inv">Inventário</TabsTrigger>
        </TabsList>
        <TabsContent value="saldo">
          <Toolbar>
            <SearchField
              label="Buscar no estoque"
              placeholder="Produto, SKU ou código"
              value={q}
              onChange={(v) => {
                setQ(v);
                setPage(0);
              }}
            />
            <Select
              className="w-auto min-w-48"
              aria-label="Filtro de estoque"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value as typeof filter);
                setPage(0);
              }}
            >
              <option value="all">Todos</option>
              <option value="low">Abaixo do mínimo</option>
              <option value="zero">Zerados</option>
              <option value="stale">Sem giro (45 dias)</option>
            </Select>
          </Toolbar>
          {!items.length ? (
            // Filtro ou busca sem resultado nao e "estoque vazio".
            termo || filter !== "all" ? (
              <EmptyState
                title="Nenhum item neste filtro"
                description={
                  termo
                    ? `Nada encontrado para “${termo}” com o filtro escolhido.`
                    : "Nenhum item atende a este filtro agora."
                }
                action={
                  <Button
                    variant="outline"
                    onClick={() => {
                      setQ("");
                      setFilter("all");
                      setPage(0);
                    }}
                  >
                    Limpar filtros
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={Warehouse}
                title="Nenhum item em estoque"
                description="Cadastre produtos e dê entrada para ver os saldos."
                action={
                  <Button asChild variant="outline">
                    <Link to="/app/produtos">Ir para Produtos</Link>
                  </Button>
                }
              />
            )
          ) : (
            <div className={stock.isPlaceholderData ? "opacity-60 transition-opacity" : undefined} aria-busy={stock.isPlaceholderData}>
            <DataTable
              headers={
                <tr>
                  <Th sortKey="name" sort={sort} onSort={onSort}>Produto</Th>
                  <Th>Loja</Th>
                  <Th className="col-num" sortKey="quantity" sort={sort} onSort={onSort}>Qtd</Th>
                  <Th className="col-num" sortKey="min_stock" sort={sort} onSort={onSort}>Mínimo</Th>
                  <Th className="col-num" sortKey="cost" sort={sort} onSort={onSort}>Custo</Th>
                  <ThActions />
                </tr>
              }
            >
              {items.map((r) => (
                <tr key={`${r.variantId}-${r.storeId}`} className="border-b border-border last:border-0">
                  <Td>
                    <p className="font-medium">{r.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {[r.color, r.size, r.sku].filter(Boolean).join(" · ")}
                    </p>
                  </Td>
                  <Td>{r.storeName ?? "—"}</Td>
                  <Td className="tabular col-num">
                    {r.quantity <= r.minStock && r.minStock > 0 ? (
                      <Badge variant="warning">{formatQty(r.quantity)}</Badge>
                    ) : (
                      formatQty(r.quantity)
                    )}
                  </Td>
                  <Td className="tabular col-num">{formatQty(r.minStock)}</Td>
                  <Td className="tabular col-num">{formatBRL(r.cost)}</Td>
                  <TdActions>
                    <Button size="sm" variant="outline" onClick={() => setAdj({ variantId: r.variantId, name: r.name })}>
                      Ajustar
                    </Button>
                  </TdActions>
                </tr>
              ))}
            </DataTable>
            <Pager page={page} pageSize={PAGE_SIZE} shown={items.length} total={total} onPage={setPage} />
            </div>
          )}
        </TabsContent>
        <TabsContent value="mov">
          {!movItems.length ? (
            <EmptyState icon={Warehouse} title="Nenhuma movimentação ainda" description="Entradas, saídas, ajustes e transferências aparecem aqui." />
          ) : (
            <div className={moves.isPlaceholderData ? "opacity-60 transition-opacity" : undefined} aria-busy={moves.isPlaceholderData}>
              <DataTable
                headers={
                  <tr>
                    <Th>Quando</Th>
                    <Th>Produto</Th>
                    <Th>Tipo</Th>
                    <Th className="col-num">Qtd</Th>
                    <Th className="col-num">Antes</Th>
                    <Th className="col-num">Depois</Th>
                    <Th>Obs.</Th>
                  </tr>
                }
              >
                {movItems.map((m) => (
                  <tr key={String(m.id)} className="border-b border-border last:border-0">
                    <Td>{formatDateTime(String(m.created_at))}</Td>
                    <Td>
                      {String(m.name)} {[m.color, m.size].filter(Boolean).join(" ")}
                    </Td>
                    <Td>{STOCK_TYPE_LABELS[String(m.type)] ?? String(m.type)}</Td>
                    <Td className="tabular col-num">{formatQty(num(m.quantity))}</Td>
                    <Td className="tabular col-num">{formatQty(num(m.previous_qty))}</Td>
                    <Td className="tabular col-num">{formatQty(num(m.new_qty))}</Td>
                    <Td className="text-muted-foreground">{String(m.note ?? "")}</Td>
                  </tr>
                ))}
              </DataTable>
              <Pager page={movPage} pageSize={PAGE_SIZE} shown={movItems.length} total={movTotal} onPage={setMovPage} />
            </div>
          )}
        </TabsContent>
        <TabsContent value="inv">
          <StockCountPanel storeId={storeId ?? tenant.data?.defaultStoreId ?? null} />
        </TabsContent>
      </Tabs>

      <Dialog open={!!adj} onOpenChange={() => setAdj(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Movimentar {adj?.name}</DialogTitle>
          </DialogHeader>
          <Field label="Tipo">
            <Select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
              <option value="entrada">Entrada</option>
              <option value="saida">Saída</option>
              <option value="ajuste">Ajuste (define delta)</option>
              <option value="perda">Perda</option>
            </Select>
          </Field>
          <Field label="Quantidade" className="mt-block">
            <Input type="number" value={qty} onChange={(e) => setQty(e.target.value)} />
            {type === "ajuste" && !toStore ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Pode ser negativo, pra corrigir a contagem pra baixo (ex. -3).
              </p>
            ) : null}
          </Field>
          <Field label="Motivo" className="mt-block" error={noteError ?? undefined}>
            <Textarea
              value={note}
              aria-invalid={noteError != null}
              onChange={(e) => {
                setNote(e.target.value);
                if (noteError && (e.target.value.trim() || toStore)) setNoteError(null);
              }}
              onBlur={(e) => validateNote(e.target.value, toStore)}
            />
          </Field>
          <Field label="Transferir para loja" className="mt-block">
            <Select
              value={toStore}
              onChange={(e) => {
                setToStore(e.target.value);
                // Motivo deixa de ser obrigatório assim que vira transferência.
                if (noteError && e.target.value) setNoteError(null);
              }}
            >
              <option value="">Não transferir</option>
              {(tenant.data?.stores ?? [])
                .filter((s) => String(s.id) !== String(storeId))
                .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <DialogFooter>
          <Button
            disabled={registrando}
            onClick={async () => {
              if (!adj || !storeId || registrando) return;
              if (!validateNote(note, toStore)) return;
              // Quantidade validada: campo vazio virava Number("") = 0 e
              // registrava uma movimentacao de 0 unidade. E a trava evita que
              // dois cliques movimentem o estoque duas vezes -- numa loja de
              // roupa, estoque a mais que o real vira venda de peca que nao
              // existe.
              //
              // "ajuste" sem transferencia aceita negativo (corrige contagem
              // pra baixo -- ver parseStockDelta/adjustStockFn); os outros
              // tipos e a transferencia continuam exigindo positivo, porque
              // a direcao deles ja vem do tipo escolhido.
              const quantidade = Number(qty);
              const ajusteLivre = type === "ajuste" && !toStore;
              if (!Number.isFinite(quantidade) || (ajusteLivre ? quantidade === 0 : quantidade <= 0)) {
                return toast.error(
                  ajusteLivre ? "Informe um ajuste diferente de zero." : "Informe uma quantidade maior que zero.",
                );
              }
              setRegistrando(true);
              try {
                if (toStore) {
                  await transferStockFn({
                    data: {
                      fromStoreId: storeId,
                      toStoreId: Number(toStore),
                      variantId: adj.variantId,
                      quantity: quantidade,
                      note,
                    },
                  });
                } else {
                  await adjustStockFn({
                    data: {
                      storeId,
                      variantId: adj.variantId,
                      type,
                      quantity: quantidade,
                      note,
                    },
                  });
                }
                toast.success("Estoque atualizado.");
                setAdj(null);
                void qc.invalidateQueries({ queryKey: ["stock"] });
                void qc.invalidateQueries({ queryKey: ["moves"] });
              } catch (e) {
                toast.error(mensagemDeErro(e));
              } finally {
                setRegistrando(false);
              }
            }}
          >
            {registrando ? "Registrando…" : "Registrar"}
          </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
