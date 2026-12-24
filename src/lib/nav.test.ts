import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { blockedNav, NAV_GROUPS, NAV_ITEMS, pdvExit, searchNav } from "./nav.ts";
import { can, type Role } from "./permissions.ts";
import { foldedMatch, foldText } from "./text.ts";

describe("menu", () => {
  it("toda tela do menu esta em exatamente um grupo", () => {
    const nosGrupos = NAV_GROUPS.flatMap((g) => g.hrefs);
    assert.deepEqual([...nosGrupos].sort(), NAV_ITEMS.map((i) => i.href).sort());
  });
});

describe("tela aberta pela URL sem permissao", () => {
  const barrada = (role: Role, path: string) => blockedNav(path, (p) => can(role, p))?.label ?? null;

  it("barra o que o menu do papel esconde", () => {
    assert.equal(barrada("caixa", "/app/relatorios"), "Relatórios");
    assert.equal(barrada("caixa", "/app/financeiro"), "Financeiro");
    assert.equal(barrada("vendedor", "/app/configuracoes"), "Configurações");
  });

  it("deixa passar o que o papel tem no menu", () => {
    for (const i of NAV_ITEMS) assert.equal(barrada("admin", i.href), null);
    assert.equal(barrada("caixa", "/app/clientes"), null);
  });

  it("nao mexe no inicio nem no PDV, que tem o proprio desvio", () => {
    assert.equal(barrada("pdv", "/app"), null);
    assert.equal(barrada("financeiro", "/app/pdv"), null);
    assert.equal(barrada("financeiro", "/app/pdv-tablet"), null);
  });
});

describe("saida do PDV", () => {
  const saida = (role: Role, ultima: string) => {
    const r = pdvExit(ultima, NAV_ITEMS.filter((i) => can(role, i.perm)));
    return r && [r.item.href, r.back];
  };

  it("volta para a ultima tela aberta", () => {
    assert.deepEqual(saida("admin", "/app/vendas"), ["/app/vendas", true]);
    assert.deepEqual(saida("caixa", "/app"), ["/app", true]);
  });

  it("aberto direto no PDV, vai ao inicio do papel", () => {
    assert.deepEqual(saida("admin", "/app/pdv"), ["/app", false]);
    assert.deepEqual(saida("vendedor", "/app/pdv-tablet"), ["/app", false]);
  });

  it("o operador sai para o Caixa, e nao para o inicio, que o devolveria ao PDV", () => {
    // O login dele passa por /app antes de cair no PDV.
    assert.deepEqual(saida("pdv", "/app"), ["/app/caixa", false]);
    assert.deepEqual(saida("pdv", "/app/clientes"), ["/app/clientes", true]);
  });

  it("nunca leva a uma tela que o papel nao abre, nem de volta ao PDV", () => {
    for (const role of ["admin", "gerente", "vendedor", "caixa", "pdv"] as const) {
      for (const { href } of NAV_ITEMS) {
        const [destino] = saida(role, href)!;
        assert.notEqual(destino, "/app/pdv");
        assert.ok(can(role, NAV_ITEMS.find((i) => i.href === destino)!.perm), `${role}: ${href} -> ${destino}`);
      }
    }
  });
});

describe("busca de telas (Ctrl K)", () => {
  const labels = (q: string) => searchNav(NAV_ITEMS, q).map((i) => i.label);

  it("ignora acento e caixa", () => {
    assert.deepEqual(labels("promocoes"), ["Promoções"]);
    assert.deepEqual(labels("CONFIG"), ["Configurações"]);
  });

  it("acha a tela pelo que se faz nela, nao so pelo nome", () => {
    assert.deepEqual(labels("sangria"), ["Caixa"]);
    assert.ok(labels("comissao").includes("Vendedores"));
    assert.deepEqual(labels("contas a pagar"), ["Financeiro"]);
  });

  it("assunto casa so no comeco da palavra", () => {
    // "indiCAdores" nao pode trazer o Dashboard para quem digita "ca".
    assert.ok(!labels("ca").includes("Dashboard"));
    assert.equal(labels("ca")[0], "Caixa");
  });

  it("poe primeiro a tela cujo nome casa", () => {
    assert.equal(labels("caixa")[0], "Caixa");
    assert.deepEqual(labels("vend").slice(0, 2), ["Vendas", "Vendedores"]);
  });

  it("sem termo devolve todas, na ordem do menu", () => {
    assert.deepEqual(searchNav(NAV_ITEMS, "  "), NAV_ITEMS);
  });
});

describe("foldedMatch", () => {
  it("devolve o trecho do texto original, com os acentos", () => {
    const t = "Devoluções";
    const m = foldedMatch(t, "coes");
    assert.ok(m);
    assert.equal(t.slice(...m), "ções");
    assert.equal(foldedMatch(t, "xyz"), null);
    assert.equal(foldedMatch(t, " "), null);
    assert.equal(foldText("Ação"), "acao");
  });
});
