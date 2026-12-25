/**
 * Regressoes da revisao de 2026-12: cada teste roda o handler REAL contra as
 * migrations reais, com o papel do banco de producao (RLS vale) e sessao em
 * UTC. Ver testing/harness.ts.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { money } from "../tax.ts";
import { createHarness, type Harness, type ServerCall } from "./testing/harness.ts";

type Mod = Record<string, ServerCall>;
const num = (v: unknown) => Number(v);

describe("servidor contra o banco de verdade", () => {
  let h: Harness;
  let com: Mod;
  let fin: Mod;
  let ses: Mod;
  let ins: Mod;
  let rep: Mod;
  let C: number;
  let L1: number;
  let L2: number;
  let seller: number;
  let hoje: string;
  let sku = 0;

  async function produto(price = 50): Promise<number> {
    sku += 1;
    const [p] = await h.admin<{ id: number }>(
      "insert into products (company_id, name, price, cost) values ($1, $2, $3, 1) returning id",
      [C, `Produto ${sku}`, price],
    );
    const [v] = await h.admin<{ id: number }>(
      "insert into product_variants (company_id, product_id) values ($1, $2) returning id",
      [C, p!.id],
    );
    for (const loja of [L1, L2]) {
      await h.admin(
        "insert into inventories (company_id, store_id, variant_id, quantity) values ($1, $2, $3, 100)",
        [C, loja, v!.id],
      );
    }
    return v!.id;
  }

  type Venda = { loja?: number; pago: number; discount?: number; sellerId?: number; method?: string };
  async function vender(itens: { v: number; q?: number }[], o: Venda, user = "dono") {
    const sale = await com.checkoutFn!(user, {
      storeId: o.loja ?? L1,
      sellerId: o.sellerId,
      discount: o.discount,
      items: itens.map((i) => ({ variantId: i.v, quantity: i.q ?? 1, unitPrice: 50 })),
      payments: [{ method: o.method ?? "dinheiro", amount: o.pago }],
    });
    const linhas = await h.admin<{ id: number }>(
      "select id from sale_items where sale_id = $1 order by id",
      [sale.id],
    );
    return { id: num(sale.id), itens: linhas.map((l) => l.id) };
  }
  const devolver = (saleId: number, saleItemId: number, quantity = 1) =>
    com.createReturnFn!("dono", {
      saleId,
      kind: "parcial",
      reason: "teste",
      items: [{ saleItemId, quantity }],
    });
  /** Como a tela: ve o valor e confirma ESSE valor. */
  async function pagarComissao(
    alvo: { id?: number; sellerId?: number },
    method: string,
    { loja = L1 as number | null, user = "dono" } = {},
  ) {
    const alvoNaLoja = { ...alvo, storeId: loja };
    const { net } = await fin.previewCommissionPaymentFn!(user, alvoNaLoja);
    const pagar = alvo.id != null ? fin.payCommissionFn! : fin.payPendingCommissionsFn!;
    return pagar(user, { ...alvoNaLoja, method, net });
  }
  const gaveta = async (loja = L1) => {
    const r = await fin.revealExpectedCashFn!("dono", { storeId: loja });
    return num(r.summary.cash.expectedCash);
  };

  before(async () => {
    h = await createHarness();
    await h.addUser("dono", "Dona Teste");
    const ctx = await h.load("context");
    const { tenant } = await ctx.requireTenant!("dono");
    C = tenant.companyId;
    L1 = tenant.stores[0].id;
    [{ id: L2 }] = (await h.admin<{ id: number }>(
      "insert into stores (company_id, name, code) values ($1, 'Filial', 'LJ02') returning id",
      [C],
    )) as [{ id: number }];
    [{ id: seller }] = (await h.admin<{ id: number }>(
      "insert into sellers (company_id, name, commission_pct) values ($1, 'Vend', 10) returning id",
      [C],
    )) as [{ id: number }];
    [{ hoje }] = (await h.admin<{ hoje: string }>(
      "select (now() at time zone 'America/Sao_Paulo')::date::text as hoje",
    )) as [{ hoje: string }];
    [com, fin, ses, ins, rep] = [
      await h.load("commerce"),
      await h.load("finance"),
      await h.load("session"),
      await h.load("insight"),
      await h.load("reports"),
    ];
    await fin.openRegisterFn!("dono", { storeId: L1, amount: 0 });
    await fin.openRegisterFn!("dono", { storeId: L2, amount: 0 });
    await h.addMember(C, "ger1", "gerente", L1);
    await h.addMember(C, "gerTodas", "gerente", null);
    await h.addMember(C, "op", "pdv", L1);
  });
  after(() => h.close());

  it("a sessao traz as lojas mesmo com RLS, e o fuso e o de Brasilia", async () => {
    const t = await ses.getTenantFn!("gerTodas");
    assert.deepEqual(t.stores.map((s: { id: number }) => s.id).sort(), [L1, L2].sort());
    assert.equal(t.defaultStoreId, L1);
    const { requireTenant } = await h.load("context");
    const { sql } = await requireTenant!("dono");
    assert.equal((await sql.query("show timezone"))[0].TimeZone, "America/Sao_Paulo");
  });

  it("venda das 23h conta no dia dela", async () => {
    const s = await vender([{ v: await produto() }], { pago: 50, loja: L2 });
    await h.admin("update sales set sold_at = ($1 || ' 23:00:00-03')::timestamptz where id = $2", [
      hoje,
      s.id,
    ]);
    const { items } = await com.listSalesFn!("dono", { storeId: L2, from: hoje, to: hoje });
    assert.ok(items.some((i: { id: number }) => num(i.id) === s.id));
  });

  it("devolucao credita o que o cliente pagou, com o desconto do fechamento", async () => {
    const s = await vender([{ v: await produto() }, { v: await produto() }], {
      pago: 80,
      discount: 20,
    });
    const antes = await gaveta();
    const tela = await com.getSaleFn!("dono", { id: s.id });
    assert.deepEqual(tela.items.map((i: { net_total: number }) => i.net_total), [40, 40]);
    assert.equal((await devolver(s.id, s.itens[0]!)).total, 40);
    assert.equal(antes - (await gaveta()), 40);
    assert.equal((await devolver(s.id, s.itens[1]!)).total, 40);
    assert.equal(antes - (await gaveta()), 80);
  });

  it("relatorio por produto fecha com o faturamento, com desconto e devolucao", async () => {
    const s = await vender([{ v: await produto() }, { v: await produto() }], {
      pago: 80,
      discount: 20,
    });
    await devolver(s.id, s.itens[0]!);
    const pedido = { from: hoje, to: hoje, storeId: L1 };
    const porProduto = await rep.reportFn!("dono", { ...pedido, type: "produto" });
    const dre = await rep.reportFn!("dono", { ...pedido, type: "dre" });
    const soma = porProduto.rows.reduce((a: number, r: unknown[]) => a + num(r[2]), 0);
    const liquida = num(dre.rows.find((r: unknown[]) => r[0] === "Receita líquida")[1]);
    assert.ok(liquida > 0);
    assert.ok(Math.abs(soma - liquida) < 0.01, `produto ${soma} x DRE ${liquida}`);
  });

  it("segunda devolucao parcial nao reduz a comissao duas vezes", async () => {
    const s = await vender([{ v: await produto(), q: 4 }], { pago: 200, sellerId: seller });
    const comissao = async () =>
      num(
        (
          await h.admin<{ amount: string }>("select amount from commissions where sale_id = $1", [
            s.id,
          ])
        )[0]!.amount,
      );
    assert.equal(await comissao(), 20);
    await devolver(s.id, s.itens[0]!);
    assert.equal(await comissao(), 15);
    await devolver(s.id, s.itens[0]!);
    assert.equal(await comissao(), 10);
  });

  it("recusa pagamento acima do total, desconto negativo e produto excluido", async () => {
    const v = await produto();
    await assert.rejects(vender([{ v }], { pago: 5000 }), /passa do total/);
    await assert.rejects(vender([{ v }], { pago: 5000, method: "pix" }), /passa do total/);
    await assert.rejects(vender([{ v }], { pago: 60, discount: -10 }), /Desconto inválido/);
    await h.admin(
      "update products set deleted_at = now() where id = (select product_id from product_variants where id = $1)",
      [v],
    );
    await assert.rejects(vender([{ v }], { pago: 50 }), /não está mais no cadastro/);
  });

  it("troco continua valendo: nota de 100 numa venda de 50", async () => {
    const antes = await gaveta();
    const r = await com.checkoutFn!("dono", {
      storeId: L1,
      items: [{ variantId: await produto(), quantity: 1, unitPrice: 50 }],
      payments: [{ method: "dinheiro", amount: 50, received: 100 }],
    });
    assert.equal(num(r.total), 50);
    assert.equal((await gaveta()) - antes, 50);
  });

  it("fluxo de caixa desconta o dinheiro devolvido, e so uma vez", async () => {
    const fluxo = async () => {
      const f = await fin.cashflowFn!("dono", { storeId: L2, from: hoje, to: hoje });
      return num(f.closing);
    };
    const base = await fluxo();
    const s = await vender([{ v: await produto(), q: 2 }], { pago: 100, loja: L2 });
    assert.equal((await fluxo()) - base, 100);
    await devolver(s.id, s.itens[0]!);
    assert.equal((await fluxo()) - base, 50);
    await devolver(s.id, s.itens[0]!);
    assert.equal((await fluxo()) - base, 0);
  });

  describe("pagamento de comissao", () => {
    let autonoma: number;
    // R$ 200 vendidos por PIX (a gaveta so muda pelo pagamento): R$ 20 brutos.
    async function comissao(loja = L1, sellerId = autonoma) {
      const s = await vender([{ v: await produto(), q: 4 }], {
        pago: 200,
        method: "pix",
        loja,
        sellerId,
      });
      const [c] = await h.admin<{ id: number }>("select id from commissions where sale_id = $1", [
        s.id,
      ]);
      return { id: c!.id, venda: s };
    }
    const despesas = () =>
      h.admin<Record<string, unknown>>(
        `select e.id, e.category, e.amount::float as amount, e.method, e.store_id,
                m.amount::float as saida
           from expenses e left join cash_movements m on m.id = e.cash_movement_id
          where e.origin = 'comissao' order by e.id desc limit 2`,
      );
    const retrato = async (id: number) =>
      (
        await h.admin(
          `select status, paid_method, (select count(*)::int from expenses) as despesas,
                  (select count(*)::int from cash_movements) as movimentos
             from commissions where id = $1`,
          [id],
        )
      )[0];

    before(async () => {
      // Autonoma: a loja retem INSS e ISS, entao o liquido e menor que o bruto.
      [{ id: autonoma }] = (await h.admin<{ id: number }>(
        `insert into sellers (company_id, name, commission_pct, tax_regime)
         values ($1, 'Autônoma', 10, 'autonomo') returning id`,
        [C],
      )) as [{ id: number }];
    });

    it("em dinheiro sai da gaveta so o liquido, e o fluxo conta uma vez", async () => {
      const { id } = await comissao();
      const fluxo = async () =>
        num((await fin.cashflowFn!("dono", { storeId: L1, from: hoje, to: hoje })).closing);
      const antes = { gaveta: await gaveta(), fluxo: await fluxo() };
      const r = await pagarComissao({ id }, "dinheiro");
      assert.equal(r.amount, 20);
      assert.ok(r.net < 20, "sem retencao o teste nao prova nada");
      assert.equal(money(antes.gaveta - (await gaveta())), r.net);
      assert.equal(money(antes.fluxo - (await fluxo())), 20);
      assert.equal(r.slips[0].paidMethod, "dinheiro");
      const [imposto, liquido] = await despesas();
      assert.deepEqual(
        [liquido!.category, liquido!.method, liquido!.amount, liquido!.saida],
        ["Folha", "dinheiro", r.net, r.net],
      );
      assert.deepEqual([imposto!.category, imposto!.method, imposto!.saida], ["Impostos", null, null]);
    });

    it("com o caixa fechado: PIX passa, dinheiro e recusado sem deixar nada pela metade", async () => {
      const [pix, transferencia, especie] = [await comissao(L2), await comissao(L2), await comissao(L2)];
      await fin.closeRegisterFn!("dono", { storeId: L2, counted: 0 });
      const antes = await retrato(especie.id);
      const tela = await fin.previewCommissionPaymentFn!("dono", { id: especie.id, storeId: L2 });
      assert.equal(tela.registerOpen, false);
      await assert.rejects(
        pagarComissao({ id: especie.id }, "dinheiro", { loja: L2 }),
        /Abra o caixa desta loja para pagar em dinheiro/,
      );
      assert.deepEqual(await retrato(especie.id), antes);

      const { movimentos } = antes as { movimentos: number };
      await pagarComissao({ id: pix.id }, "pix", { loja: L2 });
      await pagarComissao({ id: transferencia.id }, "transferencia", { loja: L2 });
      const depois = await retrato(pix.id);
      assert.equal(depois!.paid_method, "pix");
      assert.equal(depois!.movimentos, movimentos, "nada pode ter saido da gaveta");

      await fin.openRegisterFn!("dono", { storeId: L2, amount: 100 });
      const { net } = await pagarComissao({ id: especie.id }, "dinheiro", { loja: L2 });
      assert.equal(await gaveta(L2), money(100 - net));
      const { items } = await fin.listCommissionsFn!("dono", { sellerId: autonoma, status: "pago" });
      const forma = (id: number) =>
        items.find((i: { id: number }) => num(i.id) === id).paidMethod as string;
      assert.deepEqual(
        [pix, transferencia, especie].map((c) => forma(c.id)),
        ["pix", "transferencia", "dinheiro"],
      );
    });

    it("sem a forma, com cartao ou com outro valor, nao paga", async () => {
      const { id, venda } = await comissao();
      const pagar = (d: object) => fin.payCommissionFn!("dono", { id, storeId: L1, ...d });
      const { net } = await fin.previewCommissionPaymentFn!("dono", { id, storeId: L1 });
      await assert.rejects(pagar({ net }), /Informe como foi pago/);
      await assert.rejects(pagar({ net, method: "credito" }), /Informe como foi pago/);
      await assert.rejects(pagar({ method: "pix" }), /mudou para/);
      // Uma peca devolvida com a janela aberta: o valor confirmado ja nao vale.
      const antes = await gaveta();
      await devolver(venda.id, venda.itens[0]!);
      await assert.rejects(pagar({ net, method: "dinheiro" }), /mudou para/);
      assert.equal(((await retrato(id)) as { status: string }).status, "pendente");
      assert.equal(await gaveta(), antes);
      assert.equal((await pagarComissao({ id }, "pix")).amount, 15);
      await assert.rejects(pagarComissao({ id }, "pix"), /Só comissões pendentes/);
    });

    it("lote paga todos os vendedores numa forma so, cada um com o seu recibo", async () => {
      await comissao();
      await comissao(L1, seller);
      const antes = await gaveta();
      const tela = await fin.previewCommissionPaymentFn!("dono", { storeId: L1 });
      const r = await pagarComissao({}, "dinheiro");
      assert.equal(r.slips.length, 2);
      assert.deepEqual([r.count, r.net], [tela.count, tela.net]);
      assert.equal(money(antes - (await gaveta())), r.net);
      await assert.rejects(pagarComissao({}, "pix"), /Nenhuma comissão pendente/);
    });

    it("quem e preso a uma loja paga so as dela, e a despesa nasce nela", async () => {
      const [minha, outra] = [await comissao(), await comissao(L2)];
      const daLoja = { user: "ger1", loja: null };
      await assert.rejects(pagarComissao({ id: outra.id }, "pix", daLoja));
      assert.equal((await pagarComissao({}, "pix", daLoja)).count, 1);
      assert.equal(((await retrato(minha.id)) as { status: string }).status, "pago");
      assert.equal(((await retrato(outra.id)) as { status: string }).status, "pendente");
      assert.deepEqual((await despesas()).map((d) => d.store_id), [L1, L1]);
      await assert.rejects(pagarComissao({ id: outra.id }, "pix", { user: "op" }), /Sem permissão/);
    });

    it("a despesa gerada nao e cancelada sozinha, nem a do liquido nem a do imposto", async () => {
      await pagarComissao({ id: (await comissao()).id }, "pix");
      for (const d of await despesas()) {
        await assert.rejects(
          fin.cancelExpenseFn!("dono", { id: d.id, reason: "teste" }),
          /pagamento de uma comissão/,
          String(d.category),
        );
      }
    });
  });

  it("gerente preso a uma loja nao le nem mexe na outra", async () => {
    const s = await vender([{ v: await produto() }], { pago: 50, loja: L2 });
    const [conta] = await h.admin<{ id: number }>(
      `insert into accounts_payable (company_id, store_id, description, due_date, amount, status, user_id)
       values ($1, $2, 'Aluguel filial', $3, 900, 'pendente', 'dono') returning id`,
      [C, L2, hoje],
    );
    const outra = /onde está cadastrado/;
    const periodo = { from: hoje, to: hoje };
    const barrados: [string, () => Promise<unknown>][] = [
      ["listSales", () => com.listSalesFn!("ger1", { storeId: L2 })],
      ["getSale", () => com.getSaleFn!("ger1", { id: s.id })],
      ["cancelSale", () => com.cancelSaleFn!("ger1", { id: s.id, reason: "teste" })],
      [
        "createReturn",
        () =>
          com.createReturnFn!("ger1", {
            saleId: s.id,
            kind: "total",
            reason: "teste",
            items: [{ saleItemId: s.itens[0], quantity: 1 }],
          }),
      ],
      ["cashflow", () => fin.cashflowFn!("ger1", { ...periodo, storeId: L2 })],
      ["payables", () => fin.listPayablesFn!("ger1", { storeId: L2 })],
      ["closures", () => fin.listCashClosuresFn!("ger1", { storeId: L2 })],
      ["settle", () => fin.settlePayableFn!("ger1", { id: conta!.id, amount: 900, method: "pix" })],
      ["cancelPayable", () => fin.cancelPayableFn!("ger1", { id: conta!.id, reason: "teste" })],
    ];
    for (const [nome, fn] of barrados) await assert.rejects(fn(), outra, nome);
    const [venda] = await h.admin<{ status: string }>("select status from sales where id = $1", [
      s.id,
    ]);
    assert.equal(venda!.status, "finalizada");

    // Omitir a loja nao abre a empresa inteira.
    const lista = await com.listSalesFn!("ger1", {});
    assert.ok(lista.items.length > 0);
    assert.ok(lista.items.every((i: { store_name: string }) => i.store_name !== "Filial"));
    const dele = await ins.dashboardFn!("ger1", { period: "month" });
    const loja1 = await ins.dashboardFn!("dono", { period: "month", storeId: L1 });
    assert.equal(dele.revenue, loja1.revenue);
    assert.equal((await fin.listPayablesFn!("ger1", {})).total, 0);

    // Quem nao e preso a loja nenhuma continua vendo e agindo em tudo.
    const todas = await com.listSalesFn!("gerTodas", {});
    assert.ok(todas.items.some((i: { store_name: string }) => i.store_name === "Filial"));
    await com.cancelSaleFn!("gerTodas", { id: s.id, reason: "teste" });
  });

  it("titulo lancado por quem e preso a uma loja nasce nela", async () => {
    await fin.savePayableFn!("ger1", { description: "Luz", amount: 10, dueDate: hoje });
    const { items } = await fin.listPayablesFn!("ger1", {});
    assert.equal(num(items.find((i: { description: string }) => i.description === "Luz").store_id), L1);
  });

  it("o sino so mostra o que o papel pode abrir, e so da loja da pessoa", async () => {
    const [cli] = await h.admin<{ id: number }>(
      "insert into customers (company_id, name, kind) values ($1, 'Devedor', 'pf') returning id",
      [C],
    );
    await h.admin(
      `insert into accounts_receivable (company_id, store_id, customer_id, description, due_date, amount, status, origin, user_id)
       values ($1, $2, $3, 'x', '2026-01-01', 777, 'pendente', 'crediario', 'dono')`,
      [C, L2, cli!.id],
    );
    const titulos = async (u: string) =>
      (await ses.listNotificationsFn!(u)).map((n: { title: string }) => n.title) as string[];
    assert.ok((await titulos("dono")).includes("Cobrança em atraso"));
    assert.ok((await titulos("dono")).some((t) => /cancelada/.test(t)));
    assert.deepEqual(await titulos("op"), []);
    const g = await titulos("ger1");
    assert.ok(!g.includes("Cobrança em atraso"), "cobranca da filial");
    assert.ok(!g.some((t) => /cancelada/.test(t)), "cancelamento da filial");
    await assert.rejects(ses.markNotificationReadFn!("op", {}), /Sem permissão/);
  });

  it("estoque, compras, contagem e venda em espera respeitam a loja da pessoa", async () => {
    const [cat, cont, cartao, nota] = [
      await h.load("catalog"),
      await h.load("stock-count"),
      await h.load("card-settlement"),
      await h.load("nfce"),
    ];
    const v = await produto();
    const [{ product_id: productId }] = (await h.admin<{ product_id: number }>(
      "select product_id from product_variants where id = $1",
      [v],
    )) as [{ product_id: number }];
    const pedido = (storeId: number) => ({
      storeId,
      status: "enviado",
      items: [{ variantId: v, productId, description: "x", quantity: 2, unitCost: 5 }],
    });
    const compra = await cat.savePurchaseFn!("dono", pedido(L2));
    const contagem = await cont.openStockCountFn!("dono", { storeId: L2 });
    const carrinho = JSON.stringify({ cart: [{ variantId: v, productId, qty: 1, lineDiscount: 0 }] });
    const espera = await com.holdSaleFn!("dono", { storeId: L2, payloadJson: carrinho });
    const meta = { name: "Meta filial", amount: 100, periodStart: hoje, periodEnd: hoje };
    const alvo = await fin.saveTargetFn!("dono", { ...meta, storeId: L2 });
    const venda = await vender([{ v }], { pago: 50, loja: L2 });

    const barrados: [string, () => Promise<unknown>][] = [
      ["listStock", () => cat.listStockFn!("ger1", { storeId: L2 })],
      ["listMovements", () => cat.listMovementsFn!("ger1", { storeId: L2 })],
      ["listPurchases", () => cat.listPurchasesFn!("ger1", { storeId: L2 })],
      ["getPurchase", () => cat.getPurchaseFn!("ger1", { id: compra.id })],
      ["editPurchase", () => cat.savePurchaseFn!("ger1", { ...pedido(L1), id: compra.id })],
      ["receive", () => cat.receivePurchaseFn!("ger1", { id: compra.id })],
      ["listCounts", () => cont.listStockCountsFn!("ger1", { storeId: L2 })],
      ["getCount", () => cont.getStockCountFn!("ger1", { id: contagem.id })],
      ["countItem", () => cont.saveCountItemFn!("ger1", { countId: contagem.id, variantId: v, counted: 1 })],
      ["cancelCount", () => cont.cancelStockCountFn!("ger1", { id: contagem.id })],
      ["applyCount", () => cont.applyStockCountFn!("ger1", { id: contagem.id })],
      ["cards", () => cartao.listCardSettlementsFn!("ger1", { storeId: L2 })],
      ["settleCards", () => cartao.settleCardBatchFn!("ger1", { dueDate: hoje, storeId: L2 })],
      ["resumeHeld", () => com.resumeHeldFn!("ger1", { id: espera.id, storeId: L2 })],
      ["emitNfce", () => nota.emitNfceFn!("ger1", { saleId: venda.id })],
      ["editTarget", () => fin.saveTargetFn!("ger1", { ...meta, id: alvo.id, storeId: L1 })],
      ["deleteTarget", () => fin.deleteTargetFn!("ger1", { id: alvo.id })],
    ];
    for (const [nome, fn] of barrados) {
      await assert.rejects(fn(), /cadastrado|encontrado|inválida/, nome);
    }
    // Nada mudou na filial, nem o descarte "silencioso" da venda guardada.
    await com.discardHeldFn!("ger1", { id: espera.id }).catch(() => undefined);
    const [estado] = await h.admin<Record<string, unknown>>(
      `select (select status from purchases where id = $1) as compra,
              (select status from stock_counts where id = $2) as contagem,
              (select count(*)::int from held_sales where id = $3) as espera,
              (select count(*)::int from targets where id = $4 and deleted_at is null) as meta`,
      [compra.id, contagem.id, espera.id, alvo.id],
    );
    assert.deepEqual(estado, { compra: "enviado", contagem: "aberto", espera: 1, meta: 1 });
    const metas = await fin.listTargetsFn!("ger1");
    assert.ok(!metas.some((m: { name: string }) => m.name === "Meta filial"));

    // O mesmo gerente opera normalmente na loja dele.
    const dele = await cat.savePurchaseFn!("ger1", pedido(L1));
    await cat.receivePurchaseFn!("ger1", { id: dele.id });
    const minhas = await cat.listPurchasesFn!("ger1", {});
    assert.deepEqual(
      minhas.items.map((i: { id: number }) => num(i.id)),
      [num(dele.id)],
    );
  });

  it("limite de credito barra a venda sem contar a divida para o PDV", async () => {
    const [cli] = await h.admin<{ id: number }>(
      "insert into customers (company_id, name, kind, credit_limit) values ($1, 'Fiado', 'pf', 30) returning id",
      [C],
    );
    const venda = async () => ({
      storeId: L1,
      customerId: cli!.id,
      items: [{ variantId: await produto(), quantity: 1, unitPrice: 50 }],
      payments: [{ method: "crediario", amount: 50, installments: 1 }],
    });
    await assert.rejects(com.checkoutFn!("op", await venda()), (e: Error) => {
      assert.match(e.message, /Chame o gerente/);
      assert.doesNotMatch(e.message, /R\$/);
      return true;
    });
    await assert.rejects(com.checkoutFn!("dono", await venda()), /R\$/);
  });

  it("ajuste de estoque grava saldo e auditoria; dados da empresa gravam juntos", async () => {
    const cat = await h.load("catalog");
    const v = await produto();
    const r = await cat.adjustStockFn!("dono", {
      storeId: L1,
      variantId: v,
      type: "ajuste",
      quantity: -3,
      note: "contagem",
    });
    assert.equal(r.next, 97);
    const [log] = await h.admin<{ n: number }>(
      "select count(*)::int as n from audit_logs where action = 'stock.adjust' and entity_id = $1::text",
      [v],
    );
    assert.equal(log!.n, 1);

    await ses.saveCompanyFn!("dono", { name: "Loja Nova", issRate: 3, printFooter: "Volte sempre" });
    const [emp] = await h.admin<Record<string, unknown>>(
      `select c.name, s.print_footer from companies c
         join company_settings s on s.company_id = c.id where c.id = $1`,
      [C],
    );
    assert.deepEqual(emp, { name: "Loja Nova", print_footer: "Volte sempre" });
  });

  it("com o caixa fechado, so o que tira dinheiro da gaveta e barrado", async () => {
    const [cli] = await h.admin<{ id: number }>(
      "insert into customers (company_id, name, kind) values ($1, 'Mista', 'pf') returning id",
      [C],
    );
    const v = await produto();
    const loja = { loja: L2 };
    const dinheiro = await vender([{ v }], { ...loja, pago: 50 });
    const devolvida = await vender([{ v }], { ...loja, pago: 50 });
    const pix = await vender([{ v }], { ...loja, pago: 50, method: "pix" });
    const pixDevolvido = await vender([{ v }], { ...loja, pago: 50, method: "pix" });
    // R$ 50 na gaveta e R$ 50 que o cliente ainda deve.
    const mista = await com.checkoutFn!("dono", {
      storeId: L2,
      customerId: cli!.id,
      items: [{ variantId: v, quantity: 2, unitPrice: 50 }],
      payments: [
        { method: "dinheiro", amount: 50 },
        { method: "crediario", amount: 50, installments: 1 },
      ],
    });
    const [itemMisto] = await h.admin<{ id: number }>(
      "select id from sale_items where sale_id = $1",
      [mista.id],
    );
    const cancelar = (id: number) => com.cancelSaleFn!("dono", { id, reason: "teste" });
    const retrato = async (saleId: number) =>
      (
        await h.admin(
          `select s.status,
                  (select quantity::int from inventories where store_id = s.store_id and variant_id = $2) as estoque,
                  (select count(*)::int from returns where sale_id = s.id) as devolucoes,
                  (select count(*)::int from cash_movements where sale_id = s.id and type <> 'venda') as saidas
             from sales s where s.id = $1`,
          [saleId, v],
        )
      )[0];
    const fechado = /Abra o caixa desta loja para .*R\$\s50,00/;

    await fin.closeRegisterFn!("dono", { storeId: L2, counted: 0 });
    for (const [nome, id, fn] of [
      ["cancelar", dinheiro.id, () => cancelar(dinheiro.id)],
      ["devolver", devolvida.id, () => devolver(devolvida.id, devolvida.itens[0]!)],
    ] as const) {
      const antes = await retrato(id);
      await assert.rejects(fn(), fechado, nome);
      // A transacao inteira volta: nem estoque, nem status, nem devolucao pela metade.
      assert.deepEqual(await retrato(id), antes, nome);
    }
    // A tela recebe o mesmo numero, pra avisar antes de pedir o motivo.
    const tela = await com.getSaleFn!("dono", { id: dinheiro.id });
    assert.deepEqual(tela.cashRefund, { inSale: 50, openReceivable: 0, registerOpen: false });

    // Nada sai da gaveta: PIX, e a parte que so abate o que o cliente ainda deve.
    await cancelar(pix.id);
    await devolver(pixDevolvido.id, pixDevolvido.itens[0]!);
    assert.equal((await com.getSaleFn!("dono", { id: pix.id })).cashRefund, null);
    assert.deepEqual((await com.getSaleFn!("dono", { id: num(mista.id) })).cashRefund, {
      inSale: 50,
      openReceivable: 50,
      registerOpen: false,
    });
    await devolver(num(mista.id), itemMisto!.id);
    // A segunda peca ja nao tem divida pra abater: agora e dinheiro.
    await assert.rejects(devolver(num(mista.id), itemMisto!.id), fechado);

    // Caixa aberto: passa, e a saida entra na conferencia.
    await fin.openRegisterFn!("dono", { storeId: L2, amount: 200 });
    await cancelar(dinheiro.id);
    await devolver(devolvida.id, devolvida.itens[0]!);
    await devolver(num(mista.id), itemMisto!.id);
    assert.equal(await gaveta(L2), 50);
  });
});
