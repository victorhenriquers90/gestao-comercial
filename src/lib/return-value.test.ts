import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { netItemTotals, returnAmount } from "./return-value.ts";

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
