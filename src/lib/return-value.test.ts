import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cashRefundPart, netItemTotals, returnAmount } from "./return-value.ts";

describe("valor da devolucao", () => {
  it("reparte o desconto do cabecalho: 2x50 vendidos por 80 devolvem 40 cada", () => {
    const net = netItemTotals(
      [
        { id: 1, total: 50 },
        { id: 2, total: 50 },
      ],
      20,
    );
    assert.deepEqual([...net], [
      [1, 40],
      [2, 40],
    ]);
  });

  it("sem desconto no cabecalho, o liquido e o total da linha", () => {
    assert.equal(netItemTotals([{ id: 7, total: 33.33 }], 0).get(7), 33.33);
  });

  it("devolver tudo soma exatamente o que o cliente pagou, em qualquer rateio", () => {
    const itens = [
      { id: 1, total: 19.9 },
      { id: 2, total: 7.77 },
      { id: 3, total: 100.01 },
    ];
    const net = netItemTotals(itens, 13.33);
    const soma = [...net.values()].reduce((a, v) => a + Math.round(v * 100), 0);
    assert.equal(soma, 12768 - 1333);
  });

  it("uma unidade por vez fecha no centavo (3 por R$ 10,00)", () => {
    let qtd = 0;
    let valor = 0;
    const partes: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const v = returnAmount({
        net: 10,
        soldQty: 3,
        returnedQty: qtd,
        returnedAmount: valor,
        quantity: 1,
      });
      partes.push(v);
      qtd += 1;
      valor = Math.round((valor + v) * 100) / 100;
    }
    assert.equal(valor, 10);
    assert.deepEqual(partes, [3.33, 3.34, 3.33]);
  });

  it("devolucao antiga creditada a mais nao vira valor negativo", () => {
    assert.equal(
      returnAmount({ net: 80, soldQty: 2, returnedQty: 1, returnedAmount: 50, quantity: 1 }),
      30,
    );
    assert.equal(
      returnAmount({ net: 40, soldQty: 2, returnedQty: 1, returnedAmount: 50, quantity: 1 }),
      0,
    );
  });
});

describe("parte da devolucao que sai em dinheiro", () => {
  const casos: [string, Parameters<typeof cashRefundPart>[0], number][] = [
    ["venda toda em dinheiro", { total: 40, openReceivable: 0, cashInSale: 100 }, 40],
    ["PIX ou cartao: nada sai da gaveta", { total: 40, openReceivable: 0, cashInSale: 0 }, 0],
    ["a divida cobre tudo", { total: 50, openReceivable: 50, cashInSale: 100 }, 0],
    ["a divida cobre uma parte", { total: 70, openReceivable: 50, cashInSale: 100 }, 20],
    ["nunca mais do que a venda recebeu", { total: 90, openReceivable: 0, cashInSale: 30 }, 30],
    ["fecha no centavo", { total: 0.3, openReceivable: 0.1, cashInSale: 5 }, 0.2],
  ];
  for (const [nome, entrada, esperado] of casos) {
    it(nome, () => assert.equal(cashRefundPart(entrada), esperado));
  }
});
