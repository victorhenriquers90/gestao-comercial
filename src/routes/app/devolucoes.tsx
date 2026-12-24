import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { CashClosedNotice } from "@/components/cash-closed-notice";
import {
  DataTable,
  EmptyState,
  KpiCard,
  PageHeader,
  Pager,
  PageSkeleton,
  QueryError,
  Td,
  Th,
  toggleSort,
  type SortState,
} from "@/components/shared";
import { SearchField, Toolbar } from "@/components/toolbar";
import { useDebounced } from "@/hooks/use-debounced";
import { pageTitle, RETURN_KIND_LABELS } from "@/lib/constants";
import { formatBRL, formatDateTime, formatQty } from "@/lib/format";
import { cashRefundPart, returnAmount } from "@/lib/return-value";
import { mensagemDeErro } from "@/lib/run-action";
import { createReturnFn, getSaleFn, listReturnsFn, listSalesFn } from "@/lib/server/commerce";
import { num } from "@/lib/utils";

export const Route = createFileRoute("/app/devolucoes")({
  head: () => ({ meta: [{ title: pageTitle("Devoluções") }] }),
  component: DevolucoesPage,
});

type Line = {
  saleItemId: number;
  variantId: number;
  description: string;
  remaining: number;
  /** Quanto o cliente pagou pelo item inteiro, ja com o desconto do fechamento. */
  net: number;
  soldQty: number;
  returnedAmount: number;
  qty: number;
};

type Gaveta = NonNullable<Awaited<ReturnType<typeof getSaleFn>>["cashRefund"]> & {
  storeId: number;
  storeName: string;
};

function DevolucoesPage() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [saleNumber, setSaleNumber] = useState("");
  const [reason, setReason] = useState("");
  // Mesmo padrão de Clientes/Fornecedores/Produtos/Vendas/Estoque: erro
  // inline no lugar de toast pra um campo vazio.
  const [reasonError, setReasonError] = useState<string | null>(null);
  function validateReason(value: string) {
    const ok = value.trim().length > 0;
    setReasonError(ok ? null : "Campo obrigatório.");
    return ok;
  }
  const [kind, setKind] = useState<"parcial" | "total" | "troca">("parcial");
  const [saleId, setSaleId] = useState<number | null>(null);
  const [saleLabel, setSaleLabel] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  /** O que esta venda tira da gaveta se for devolvida; `null` = nada. */
  const [gaveta, setGaveta] = useState<Gaveta | null>(null);
  /**
   * A trava que existia era `disabled={!saleId}` -- impedia confirmar sem
   * venda escolhida, mas nao o duplo clique. Uma devolucao repetida devolve
   * a peca ao estoque duas vezes E devolve o dinheiro duas vezes.
   */
  const [confirmando, setConfirmando] = useState(false);
  const [listQ, setListQ] = useState("");
  const [listPage, setListPage] = useState(0);
  const LIST_PAGE_SIZE = 100;
  const listTermo = useDebounced(listQ.trim(), 250);
  const [sort, setSort] = useState<SortState<"date" | "sale" | "kind" | "total">>({
    key: "date",
    dir: "desc",
  });
  function onSort(key: typeof sort.key) {
    setSort((s) => toggleSort(s, key));
    setListPage(0);
  }
  const list = useQuery({
    queryKey: ["returns", listTermo, listPage, sort],
    queryFn: () =>
      listReturnsFn({
        data: {
          q: listTermo || undefined,
          sort: sort.key,
          dir: sort.dir,
          limit: LIST_PAGE_SIZE,
          offset: listPage * LIST_PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
  });
  const returnItems = list.data?.items ?? [];
  const returnsTotal = list.data?.total ?? 0;
  const kpis = list.data?.kpis;
  const returnsPaginaVazia =
    !list.isPlaceholderData && list.data != null && returnItems.length === 0 && listPage > 0;
  useEffect(() => {
    if (returnsPaginaVazia) setListPage(0);
  }, [returnsPaginaVazia]);
  const recent = useQuery({
    queryKey: ["sales", "returns-pick"],
    queryFn: () => listSalesFn({ data: { status: "finalizada", limit: 8 } }),
    enabled: open,
  });

  // Fechar por fora, no Esc ou depois de confirmar: a próxima devolução começa do zero.
  // Antes, a venda, o tipo e o motivo da anterior reapareciam.
  function limpar() {
    setSaleId(null);
    setSaleLabel("");
    setSaleNumber("");
    setLines([]);
    setGaveta(null);
    setKind("parcial");
    setReason("");
    setReasonError(null);
  }

  async function loadSaleById(id: number, label?: string) {
    const det = await getSaleFn({ data: { id } });
    const next = (det.items as Record<string, unknown>[])
      .map((i) => {
        const remaining = num(i.remaining_qty ?? i.quantity);
        return {
          saleItemId: num(i.id),
          variantId: num(i.variant_id),
          description: String(i.description ?? ""),
          remaining,
          net: num(i.net_total),
          soldQty: num(i.quantity),
          returnedAmount: num(i.returned_amount),
          qty: remaining,
        };
      })
      .filter((l) => l.remaining > 0);
    if (!next.length) throw new Error("Nada restante para devolver nesta venda.");
    const sale = det.sale as { number?: number; store_id: number; store_name: string };
    setSaleId(id);
    setSaleLabel(label ?? `nº ${String(sale.number ?? id)}`);
    setLines(next);
    setGaveta(
      det.cashRefund
        ? { ...det.cashRefund, storeId: num(sale.store_id), storeName: String(sale.store_name) }
        : null,
    );
  }

  async function loadSale() {
    if (!saleNumber.trim()) return toast.error("Informe o número da venda.");
    try {
      // `listSalesFn` com `q` tambem busca por NOME DE CLIENTE (o mesmo
      // campo serve a tela de Vendas). Um numero digitado que nao bate com
      // venda nenhuma podia coincidir com o nome de algum cliente, e o
      // `?? sales[0]` que existia aqui pegava esse resultado por engano --
      // devolucao processada contra a venda ERRADA, silenciosamente. So
      // aceita match exato no numero; sem isso, e erro, nao chute.
      const { items: sales } = await listSalesFn({ data: { q: saleNumber.trim(), limit: 50 } });
      const match = sales.find(
        (s) => String((s as { number?: number }).number) === saleNumber.trim(),
      );
      if (!match) throw new Error("Venda não encontrada com esse número.");
      const s = match as { id: number; number: number; customer_name?: string };
      await loadSaleById(num(s.id), `nº ${s.number} · ${s.customer_name ?? "Consumidor"}`);
    } catch (e) {
      toast.error(mensagemDeErro(e));
    }
  }

  // Mesma conta do servidor (createReturnFn): a tela nao pode prometer um valor e gravar outro.
  const refund = lines.reduce(
    (a, l) =>
      a +
      returnAmount({
        net: l.net,
        soldQty: l.soldQty,
        returnedQty: l.soldQty - l.remaining,
        returnedAmount: l.returnedAmount,
        quantity: l.qty,
      }),
    0,
  );
  const emDinheiro = gaveta
    ? cashRefundPart({
        total: refund,
        openReceivable: gaveta.openReceivable,
        cashInSale: gaveta.inSale,
      })
    : 0;
  const caixaFechado = gaveta != null && !gaveta.registerOpen && emDinheiro > 0.009;

  if (list.isPending) return <PageSkeleton />;
  if (list.error) return <QueryError error={list.error} fallback="Erro ao carregar devoluções." />;

  return (
    <div>
      <PageHeader
        title="Devoluções e trocas"
        description="Parcial ou total, com estoque, título e caixa atualizados."
        actions={<Button onClick={() => setOpen(true)}>Nova devolução</Button>}
      />
      {kpis ? (
        <div className="mb-5 kpi-grid">
          <KpiCard label="Devoluções" value={String(kpis.returnCount)} />
          <KpiCard label="Valor devolvido" value={formatBRL(kpis.refundValue)} tone="warning" />
          <KpiCard label="Devolução total" value={String(kpis.fullCount)} />
          <KpiCard label="Parcial" value={String(kpis.partialCount)} />
          <KpiCard label="Troca" value={String(kpis.exchangeCount)} />
        </div>
      ) : null}
      <Toolbar>
        <SearchField
          label="Buscar devolução por número da venda ou motivo"
          placeholder="Nº da venda ou motivo"
          value={listQ}
          onChange={(v) => {
            setListQ(v);
            setListPage(0);
          }}
        />
      </Toolbar>
      {!returnItems.length ? (
        <EmptyState
          icon={listTermo ? undefined : RotateCcw}
          title={
            listTermo
              ? `Nenhuma devolução encontrada para “${listTermo}”`
              : "Nenhuma devolução registrada"
          }
          description={listTermo ? undefined : "As devoluções do PDV e das vendas aparecem aqui."}
        />
      ) : (
        <div
          className={list.isPlaceholderData ? "opacity-60 transition-opacity" : undefined}
          aria-busy={list.isPlaceholderData}
        >
          <DataTable
            headers={
              <tr>
                <Th sortKey="date" sort={sort} onSort={onSort}>
                  Data
                </Th>
                <Th sortKey="sale" sort={sort} onSort={onSort}>
                  Venda
                </Th>
                <Th sortKey="kind" sort={sort} onSort={onSort}>
                  Tipo
                </Th>
                <Th className="col-num" sortKey="total" sort={sort} onSort={onSort}>
                  Valor
                </Th>
                <Th>Motivo</Th>
              </tr>
            }
          >
            {(returnItems as Record<string, unknown>[]).map((r) => (
              <tr key={String(r.id)} className="border-b border-border last:border-0">
                <Td>{formatDateTime(String(r.created_at))}</Td>
                <Td>nº {String(r.sale_number)}</Td>
                <Td>
                  <Badge>{RETURN_KIND_LABELS[String(r.kind)] ?? String(r.kind)}</Badge>
                </Td>
                <Td className="tabular col-num">{formatBRL(num(r.total))}</Td>
                <Td>{String(r.reason)}</Td>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
      <Pager
        page={listPage}
        pageSize={LIST_PAGE_SIZE}
        shown={returnItems.length}
        total={returnsTotal}
        onPage={setListPage}
      />
      <Dialog
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) limpar();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Devolver venda</DialogTitle>
          </DialogHeader>
          <Field label="Número da venda">
            <div className="flex gap-2">
              <Input
                id="sale-number"
                value={saleNumber}
                onChange={(e) => setSaleNumber(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void loadSale();
                }}
              />
              <Button type="button" variant="outline" onClick={() => void loadSale()}>
                Buscar
              </Button>
            </div>
          </Field>
          {saleLabel ? <p className="mt-2 text-sm text-muted-foreground">{saleLabel}</p> : null}
          {!saleId && (recent.data?.items ?? []).length ? (
            <div className="mt-block max-h-40 space-y-1 overflow-y-auto text-sm">
              <p className="text-xs text-muted-foreground">Ou escolha uma venda recente</p>
              {(recent.data!.items as Record<string, unknown>[]).map((s) => (
                <button
                  key={String(s.id)}
                  type="button"
                  className="flex w-full justify-between rounded-md px-2 py-1.5 text-left hover:bg-muted"
                  onClick={() =>
                    void loadSaleById(
                      num(s.id),
                      `nº ${String(s.number)} · ${String(s.customer_name ?? "Consumidor")}`,
                    ).catch((e) => toast.error(mensagemDeErro(e)))
                  }
                >
                  <span>
                    nº {String(s.number)} · {String(s.customer_name ?? "Consumidor")}
                  </span>
                  <span className="tabular text-muted-foreground">{formatBRL(num(s.total))}</span>
                </button>
              ))}
            </div>
          ) : null}
          {lines.length ? (
            <div className="mt-block space-y-2">
              {lines.map((l) => (
                <div key={l.saleItemId} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{l.description}</span>
                  <span className="text-xs text-muted-foreground">
                    até {formatQty(l.remaining)}
                  </span>
                  <Input
                    className="h-8 w-20"
                    type="number"
                    min={0}
                    max={l.remaining}
                    step="1"
                    value={l.qty}
                    onChange={(e) => {
                      const qty = Math.min(l.remaining, Math.max(0, Number(e.target.value)));
                      setLines((prev) =>
                        prev.map((x) => (x.saleItemId === l.saleItemId ? { ...x, qty } : x)),
                      );
                    }}
                  />
                </div>
              ))}
              <p className="text-sm font-medium tabular">Estorno {formatBRL(refund)}</p>
            </div>
          ) : null}
          {gaveta && caixaFechado ? (
            <CashClosedNotice
              className="mt-block"
              acao="Esta devolução"
              amount={emDinheiro}
              storeId={gaveta.storeId}
              storeName={gaveta.storeName}
            />
          ) : (
            <>
              <Field label="Tipo" className="mt-block">
                <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                  <option value="parcial">Devolução parcial</option>
                  <option value="total">Devolução total</option>
                  <option value="troca">Troca</option>
                </Select>
              </Field>
              <Field label="Motivo" className="mt-block" error={reasonError ?? undefined}>
                <Textarea
                  value={reason}
                  aria-invalid={reasonError != null}
                  onChange={(e) => {
                    setReason(e.target.value);
                    if (reasonError && e.target.value.trim()) setReasonError(null);
                  }}
                  onBlur={(e) => validateReason(e.target.value)}
                />
              </Field>
            </>
          )}
          <DialogFooter>
          <Button
            disabled={!saleId || confirmando || caixaFechado}
            onClick={async () => {
              if (!validateReason(reason)) return;
              if (!saleId || confirmando) return;
              const items = lines
                .filter((l) => l.qty > 0)
                .map((l) => ({
                  saleItemId: l.saleItemId,
                  quantity: l.qty,
                }));
              if (!items.length) return toast.error("Informe a quantidade a devolver.");
              setConfirmando(true);
              try {
                await createReturnFn({ data: { saleId, kind, reason, items } });
                toast.success("Devolução registrada. Estoque e financeiro atualizados.");
                setOpen(false);
                limpar();
                void qc.invalidateQueries({ queryKey: ["returns"] });
                void qc.invalidateQueries({ queryKey: ["sales"] });
                void qc.invalidateQueries({ queryKey: ["register"] });
              } catch (e) {
                toast.error(mensagemDeErro(e));
              } finally {
                setConfirmando(false);
              }
            }}
          >
            {confirmando ? "Confirmando…" : "Confirmar"}
          </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
