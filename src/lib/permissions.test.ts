import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertCan, can, SEM_PERMISSAO, type Perm, type Role } from "./permissions.ts";

/**
 * O papel "pdv" existe para o terminal de caixa e nada mais: a regra do
 * produto e que ele nao enxerga venda, produto, compra ou fornecedor "nem no
 * menu nem no servidor". Esconder a tela nao basta -- foi por ai que a busca
 * global (Ctrl+K) vazou as quatro secoes para esse papel, por ser a unica
 * leitura sem checagem de permissao. Estes testes fixam a fronteira, para a
 * proxima leitura nova nao reabrir o mesmo buraco.
 */
describe("papel pdv", () => {
  const negadas: Perm[] = [
    "products.read",
    "suppliers.read",
    "sales.read",
    "purchases.read",
    "dashboard.read",
    "finance.read",
    "reports.read",
  ];

  for (const perm of negadas) {
    it(`nao concede ${perm}`, () => {
      assert.equal(can("pdv", perm), false);
    });
  }

  const concedidas: Perm[] = ["pdv.sell", "customers.read", "cash.read", "cash.write"];

  for (const perm of concedidas) {
    it(`concede ${perm}`, () => {
      assert.equal(can("pdv", perm), true);
    });
  }
});

/**
 * A tela do PDV (/app/pdv e /app/pdv-tablet) barra quem nao tem pdv.sell, e a
 * busca do PDV reconhece o erro do servidor comparando com SEM_PERMISSAO --
 * por isso a mensagem e a regra ficam fixas aqui.
 */
describe("acesso a tela do PDV", () => {
  it("estoque e financeiro nao vendem; os demais papeis sim", () => {
    const papeis: Role[] = ["admin", "gerente", "vendedor", "caixa", "pdv", "estoque", "financeiro"];
    const vendem = papeis.filter((r) => can(r, "pdv.sell"));
    assert.deepEqual(vendem, ["admin", "gerente", "vendedor", "caixa", "pdv"]);
  });

  it("assertCan recusa com a mensagem que a busca do PDV reconhece", () => {
    assert.throws(() => assertCan("financeiro", "pdv.sell"), { message: SEM_PERMISSAO });
    assert.doesNotThrow(() => assertCan("caixa", "pdv.sell"));
  });
});

describe("fronteira de leitura por papel", () => {
  it("so admin e gerente leem o financeiro", () => {
    const papeis: Role[] = ["admin", "gerente", "vendedor", "caixa", "pdv", "estoque", "financeiro"];
    const comAcesso = papeis.filter((r) => can(r, "finance.read"));
    assert.deepEqual(comAcesso.sort(), ["admin", "financeiro", "gerente"]);
  });

  /**
   * O caixa ve o painel so do proprio turno. dashboardFn (loja inteira) exige
   * dashboard.store, entao se o caixa ganhasse essa permissao ele voltaria a
   * enxergar faturamento e ranking da loja toda -- este teste avisa.
   */
  it("caixa le o painel mas so do proprio turno", () => {
    assert.equal(can("caixa", "dashboard.read"), true);
    assert.equal(can("caixa", "dashboard.store"), false);
    assert.equal(can("pdv", "dashboard.store"), false);
  });

  it("dashboard.store anda junto com dashboard.read nos demais papeis", () => {
    const papeis: Role[] = ["admin", "gerente", "vendedor", "caixa", "pdv", "estoque", "financeiro"];
    for (const papel of papeis) {
      if (can(papel, "dashboard.store")) assert.equal(can(papel, "dashboard.read"), true, papel);
    }
    const loja = papeis.filter((r) => can(r, "dashboard.store"));
    assert.deepEqual(loja, ["admin", "gerente", "vendedor", "estoque", "financeiro"]);
  });

  /**
   * Mesma ideia do dashboard: o caixa le vendas, mas so as proprias. listSalesFn,
   * getSaleFn, a busca global e o painel do cliente filtram por sales.user_id
   * quando o papel NAO tem sales.store -- dar essa permissao ao caixa reabre a
   * loja inteira para ele.
   */
  it("caixa le vendas mas so as proprias", () => {
    assert.equal(can("caixa", "sales.read"), true);
    assert.equal(can("caixa", "sales.store"), false);
    assert.equal(can("pdv", "sales.store"), false);
  });

  it("sales.store anda junto com sales.read nos demais papeis", () => {
    const papeis: Role[] = ["admin", "gerente", "vendedor", "caixa", "pdv", "estoque", "financeiro"];
    for (const papel of papeis) {
      if (can(papel, "sales.store")) assert.equal(can(papel, "sales.read"), true, papel);
    }
    const loja = papeis.filter((r) => can(r, "sales.store"));
    assert.deepEqual(loja, ["admin", "gerente", "vendedor", "financeiro"]);
  });

  /**
   * Custo e margem so vao pra quem tem purchases.read: listProductsFn,
   * getProductFn, searchPosFn e a contagem de inventario usam ela como
   * porteira. Vendedor e caixa leem produto (products.read) para vender, mas
   * nao podem ver quanto a loja pagou -- se ganharem purchases.read, o custo
   * volta a sair na busca do PDV.
   */
  it("vendedor e caixa leem produto mas nao o custo", () => {
    for (const papel of ["vendedor", "caixa"] as Role[]) {
      assert.equal(can(papel, "products.read"), true, papel);
      assert.equal(can(papel, "purchases.read"), false, papel);
    }
    const papeis: Role[] = ["admin", "gerente", "vendedor", "caixa", "pdv", "estoque", "financeiro"];
    const comCusto = papeis.filter((r) => can(r, "purchases.read"));
    assert.deepEqual(comCusto, ["admin", "gerente", "estoque"]);
  });

  /**
   * listStockFn e a contagem de inventario devolvem custo e valor de estoque
   * sem filtro proprio: a porteira deles e stock.read. Por isso quem le
   * estoque precisa ter purchases.read -- dar stock.read a um papel sem ela
   * (o caixa, por exemplo) abre o custo por esse caminho.
   */
  it("stock.read anda junto com purchases.read", () => {
    const papeis: Role[] = ["admin", "gerente", "vendedor", "caixa", "pdv", "estoque", "financeiro"];
    for (const papel of papeis) {
      if (can(papel, "stock.read")) assert.equal(can(papel, "purchases.read"), true, papel);
    }
  });

  /**
   * listCustomersFn corta total comprado, ultima compra e saldo em aberto (KPIs,
   * coluna, ordenacao e o filtro "com debito") de quem nao tem sales.store: o
   * caixa e o pdv veem o cadastro pra vender, nao quem deve nem quanto. Se um
   * dos dois ganhar sales.store, os numeros da loja inteira voltam pra eles.
   */
  it("caixa e pdv leem clientes mas nao os numeros da loja", () => {
    for (const papel of ["caixa", "pdv"] as Role[]) {
      assert.equal(can(papel, "customers.read"), true, papel);
      assert.equal(can(papel, "sales.store"), false, papel);
    }
  });

  it("vendedor nao mexe em produto", () => {
    assert.equal(can("vendedor", "products.write"), false);
  });

  /**
   * users.read foi separada de users.write justamente para o gerente: ele
   * precisa enxergar o time que toca, mas nao promove ninguem. Se as duas
   * voltarem a andar juntas, a separacao perdeu o sentido e este teste avisa.
   */
  it("gerente ve a equipe mas nao a gerencia", () => {
    assert.equal(can("gerente", "users.read"), true);
    assert.equal(can("gerente", "users.write"), false);
  });

  it("quem gerencia tambem ve", () => {
    const papeis: Role[] = ["admin", "gerente", "vendedor", "caixa", "pdv", "estoque", "financeiro"];
    for (const papel of papeis) {
      if (can(papel, "users.write")) assert.equal(can(papel, "users.read"), true, papel);
    }
  });

  it("papeis de operacao nao veem a equipe", () => {
    for (const papel of ["vendedor", "caixa", "pdv", "estoque", "financeiro"] as Role[]) {
      assert.equal(can(papel, "users.read"), false, papel);
    }
  });
});
