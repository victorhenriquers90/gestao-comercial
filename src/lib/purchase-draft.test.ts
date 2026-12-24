import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addToDraft, draftProblem, draftTotals, type DraftItem } from "./purchase-draft.ts";

const calca = { variantId: 7, productId: 2, description: "Calça · Azul · 38", cost: 62 };
const bolsa = { variantId: 9, productId: 3, description: "Bolsa", cost: 78.5 };
const semExtras = { freight: "", discount: "", tax: 0 };

describe("addToDraft", () => {
  it("peca nova entra no fim, com quantidade 1 e o custo do cadastro", () => {
    const itens = addToDraft(addToDraft([], calca), bolsa);
    assert.deepEqual(
      itens.map((i) => [i.variantId, i.quantity, i.unitCost]),
      [
        [7, "1", "62"],
        [9, "1", "78.5"],
      ],
    );
  });

  it("peca repetida soma na mesma linha e mantem o custo ja editado", () => {
    const antes: DraftItem[] = [{ ...addToDraft([], calca)[0]!, quantity: "10", unitCost: "55" }];
    const [linha, ...resto] = addToDraft(antes, calca);
    assert.equal(resto.length, 0);
    assert.equal(linha!.quantity, "11");
    assert.equal(linha!.unitCost, "55");
  });

  it("cor ou tamanho diferente do mesmo produto e outra linha", () => {
    assert.equal(addToDraft(addToDraft([], calca), { ...calca, variantId: 8 }).length, 2);
  });
});

describe("draftTotals", () => {
  it("fecha com a conta do servidor: subtotal - desconto + frete + imposto", () => {
    const itens = [{ ...addToDraft([], calca)[0]!, quantity: "10" }, addToDraft([], bolsa)[0]!];
    assert.deepEqual(draftTotals(itens, { freight: "30", discount: "8.5", tax: 5 }), {
      pieces: 11,
      subtotal: 698.5,
      total: 725,
    });
  });

  it("campo apagado conta zero, sem virar NaN", () => {
    assert.equal(draftTotals([{ ...addToDraft([], calca)[0]!, quantity: "" }], semExtras).total, 0);
  });
});

describe("draftProblem", () => {
  const ok = addToDraft([], calca);
  it("pedido completo passa, inclusive com custo zero (bonificacao)", () => {
    assert.equal(draftProblem(ok, semExtras), null);
    assert.equal(draftProblem([{ ...ok[0]!, unitCost: "0" }], semExtras), null);
  });

  it("aponta o item sem quantidade ou sem custo", () => {
    assert.equal(draftProblem([], semExtras)?.message, "Inclua pelo menos um produto.");
    assert.deepEqual(draftProblem([{ ...ok[0]!, quantity: "" }], semExtras), {
      message: "Informe a quantidade de Calça · Azul · 38.",
      variantId: 7,
    });
    assert.equal(draftProblem([{ ...ok[0]!, unitCost: "" }], semExtras)?.variantId, 7);
  });

  it("desconto maior que o pedido nao sai da tela", () => {
    assert.match(draftProblem(ok, { ...semExtras, discount: "100" })!.message, /desconto/);
    assert.match(draftProblem(ok, { ...semExtras, freight: "-1" })!.message, /negativos/);
  });
});
