import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type PickedSupplier, SupplierPicker } from "@/components/supplier-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { VariantPicker } from "@/components/variant-picker";
import { PURCHASE_STATUS, PURCHASE_STATUS_LABELS } from "@/lib/constants";
import { formatBRL, plural, splitItemName } from "@/lib/format";
import { addToDraft, draftNumber, draftProblem, draftTotals, type DraftItem } from "@/lib/purchase-draft";
import { mensagemDeErro } from "@/lib/run-action";
import { type getPurchaseFn, savePurchaseFn } from "@/lib/server/catalog";
import { getTenantFn } from "@/lib/server/session";

export type PurchaseDetail = Awaited<ReturnType<typeof getPurchaseFn>>;

type Draft = {
  storeId: number | null;
  supplier: PickedSupplier | null;
  status: string;
  expectedAt: string;
  freight: string;
  discount: string;
  items: DraftItem[];
};

/** Zero vira campo vazio: o "0" ficava na frente do que se digitava. */
const valorNoCampo = (n: number) => (n ? String(n) : "");

function rascunho(storeId: number | null, edit?: PurchaseDetail): Draft {
  if (!edit) {
    return { storeId, supplier: null, status: "pedido", expectedAt: "", freight: "", discount: "", items: [] };
  }
  const p = edit.purchase;
  return {
    storeId: p.storeId,
    supplier: p.supplierId == null ? null : { id: p.supplierId, name: p.supplierName ?? "Fornecedor" },
    status: p.status,
    expectedAt: p.expectedAt?.slice(0, 10) ?? "",
    freight: valorNoCampo(p.freight),
    discount: valorNoCampo(p.discount),
    items: edit.items.map((i) => ({
      variantId: i.variantId,
      productId: i.productId,
      description: i.description,
      quantity: String(i.quantity),
      unitCost: String(i.unitCost),
    })),
  };
}

const GRADE =
  "grid items-center gap-x-3 gap-y-2 grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)_2rem] @lg:grid-cols-[minmax(0,1fr)_5rem_7rem_6.5rem_2rem]";

/**
 * Pedido de compra, novo ou em edicao.
 *
 * Fica montado mesmo fechado de proposito: um Esc sem querer nao pode jogar
 * fora um pedido de vinte itens. So "Cancelar" e "Salvar" limpam o rascunho.
 */
export function PurchaseDialog({
  open,
  onOpenChange,
  storeId,
  edit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: number | null;
  edit?: PurchaseDetail;
}) {
  const qc = useQueryClient();
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  const lojas = tenant.data?.stores ?? [];
  const [d, setD] = useState(() => rascunho(storeId, edit));
  const [salvando, setSalvando] = useState(false);
  const linhas = useRef(new Map<number, HTMLInputElement>());
  const focar = useRef<number | null>(null);
  const buscaRef = useRef<HTMLDivElement>(null);

  // Loja do topo manda enquanto o pedido esta vazio; com itens, o estoque
  // mostrado na busca ja e o daquela loja.
  const loja = edit ? d.storeId : d.items.length ? d.storeId : (storeId ?? d.storeId);
  const extras = { freight: d.freight, discount: d.discount, tax: edit?.purchase.tax ?? 0 };
  const total = draftTotals(d.items, extras);
  const muda = (parte: Partial<Draft>) => setD((x) => ({ ...x, ...parte }));
  const mudaItem = (variantId: number, parte: Partial<DraftItem>) =>
    setD((x) => ({ ...x, items: x.items.map((i) => (i.variantId === variantId ? { ...i, ...parte } : i)) }));

  useEffect(() => {
    if (focar.current == null) return;
    const campo = linhas.current.get(focar.current);
    focar.current = null;
    campo?.focus();
    campo?.select();
  }, [d.items]);

  const voltaParaBusca = () => buscaRef.current?.querySelector("input")?.focus();

  function fechar() {
    onOpenChange(false);
    setD(rascunho(storeId, edit));
  }

  async function salvar() {
    if (salvando) return;
    if (loja == null) return toast.error("Escolha a loja que vai receber o pedido.");
    const falta = draftProblem(d.items, extras);
    if (falta) {
      if (falta.variantId != null) linhas.current.get(falta.variantId)?.focus();
      return toast.error(falta.message);
    }
    setSalvando(true);
    try {
      await savePurchaseFn({
        data: {
          id: edit?.purchase.id,
          storeId: loja,
          supplierId: d.supplier?.id ?? null,
          status: d.status,
          expectedAt: d.expectedAt || null,
          freight: draftNumber(d.freight),
          discount: draftNumber(d.discount),
          // Sem campo na tela: sem devolver o que ja estava gravado, editar o
          // pedido apagaria os dois.
          tax: edit?.purchase.tax,
          notes: edit?.purchase.notes ?? undefined,
          items: d.items.map((i) => ({
            variantId: i.variantId,
            productId: i.productId,
            description: i.description,
            quantity: draftNumber(i.quantity),
            unitCost: draftNumber(i.unitCost),
          })),
        },
      });
      toast.success(edit ? `Pedido nº ${edit.purchase.number} atualizado.` : "Pedido salvo.");
      fechar();
      void qc.invalidateQueries({ queryKey: ["purchases"] });
      void qc.invalidateQueries({ queryKey: ["purchase"] });
    } catch (e) {
      toast.error(mensagemDeErro(e, "Não foi possível salvar o pedido."));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex min-h-[min(36rem,calc(100dvh-2rem))] max-w-2xl flex-col"
        onInteractOutside={(e) => {
          if (d.items.length) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{edit ? `Editar pedido nº ${edit.purchase.number}` : "Novo pedido de compra"}</DialogTitle>
          <DialogDescription>
            {loja == null
              ? "Escolha a loja que vai receber."
              : `Para ${lojas.find((l) => l.id === loja)?.name ?? "a loja selecionada"}. O estoque só muda quando o pedido for recebido.`}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 flex-1 content-start gap-block pb-6">
          {!edit && storeId == null ? (
            <Field label="Loja">
              <Select
                value={loja == null ? "" : String(loja)}
                disabled={d.items.length > 0}
                onChange={(e) => muda({ storeId: Number(e.target.value) || null })}
              >
                <option value="">Escolha a loja</option>
                {lojas.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}

          <div className="grid grid-cols-2 gap-x-3 gap-y-block @lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <Field label="Fornecedor" className="col-span-2 @lg:col-span-1">
              <SupplierPicker
                placeholder="Sem fornecedor"
                value={d.supplier}
                onChange={(supplier) => muda({ supplier })}
              />
            </Field>
            <Field label="Status">
              <Select value={d.status} onChange={(e) => muda({ status: e.target.value })}>
                {PURCHASE_STATUS.filter((s) => s !== "recebido" && (edit || s !== "cancelado")).map((s) => (
                  <option key={s} value={s}>
                    {PURCHASE_STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Previsão de entrega">
              <Input type="date" value={d.expectedAt} onChange={(e) => muda({ expectedAt: e.target.value })} />
            </Field>
          </div>

          <div ref={buscaRef}>
            <Field label="Adicionar produto">
              <VariantPicker
                storeId={loja}
                onPick={(hit, scanned) => {
                  // Escolhido na lista: o proximo passo e a quantidade. Bipado:
                  // o foco fica na busca, esperando a proxima peca.
                  if (!scanned) focar.current = hit.variantId;
                  setD((x) => ({
                    ...x,
                    storeId: loja,
                    items: addToDraft(x.items, {
                      variantId: hit.variantId,
                      productId: hit.productId,
                      description: hit.label,
                      cost: hit.cost,
                    }),
                  }));
                }}
              />
            </Field>
          </div>

          {d.items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-7 text-center text-sm text-muted-foreground">
              Nenhum produto no pedido.
            </p>
          ) : (
            <div>
              <div
                aria-hidden
                className={`${GRADE} border-b border-border pb-2 text-xs font-medium text-muted-foreground`}
              >
                <span className="hidden @lg:block">Produto</span>
                <span className="text-right">Qtd.</span>
                <span className="text-right">Custo unit.</span>
                <span className="text-right">Total</span>
              </div>
              <ul className="divide-y divide-border">
                {d.items.map((i) => {
                  const { name, variant } = splitItemName(i.description);
                  return (
                    <li key={i.variantId} className={`${GRADE} py-2.5 text-sm`}>
                      <span className="col-span-3 min-w-0 @lg:col-span-1">
                        <span className="block truncate font-medium" title={i.description}>
                          {name}
                        </span>
                        {variant ? <span className="block truncate text-xs text-muted-foreground">{variant}</span> : null}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 justify-self-end @lg:order-last"
                        aria-label={`Tirar ${i.description} do pedido`}
                        title="Tirar do pedido"
                        onClick={() => {
                          setD((x) => ({ ...x, items: x.items.filter((y) => y.variantId !== i.variantId) }));
                          voltaParaBusca();
                        }}
                      >
                        <X className="size-4" />
                      </Button>
                      <Input
                        ref={(el) => {
                          if (el) linhas.current.set(i.variantId, el);
                          else linhas.current.delete(i.variantId);
                        }}
                        className="tabular h-9 px-2 text-right"
                        type="number"
                        min="0"
                        step="any"
                        aria-label={`Quantidade de ${i.description}`}
                        value={i.quantity}
                        onChange={(e) => mudaItem(i.variantId, { quantity: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter") return;
                          e.preventDefault();
                          voltaParaBusca();
                        }}
                      />
                      {/* type="number": em texto livre, "1.500" (mil e quinhentos)
                          virava 1.5 no Number() -- corrompia o total do pedido e o
                          custo do produto no recebimento, sem erro nenhum. */}
                      <Input
                        className="tabular h-9 px-2 text-right"
                        type="number"
                        min="0"
                        step="0.01"
                        aria-label={`Custo unitário de ${i.description}`}
                        value={i.unitCost}
                        onChange={(e) => mudaItem(i.variantId, { unitCost: e.target.value })}
                      />
                      <span className="tabular text-right font-medium whitespace-nowrap">
                        {formatBRL(draftNumber(i.quantity) * draftNumber(i.unitCost))}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="ml-auto grid w-full max-w-72 gap-2 border-t border-border pt-3 text-sm">
                <p className="flex justify-between">
                  <span className="text-muted-foreground">{plural(total.pieces, "peça", "peças")}</span>
                  <span className="tabular">{formatBRL(total.subtotal)}</span>
                </p>
                <label className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">Frete</span>
                  <Input
                    className="tabular h-9 w-32 px-2 text-right"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0,00"
                    value={d.freight}
                    onChange={(e) => muda({ freight: e.target.value })}
                  />
                </label>
                <label className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">Desconto</span>
                  <Input
                    className="tabular h-9 w-32 px-2 text-right"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0,00"
                    value={d.discount}
                    onChange={(e) => muda({ discount: e.target.value })}
                  />
                </label>
                {extras.tax ? (
                  <p className="flex justify-between">
                    <span className="text-muted-foreground">Imposto</span>
                    <span className="tabular">{formatBRL(extras.tax)}</span>
                  </p>
                ) : null}
                <p className="flex items-baseline justify-between border-t border-border pt-2 font-semibold">
                  <span>Total do pedido</span>
                  <span className="tabular text-lg">{formatBRL(total.total)}</span>
                </p>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="mt-0">
          <Button type="button" variant="outline" onClick={fechar}>
            Cancelar
          </Button>
          <Button disabled={salvando} onClick={() => void salvar()}>
            {salvando ? "Salvando…" : edit ? "Salvar alterações" : "Salvar pedido"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
