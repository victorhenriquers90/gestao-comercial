/**
 * Rascunho do pedido de compra: o que a tela edita antes de salvar.
 *
 * Quantidade e custo ficam como TEXTO do campo. Como numero, apagar para
 * redigitar virava 1 no meio do caminho, e "12" saia "112".
 */
export type DraftItem = {
  variantId: number;
  productId: number;
  description: string;
  quantity: string;
  unitCost: string;
};

export type DraftExtras = { freight: string; discount: string; tax: number };

/** Texto do campo em numero; vazio ou invalido conta zero no total da tela. */
export function draftNumber(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Inclui a peca; se ela ja esta no pedido (bipada de novo), soma um em vez de repetir a linha. */
export function addToDraft(
  items: DraftItem[],
  hit: { variantId: number; productId: number; description: string; cost: number },
): DraftItem[] {
  if (items.some((i) => i.variantId === hit.variantId)) {
    return items.map((i) =>
      i.variantId === hit.variantId ? { ...i, quantity: String(draftNumber(i.quantity) + 1) } : i,
    );
  }
  return [
    ...items,
    {
      variantId: hit.variantId,
      productId: hit.productId,
      description: hit.description,
      quantity: "1",
      unitCost: String(hit.cost),
    },
  ];
}

/** Mesma conta do servidor (savePurchaseFn): subtotal - desconto + frete + imposto. */
export function draftTotals(items: DraftItem[], extras: DraftExtras) {
  const pieces = items.reduce((a, i) => a + draftNumber(i.quantity), 0);
  const subtotal = items.reduce((a, i) => a + draftNumber(i.quantity) * draftNumber(i.unitCost), 0);
  return {
    pieces,
    subtotal,
    total: subtotal - draftNumber(extras.discount) + draftNumber(extras.freight) + extras.tax,
  };
}

/** O que falta para salvar, na ordem da tela; null quando esta pronto. */
export function draftProblem(items: DraftItem[], extras: DraftExtras): { message: string; variantId?: number } | null {
  if (!items.length) return { message: "Inclua pelo menos um produto." };
  for (const i of items) {
    if (!(draftNumber(i.quantity) > 0)) {
      return { message: `Informe a quantidade de ${i.description}.`, variantId: i.variantId };
    }
    if (i.unitCost.trim() === "" || draftNumber(i.unitCost) < 0) {
      return { message: `Informe o custo de ${i.description} (zero, se for bonificação).`, variantId: i.variantId };
    }
  }
  if (draftNumber(extras.freight) < 0 || draftNumber(extras.discount) < 0) {
    return { message: "Frete e desconto não podem ser negativos." };
  }
  if (draftTotals(items, extras).total < 0) return { message: "O desconto é maior que o valor do pedido." };
  return null;
}
