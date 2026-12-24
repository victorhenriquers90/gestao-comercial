import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Truck } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, statusBadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { clickableRow, ConfirmBar, DataTable, EmptyState, KpiCard, PageHeader, Pager, PageSkeleton, PanelSkeleton, QueryError, Td, TdActions, Th, ThActions, toggleSort, type SortState } from "@/components/shared";
import { SearchField, Toolbar } from "@/components/toolbar";
import { PurchaseDialog, type PurchaseDetail } from "@/components/purchase-dialog";
import { PurchaseSuggestionPanel } from "@/components/purchase-suggestion-panel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDebounced } from "@/hooks/use-debounced";
import { useSearchId } from "@/hooks/use-search-id";
import { useSelection } from "@/hooks/use-selection";
import { PURCHASE_STATUS_LABELS, pageTitle } from "@/lib/constants";
import { formatBRL, formatDate, formatDateTime, formatQty, splitItemName } from "@/lib/format";
import { checkUndoReceiveWindow } from "@/lib/purchase-undo";
import { mensagemDeErro } from "@/lib/run-action";
import {
  getPurchaseFn,
  listPurchasesFn,
  receivePurchaseFn,
  undoReceivePurchaseFn,
} from "@/lib/server/catalog";

export const Route = createFileRoute("/app/compras")({
  head: () => ({ meta: [{ title: pageTitle("Compras") }] }),
  component: ComprasPage,
});

function ComprasPage() {
  const storeId = useSelection((s) => s.storeId);
  const qc = useQueryClient();
  const searchId = useSearchId();
  const [open, setOpen] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  /**
   * Travas de envio. Uma compra da entrada no estoque E cria conta a pagar,
   * entao um clique repetido nao gera "so" um registro a mais: duplica o
   * saldo do produto e a divida com o fornecedor. `recebendoId` guarda o
   * pedido especifico para nao travar a linha inteira da tabela.
   */
  const [recebendoId, setRecebendoId] = useState<number | null>(null);
  const [desfazendoId, setDesfazendoId] = useState<number | null>(null);
  const [confirmReceive, setConfirmReceive] = useState<number | null>(null);
  const [confirmUndo, setConfirmUndo] = useState<number | null>(null);
  /** Pedido aberto para editar. `vez` recomeca o formulario com os dados novos a cada abertura. */
  const [edicao, setEdicao] = useState<{ vez: number; pedido: PurchaseDetail } | null>(null);
  const [editando, setEditando] = useState(false);
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 100;
  const [listQ, setListQ] = useState("");
  const listTermo = useDebounced(listQ.trim(), 250);
  const [sort, setSort] = useState<SortState<"number" | "supplier" | "status" | "total" | "expected">>({
    key: "number",
    dir: "desc",
  });
  function onSort(key: typeof sort.key) {
    setSort((s) => toggleSort(s, key));
    setPage(0);
  }

  const list = useQuery({
    queryKey: ["purchases", storeId, listTermo, page, sort],
    queryFn: () =>
      listPurchasesFn({
        data: {
          storeId: storeId ?? undefined,
          q: listTermo || undefined,
          sort: sort.key,
          dir: sort.dir,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
  });
  const purchases = list.data?.items ?? [];
  const purchasesTotal = list.data?.total ?? 0;
  const kpis = list.data?.kpis;
  const paginaVazia = !list.isPlaceholderData && list.data != null && purchases.length === 0 && page > 0;
  useEffect(() => {
    if (paginaVazia) setPage(0);
  }, [paginaVazia]);
  const detail = useQuery({
    queryKey: ["purchase", detailId],
    queryFn: () => getPurchaseFn({ data: { id: detailId! } }),
    enabled: detailId != null,
  });

  useEffect(() => {
    if (searchId) setDetailId(searchId);
  }, [searchId]);

  if (list.isPending) return <PageSkeleton />;
  if (list.error) return <QueryError error={list.error} fallback="Erro ao carregar compras." />;

  async function receive(id: number) {
    if (recebendoId != null) return;
    setRecebendoId(id);
    try {
      await receivePurchaseFn({ data: { id } });
      toast.success("Pedido recebido. Estoque e contas atualizados.");
      void qc.invalidateQueries({ queryKey: ["purchases"] });
      void qc.invalidateQueries({ queryKey: ["purchase"] });
      void qc.invalidateQueries({ queryKey: ["stock"] });
      void qc.invalidateQueries({ queryKey: ["ap"] });
      void qc.invalidateQueries({ queryKey: ["suppliers"] });
    } catch (e) {
      toast.error(mensagemDeErro(e));
    } finally {
      setRecebendoId(null);
    }
  }

  async function undoReceive(id: number) {
    if (desfazendoId != null) return;
    setDesfazendoId(id);
    try {
      await undoReceivePurchaseFn({ data: { id } });
      toast.success("Recebimento desfeito. Estoque e conta a pagar revertidos.");
      void qc.invalidateQueries({ queryKey: ["purchases"] });
      void qc.invalidateQueries({ queryKey: ["purchase"] });
      void qc.invalidateQueries({ queryKey: ["stock"] });
      void qc.invalidateQueries({ queryKey: ["ap"] });
      void qc.invalidateQueries({ queryKey: ["suppliers"] });
    } catch (e) {
      toast.error(mensagemDeErro(e));
    } finally {
      setDesfazendoId(null);
    }
  }

  const p = detail.data?.purchase;

  function editar(pedido: PurchaseDetail) {
    setEdicao((e) => ({ vez: (e?.vez ?? 0) + 1, pedido }));
    setDetailId(null);
    setEditando(true);
  }

  return (
    <div>
      <PageHeader
        title="Compras"
        description="Pedidos, recebimento e atualização automática de estoque e custo."
        actions={<Button onClick={() => setOpen(true)}>Novo pedido</Button>}
      />
      {kpis ? (
        <div className="mb-5 kpi-grid">
          <KpiCard label="Pedidos" value={String(kpis.purchaseCount)} />
          <KpiCard label="Em aberto" value={String(kpis.openCount)} />
          <KpiCard
            label="Valor em aberto"
            value={formatBRL(kpis.openValue)}
            tone={kpis.openValue ? "warning" : "default"}
          />
          <KpiCard label="Recebido" value={formatBRL(kpis.receivedValue)} tone="success" />
        </div>
      ) : null}
      <Tabs defaultValue="pedidos">
        <TabsList>
          <TabsTrigger value="pedidos">Pedidos</TabsTrigger>
          <TabsTrigger value="sugestao">Sugestão de compra</TabsTrigger>
        </TabsList>
        <TabsContent value="pedidos">
      <Toolbar>
        <SearchField
          label="Buscar pedido de compra por número ou fornecedor"
          placeholder="Nº do pedido ou fornecedor"
          value={listQ}
          onChange={(v) => {
            setListQ(v);
            setPage(0);
          }}
        />
      </Toolbar>
      {!purchases.length ? (
        <EmptyState
          icon={listTermo ? undefined : Truck}
          title={listTermo ? `Nenhum pedido encontrado para “${listTermo}”` : "Nenhum pedido de compra"}
          description={listTermo ? undefined : "Crie o primeiro pedido para abastecer o estoque."}
          action={listTermo ? undefined : <Button onClick={() => setOpen(true)}>Novo pedido</Button>}
        />
      ) : (
        <div className={list.isPlaceholderData ? "opacity-60 transition-opacity" : undefined} aria-busy={list.isPlaceholderData}>
        <DataTable
          headers={
            <tr>
              <Th sortKey="number" sort={sort} onSort={onSort}>Nº</Th>
              <Th sortKey="supplier" sort={sort} onSort={onSort}>Fornecedor</Th>
              <Th sortKey="status" sort={sort} onSort={onSort}>Status</Th>
              <Th className="col-num" sortKey="total" sort={sort} onSort={onSort}>Total</Th>
              <Th sortKey="expected" sort={sort} onSort={onSort}>Previsão</Th>
              <ThActions />
            </tr>
          }
        >
          {purchases.map((row) => (
            <tr
              key={row.id}
              className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/50"
              {...clickableRow(() => setDetailId(row.id))}
            >
              <Td className="tabular">{row.number}</Td>
              <Td>{row.supplierName ?? "—"}</Td>
              <Td>
                <Badge variant={statusBadgeVariant(row.status)}>
                  {PURCHASE_STATUS_LABELS[row.status] ?? row.status}
                </Badge>
              </Td>
              <Td className="tabular col-num">{formatBRL(row.total)}</Td>
              <Td>{formatDate(row.expectedAt)}</Td>
              <TdActions>
                {row.status !== "recebido" && row.status !== "cancelado" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={recebendoId != null}
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmReceive(row.id);
                    }}
                  >
                    {recebendoId === row.id ? "Recebendo…" : "Receber"}
                  </Button>
                ) : null}
              </TdActions>
            </tr>
          ))}
        </DataTable>
        <Pager page={page} pageSize={PAGE_SIZE} shown={purchases.length} total={purchasesTotal} onPage={setPage} />
        </div>
      )}
        </TabsContent>
        <TabsContent value="sugestao">
          <PurchaseSuggestionPanel storeId={storeId ?? null} onCreated={setDetailId} />
        </TabsContent>
      </Tabs>

      <PurchaseDialog open={open} onOpenChange={setOpen} storeId={storeId ?? null} />
      {edicao ? (
        <PurchaseDialog
          key={edicao.vez}
          open={editando}
          onOpenChange={setEditando}
          storeId={storeId ?? null}
          edit={edicao.pedido}
        />
      ) : null}

      <Dialog
        open={detailId != null}
        onOpenChange={(o) => {
          if (!o) setDetailId(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{p ? `Pedido nº ${p.number}` : "Pedido"}</DialogTitle>
          </DialogHeader>
          {!p ? (
            <PanelSkeleton rows={4} />
          ) : (
            <div className="space-y-block text-sm">
              <p className="text-muted-foreground">
                {p.supplierName ?? "Sem fornecedor"} · {p.storeName}
                {p.createdAt ? ` · ${formatDateTime(p.createdAt)}` : ""}
              </p>
              <Badge variant={statusBadgeVariant(p.status)}>
                {PURCHASE_STATUS_LABELS[p.status] ?? p.status}
              </Badge>
              {p.expectedAt && p.status !== "recebido" ? (
                <p className="text-muted-foreground">Previsão de entrega: {formatDate(p.expectedAt)}</p>
              ) : null}
              {p.notes ? <p className="text-muted-foreground">{p.notes}</p> : null}
              {/* Quantidade separada do nome: "Calça · Azul · 38 · 10" nao dizia
                  se 38 era tamanho ou quantidade. */}
              <ul className="divide-y divide-border">
                {(detail.data?.items ?? []).map((i) => {
                  const { name, variant } = splitItemName(i.description);
                  return (
                    <li key={i.id} className="flex items-start justify-between gap-4 py-2">
                      <span className="min-w-0">
                        <span className="block font-medium">{name}</span>
                        {variant ? <span className="block text-xs text-muted-foreground">{variant}</span> : null}
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="tabular block">{formatBRL(i.total)}</span>
                        <span className="tabular block text-xs text-muted-foreground">
                          {formatQty(i.quantity)} × {formatBRL(i.unitCost)}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="space-y-1 border-t border-border pt-2">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span className="tabular">{formatBRL(p.subtotal)}</span>
                </div>
                {p.freight ? (
                  <div className="flex justify-between">
                    <span>Frete</span>
                    <span className="tabular">{formatBRL(p.freight)}</span>
                  </div>
                ) : null}
                {p.discount ? (
                  <div className="flex justify-between">
                    <span>Desconto</span>
                    <span className="tabular">−{formatBRL(p.discount)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between font-medium">
                  <span>Total</span>
                  <span className="tabular">{formatBRL(p.total)}</span>
                </div>
              </div>
              {p.status !== "recebido" && p.status !== "cancelado" ? (
                <DialogFooter>
                  <Button variant="outline" disabled={recebendoId === p.id} onClick={() => editar(detail.data!)}>
                    Editar
                  </Button>
                  <Button disabled={recebendoId === p.id} onClick={() => setConfirmReceive(p.id)}>
                    {recebendoId === p.id ? "Recebendo…" : "Receber pedido"}
                  </Button>
                </DialogFooter>
              ) : p.receivedAt ? (
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Recebido em {formatDateTime(p.receivedAt)}</p>
                  {/* So mostra o botao dentro da janela: o servidor e quem
                      decide de verdade (tambem confere estoque e pagamento),
                      mas nao adianta oferecer um botao que vai recusar na
                      certa pra quem abriu um pedido recebido ha dias. */}
                  {checkUndoReceiveWindow(p.receivedAt).ok ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={desfazendoId === p.id}
                      onClick={() => setConfirmUndo(p.id)}
                    >
                      {desfazendoId === p.id
                        ? "Desfazendo…"
                        : `Desfazer recebimento (${checkUndoReceiveWindow(p.receivedAt).minutosRestantes} min restantes)`}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmBar
        open={confirmReceive != null}
        title={`Receber o pedido${
          confirmReceive != null
            ? " nº " + (purchases.find((x) => x.id === confirmReceive)?.number ?? confirmReceive)
            : ""
        }? Lança o estoque e a conta a pagar na hora.`}
        confirmLabel="Receber pedido"
        onCancel={() => setConfirmReceive(null)}
        onConfirm={() => {
          const id = confirmReceive!;
          setConfirmReceive(null);
          void receive(id);
        }}
      />

      <ConfirmBar
        open={confirmUndo != null}
        title={`Desfazer o recebimento${
          confirmUndo != null
            ? " do pedido nº " + (purchases.find((x) => x.id === confirmUndo)?.number ?? confirmUndo)
            : ""
        }? Reverte estoque e conta a pagar.`}
        confirmLabel="Desfazer recebimento"
        danger
        onCancel={() => setConfirmUndo(null)}
        onConfirm={() => {
          const id = confirmUndo!;
          setConfirmUndo(null);
          void undoReceive(id);
        }}
      />
    </div>
  );
}
