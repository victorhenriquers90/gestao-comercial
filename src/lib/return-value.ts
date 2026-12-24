// Extensao explicita: o executor de testes do Node nao resolve sem ela.
import { allocateHeaderDiscount } from "./nfce.ts";

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Quanto cada item da venda custou DE FATO ao cliente, com o desconto do
 * cabecalho ja repartido.
 *
 * `sale_items.total` so desconta o desconto da LINHA; o do fechamento mora em
 * `sales.discount`. A devolucao usava o total da linha, entao duas pecas de
 * R$ 50 vendidas por R$ 80 devolviam R$ 50 por peca: a loja pagava R$ 100 por
 * uma venda de R$ 80, e o faturamento liquido descia R$ 20 a mais. Mesmo
 * rateio da NFC-e, pra nota, venda e devolucao falarem o mesmo numero.
 */
export function netItemTotals(
  items: { id: number; total: number }[],
  headerDiscount: number,
): Map<number, number> {
  const rateado = allocateHeaderDiscount(
    items.map((i) => ({ id: i.id, total: i.total, discount: 0 })),
    headerDiscount,
  );
  return new Map(rateado.map((i) => [i.id, i.total]));
}

/**
 * Valor a devolver por `quantity` unidades de um item.
 *
 * Pelo ACUMULADO, nao por unitario arredondado: tres unidades por R$ 10,00
 * devolvidas uma a uma davam 3 x R$ 3,33 = R$ 9,99, e o centavo sumia. Aqui a
 * ultima leva o que falta, e a soma das devolucoes fecha com o que foi pago.
 */
export function returnAmount(i: {
  /** Liquido do item inteiro (ver netItemTotals). */
  net: number;
  soldQty: number;
  returnedQty: number;
  returnedAmount: number;
  quantity: number;
}): number {
  if (i.soldQty <= 0) return 0;
  const ate = Math.min(1, (i.returnedQty + i.quantity) / i.soldQty);
  return Math.max(0, r2(r2(i.net * ate) - i.returnedAmount));
}

/**
 * Quanto de uma devolucao sai em ESPECIE da gaveta.
 *
 * O valor devolvido abate primeiro o que ainda falta receber da venda
 * (crediario, cartao); so o que sobra volta em dinheiro, e nunca mais do que a
 * venda ainda tem em dinheiro. Servidor e tela usam esta conta: e ela que
 * decide se a devolucao precisa do caixa aberto.
 */
export function cashRefundPart(i: {
  total: number;
  openReceivable: number;
  cashInSale: number;
}): number {
  return r2(Math.min(i.cashInSale, Math.max(0, i.total - i.openReceivable)));
}
