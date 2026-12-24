import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatDayMonth, formatMonth, formatPhone, formatRate, formatWeekday, plural, splitItemName } from "./format.ts";

describe("formatPhone", () => {
  it("celular com DDD", () => {
    assert.equal(formatPhone("11982223344"), "(11) 98222-3344");
  });

  it("fixo com DDD", () => {
    assert.equal(formatPhone("1130904000"), "(11) 3090-4000");
  });

  it("sem DDD", () => {
    assert.equal(formatPhone("982223344"), "98222-3344");
    assert.equal(formatPhone("30904000"), "3090-4000");
  });

  it("ignora o que ja vem formatado e reformata", () => {
    assert.equal(formatPhone("(11) 98222-3344"), "(11) 98222-3344");
    assert.equal(formatPhone("+55 11 98222-3344"), "+55 11 98222-3344");
  });

  it("formato desconhecido volta como veio, sem inventar separador", () => {
    assert.equal(formatPhone("123"), "123");
    assert.equal(formatPhone("ramal 42"), "ramal 42");
  });

  it("vazio e nulo nao quebram", () => {
    assert.equal(formatPhone(""), "");
    assert.equal(formatPhone(null), "");
    assert.equal(formatPhone(undefined), "");
  });
});

describe("textos de numero e data", () => {
  it("plural concorda com o numero", () => {
    assert.equal(plural(1, "venda", "vendas"), "1 venda");
    assert.equal(plural(0, "venda", "vendas"), "0 vendas");
    assert.equal(plural(1234, "venda", "vendas"), "1.234 vendas");
  });

  it("taxa cadastrada: virgula decimal e sem zero sobrando", () => {
    assert.equal(formatRate(5), "5%");
    assert.equal(formatRate(2.5), "2,5%");
    assert.equal(formatRate("8.50"), "8,5%");
    assert.equal(formatRate(null), "0%");
  });

  it("separa o produto da variacao", () => {
    assert.deepEqual(splitItemName("Camiseta · Preta · P"), { name: "Camiseta", variant: "Preta · P" });
    assert.deepEqual(splitItemName("Bolsa Couro Mini"), { name: "Bolsa Couro Mini", variant: "" });
  });

  it("datas de grafico em ordem brasileira, sem deslocar o dia", () => {
    assert.equal(formatDayMonth("2026-12-14"), "14/12");
    assert.equal(formatDayMonth("Classe A"), "Classe A");
    assert.equal(formatWeekday("2026-12-14"), "seg., 14/12/2026");
    assert.equal(formatMonth("2026-12"), "dez/26");
    assert.equal(formatMonth("2027-01"), "jan/27");
  });
});
