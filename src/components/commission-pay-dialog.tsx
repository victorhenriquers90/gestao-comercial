import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Banknote, QrCode, type LucideIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { CashClosedNotice } from "@/components/cash-closed-notice";
import type { CommissionSlipData } from "@/components/commission-slip";
import { MoneyText, PanelSkeleton, QueryError } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSelection } from "@/hooks/use-selection";
import {
  COMMISSION_PAY_METHODS,
  RECEIPT_METHOD_LABELS,
  type CommissionPayMethod,
} from "@/lib/constants";
import { formatBRL } from "@/lib/format";
import { mensagemDeErro } from "@/lib/run-action";
import {
  payCommissionFn,
  payPendingCommissionsFn,
  previewCommissionPaymentFn,
} from "@/lib/server/finance";
import { cn } from "@/lib/utils";

const ICONE: Record<CommissionPayMethod, LucideIcon> = {
  dinheiro: Banknote,
  pix: QrCode,
  transferencia: ArrowLeftRight,
};

/** Uma comissao, as pendentes de um vendedor, ou todas (`sellerId` vazio). */
export type CommissionPayTarget = { id: number } | { sellerId?: number };

/**
 * Pagamento de comissao. A forma nao vem marcada: so o dinheiro sai da gaveta,
 * e um padrao errado aparece como falta ou sobra no fechamento.
 *
 * Monte so enquanto houver o que pagar: a escolha e o valor nao sobrevivem de
 * um pagamento para o outro.
 */
export function CommissionPayDialog({
  target,
  onClose,
  onPaid,
}: {
  target: CommissionPayTarget;
  onClose: () => void;
  onPaid: (slips: CommissionSlipData[]) => void;
}) {
  const qc = useQueryClient();
  const storeId = useSelection((s) => s.storeId);
  const [method, setMethod] = useState<CommissionPayMethod | null>(null);
  const [semForma, setSemForma] = useState(false);
  const [busy, setBusy] = useState(false);
  const preview = useQuery({
    queryKey: ["commission-payment", target, storeId],
    queryFn: () => previewCommissionPaymentFn({ data: { ...target, storeId } }),
    gcTime: 0,
  });
  // Recalculo que falhou mantem o valor antigo em `data`: nao serve para pagar.
  const p = preview.isError ? undefined : preview.data;
  const varios = p != null && p.count > 1;
  const linhas = !p
    ? []
    : p.sellers.length > 1
      ? p.sellers.map((s) => [s.name, formatBRL(s.net)])
      : p.gross - p.net > 0.009
        ? [
            ["Bruto", formatBRL(p.gross)],
            ["Retenções", `−${formatBRL(p.gross - p.net)}`],
          ]
        : [];
  const caixaFechado = method === "dinheiro" && p != null && !p.registerOpen;

  async function pagar(e: FormEvent) {
    e.preventDefault();
    if (!p || busy || preview.isFetching || caixaFechado) return;
    if (!method) {
      setSemForma(true);
      return;
    }
    setBusy(true);
    try {
      const pagamento = { method, storeId, net: p.net };
      const res =
        "id" in target
          ? await payCommissionFn({ data: { id: target.id, ...pagamento } })
          : await payPendingCommissionsFn({ data: { sellerId: target.sellerId, ...pagamento } });
      toast.success(
        `${res.count > 1 ? `${res.count} comissões pagas` : "Comissão paga"} · ${formatBRL(res.net)} · ${RECEIPT_METHOD_LABELS[method]}`,
      );
      onPaid(res.slips);
    } catch (err) {
      toast.error(mensagemDeErro(err));
      // O valor, o caixa ou a propria comissao pode ter mudado com a janela aberta.
      void preview.refetch();
      void qc.invalidateQueries({ queryKey: ["commissions"] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <form onSubmit={pagar}>
          <DialogHeader>
            <DialogTitle>{varios ? "Pagar comissões" : "Pagar comissão"}</DialogTitle>
            <DialogDescription>
              {p
                ? [
                    p.sellers.length > 1 ? `${p.sellers.length} vendedores` : p.sellers[0]!.name,
                    varios
                      ? `${p.count} lançamentos`
                      : p.saleNumber != null
                        ? `venda nº ${p.saleNumber}`
                        : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "O sistema registra o pagamento e emite o recibo."}
            </DialogDescription>
          </DialogHeader>

          {p ? (
            <Card className="p-4 text-sm">
              {linhas.length ? (
                <div className="mb-2 max-h-40 space-y-1.5 overflow-y-auto border-b border-border pb-2">
                  {linhas.map(([rotulo, valor], i) => (
                    <p key={i} className="flex justify-between gap-3">
                      <span className="min-w-0 truncate text-muted-foreground">{rotulo}</span>
                      <span className="shrink-0 tabular">{valor}</span>
                    </p>
                  ))}
                </div>
              ) : null}
              <p className="flex items-baseline justify-between gap-3">
                <span className="font-medium">Líquido a pagar</span>
                <span className="text-2xl font-semibold tabular">
                  <MoneyText value={formatBRL(p.net)} />
                </span>
              </p>
            </Card>
          ) : preview.isError ? (
            <QueryError error={preview.error} fallback="Erro ao calcular o valor a pagar." />
          ) : (
            <PanelSkeleton rows={2} />
          )}

          <fieldset className="mt-block">
            <legend className="mb-1.5 text-xs font-medium text-foreground">Como pagou?</legend>
            <div className="pdv-methods grid-cols-3">
              {COMMISSION_PAY_METHODS.map((m) => {
                const Icone = ICONE[m];
                return (
                  <label
                    key={m}
                    className={cn(
                      "pdv-method relative cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-ring",
                      method === m && "is-active",
                    )}
                  >
                    <input
                      type="radio"
                      name="forma"
                      className="sr-only"
                      checked={method === m}
                      onChange={() => {
                        setMethod(m);
                        setSemForma(false);
                      }}
                    />
                    <Icone className="size-4" aria-hidden />
                    {RECEIPT_METHOD_LABELS[m]}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="mt-3 text-sm" aria-live="polite">
            {semForma ? (
              <p className="text-destructive">Escolha como foi pago.</p>
            ) : caixaFechado && p.storeId != null ? (
              <CashClosedNotice
                acao={varios ? "Pagar estas comissões" : "Pagar esta comissão"}
                amount={p.net}
                storeId={p.storeId}
                storeName={p.storeName}
              />
            ) : method === "dinheiro" ? (
              p?.registerOpen ? (
                <p className="text-muted-foreground">
                  Sai do caixa aberto ({p.storeName}) e entra na conferência da gaveta.
                </p>
              ) : null
            ) : method ? (
              <p className="text-muted-foreground">
                O sistema não {method === "pix" ? "envia o PIX" : "faz a transferência"}, só
                registra. A gaveta não muda.
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <p className="w-full text-xs text-muted-foreground">Não dá para desfazer pela tela.</p>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Voltar
            </Button>
            <Button type="submit" disabled={!p || busy || preview.isFetching || caixaFechado}>
              {busy ? "Registrando…" : "Confirmar pagamento"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
