import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { computeCommission } from "@/lib/commission";
import { operatorDiscountPct } from "@/lib/discount";
import { parsePaymentAmount, parsePaymentMethod, parseReceived } from "@/lib/payment-input";
import {
  DEFAULT_CARD_RATES,
  isCardMethod,
  parseCardBrand,
  parseInstallments,
  parseNsu,
  parseCardRate,
  resolveCardRate,
  splitCardSettlement,
  type CardMethod,
  type CardRate,
} from "@/lib/card";
import { checkCreditLimit, parseCrediarioInstallments, splitCrediario } from "@/lib/crediario";
import { dump, type Row } from "@/lib/json";
import type { Sql } from "@/lib/db";
import { assertCan, can } from "@/lib/permissions";
import { parsePaging, parseSort } from "@/lib/paging";
import { bestPromo, effectivePrice, parsePromoInput, type Promo } from "@/lib/promo";
import { cancelWindow, pendenciaForReturn, pendenciaText } from "@/lib/nfce-cancel";
import { marcarPendenciaFiscal, nfceAutomatica } from "./nfce";
import { cashRefundPart, netItemTotals, returnAmount } from "@/lib/return-value";
import { formatBRL } from "@/lib/format";
import { num } from "@/lib/utils";
import { ftsPrefix, prefixLike } from "@/lib/search";
import { parseBrDocument } from "@/lib/document";
import { requireLine, sanitizeMultiline } from "@/lib/sanitize";
import {
  loadCommissionRules,
  loadSellerTargetBonuses,
  parseBreakdown,
  sellerMonthRevenue,
  taxForSeller,
  taxInsert,
} from "./commission";
import {
  assertOwned,
  assertRecordStore,
  assertStore,
  audit,
  auditUpdate,
  boundStoreId,
  nextNumber,
  requireTenant,
  scopeStore,
} from "./context";
import { applyStockChange } from "./stock";
import { RETURN_BY_SALE } from "./insight";
import { ymdLocal } from "@/lib/local-date";

export type CartItemIn = {
  variantId: number;
  quantity: number;
  unitPrice: number;
  discount?: number;
};

export type PayIn = {
  method: string;
  amount: number;
  received?: number;
  installments?: number;
  brand?: string;
  /** Numero impresso no comprovante da maquininha. */
  nsu?: string;
};

export async function loadCardRates(sql: Sql, companyId: number): Promise<CardRate[]> {
  const rows = await sql<Row>`
    select method, brand, min_installments, max_installments, fee_pct, settlement_days
      from card_rates where company_id = ${companyId}
  `;
  return rows.map((r) => ({
    method: String(r.method) as CardMethod,
    brand: r.brand == null || r.brand === "" ? null : String(r.brand),
    minInstallments: num(r.min_installments),
    maxInstallments: num(r.max_installments),
    feePct: num(r.fee_pct),
    settlementDays: num(r.settlement_days),
  }));
}

export const listCardRatesFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "settings.write");
    const rates = await loadCardRates(sql, tenant.companyId);
    // O padrao viaja junto pra tela poder dizer o que esta valendo hoje em
    // vez de so mostrar uma lista vazia sem explicacao.
    return dump({ rates, defaults: DEFAULT_CARD_RATES });
  });

export const saveCardRatesFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      rates: {
        method: string;
        brand: string;
        minInstallments: number;
        maxInstallments: number;
        feePct: number;
        settlementDays: number;
      }[];
    }) => d,
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "settings.write");
    // Valida TUDO antes de apagar qualquer coisa: uma linha ruim no meio nao
    // pode deixar a loja sem as taxas que ja tinha.
    const validas = data.rates.map(parseCardRate);
    // Transacao: uma falha entre o delete e os inserts deixava a loja sem taxa
    // nenhuma, e a venda no cartao passava a entrar pelo valor cheio.
    await sql.transaction(async (sql) => {
      await sql`delete from card_rates where company_id = ${tenant.companyId}`;
      for (const r of validas) {
        await sql`
          insert into card_rates (
            company_id, method, brand, min_installments, max_installments, fee_pct, settlement_days
          ) values (
            ${tenant.companyId}, ${r.method}, ${r.brand}, ${r.minInstallments}, ${r.maxInstallments},
            ${r.feePct}, ${r.settlementDays}
          )
        `;
      }
      await audit(sql, tenant, "card_rates.save", "settings", null, null, {
        total: validas.length,
      });
    });
    return { ok: true, total: validas.length };
  });

/**
 * Dinheiro vivo que a venda ainda "tem" na gaveta: o que entrou em especie
 * menos o que ja voltou (devolucao ou cancelamento). E o teto do que pode
 * sair do caixa como estorno -- nem mais (troco nao volta duas vezes), nem
 * menos (senao o esperado do fechamento fica inflado).
 */
export async function dinheiroAindaNaVenda(
  sql: Sql,
  companyId: number,
  saleId: number,
): Promise<number> {
  const [pago] = await sql<{ v: string | number }>`
    select coalesce(sum(amount), 0) as v from payments
     where sale_id = ${saleId} and company_id = ${companyId} and method = 'dinheiro'
  `;
  const [devolvido] = await sql<{ v: string | number }>`
    select coalesce(sum(amount), 0) as v from cash_movements
     where sale_id = ${saleId} and company_id = ${companyId} and type in ('devolucao', 'cancelamento')
  `;
  return Number(Math.max(0, num(pago?.v) - num(devolvido?.v)).toFixed(2));
}

/** Titulos da venda com valor a receber, da parcela que vence primeiro pra ultima. */
function titulosAbertos(sql: Sql, companyId: number, saleId: number) {
  return sql<{
    id: number;
    amount: string | number;
    received_amount: string | number;
    due_date: string;
  }>`
    select id, amount, received_amount, due_date from accounts_receivable
     where sale_id = ${saleId} and company_id = ${companyId}
       and status in ('pendente','parcial','vencido')
     order by due_date asc, id asc
  `;
}
const faltaReceber = (titulos: Awaited<ReturnType<typeof titulosAbertos>>): number =>
  titulos.reduce((a, t) => a + Math.max(0, num(t.amount) - num(t.received_amount)), 0);

/**
 * Caixa aberto da loja, de onde sai o dinheiro de um cancelamento ou
 * devolucao.
 *
 * Sem caixa aberto a saida nao tinha onde ser lancada e era omitida: o
 * dinheiro deixava a gaveta sem registro, e a conferencia acusava falta de
 * quem abrisse o proximo. Agora recusa, como toda saida em especie do
 * Financeiro. Sem dinheiro a devolver (PIX, cartao, divida abatida) o caixa
 * fechado nao impede nada.
 *
 * `for share`: o fechamento toma `for update` nesta linha e nao passa no meio.
 */
async function caixaDoEstorno(
  sql: Sql,
  o: { companyId: number; storeId: number; valor: number; acao: string },
): Promise<number | null> {
  const [reg] = await sql<{ id: number }>`
    select id from cash_registers
     where store_id = ${o.storeId} and company_id = ${o.companyId} and status = 'open'
     limit 1
     for share
  `;
  if (!reg && o.valor > 0.009) {
    throw new Error(
      `Abra o caixa desta loja para ${o.acao}: é preciso tirar ${formatBRL(o.valor)} em dinheiro da gaveta.`,
    );
  }
  return reg?.id ?? null;
}

export type CheckoutResult = {
  id: number;
  number: number;
  total: number;
  subtotal: number;
  discount: number;
  soldAt: string;
  storeName: string | null;
  customerName: string | null;
  customerDocument: string | null;
  sellerName: string | null;
  notes: string | null;
  items: {
    description: string;
    quantity: number;
    unitPrice: number;
    discount: number;
    total: number;
  }[];
  payments: {
    method: string;
    amount: number;
    received: number;
    change: number;
    installments: number;
  }[];
  commission: {
    amount: number;
    percent: number;
    note: string;
    lines: { productName: string; amount: number; percent: number; ruleName: string }[];
    volumeNote: string;
    bonusNote: string;
    net?: number;
    tax?: {
      net: number;
      totalTax: number;
      inss: number;
      irrf: number;
      iss: number;
      other: number;
      note: string;
      regime: string;
    };
  } | null;
  nfce: boolean;
};

/**
 * Reconstroi a resposta do checkout a partir de uma venda ja gravada --
 * usado quando a `idempotencyKey` do pedido bate com uma venda existente,
 * pra devolver o mesmo comprovante em vez de processar (e cobrar estoque)
 * de novo. `volumeNote`/`bonusNote` nao sao persistidas (sao so o texto de
 * um toast no momento do fechamento) e voltam vazias aqui -- o resto do
 * comprovante (valores, comissao, nota fiscal) e o mesmo gravado.
 */
async function buildCheckoutReceipt(
  sql: Sql,
  tenant: { companyId: number },
  saleId: number,
): Promise<CheckoutResult> {
  const [sale] = await sql.query<Row>(
    `select s.*, c.name as customer_name, sl.name as seller_name, st.name as store_name
       from sales s
       left join customers c on c.id = s.customer_id
       left join sellers sl on sl.id = s.seller_id
       join stores st on st.id = s.store_id
      where s.id = $1 and s.company_id = $2`,
    [saleId, tenant.companyId],
  );
  if (!sale) throw new Error("Venda não encontrada.");
  const items = await sql<Row>`select * from sale_items where sale_id = ${saleId} order by id`;
  const payments = await sql<Row>`select * from payments where sale_id = ${saleId} order by id`;
  const [comm] = await sql<Row>`
    select amount, percent, note, breakdown, net_amount, tax_breakdown
      from commissions where sale_id = ${saleId} and company_id = ${tenant.companyId}
     order by id desc limit 1
  `;
  const nfce = await nfceAutomatica(sql, tenant.companyId);

  let commission: CheckoutResult["commission"] = null;
  if (comm) {
    const taxRaw = comm.tax_breakdown;
    const tax = (() => {
      try {
        const parsed = (typeof taxRaw === "string" ? JSON.parse(taxRaw) : taxRaw) as Record<
          string,
          unknown
        > | null;
        if (!parsed) return undefined;
        return {
          net: num(parsed.net),
          totalTax: num(parsed.totalTax),
          inss: num(parsed.inss),
          irrf: num(parsed.irrf),
          iss: num(parsed.iss),
          other: num(parsed.other),
          note: String(parsed.note ?? ""),
          regime: String(parsed.regime ?? ""),
        };
      } catch {
        return undefined;
      }
    })();
    commission = {
      amount: num(comm.amount),
      percent: num(comm.percent),
      note: String(comm.note ?? ""),
      lines: parseBreakdown(comm.breakdown).map((l) => ({
        productName: l.productName,
        amount: l.amount,
        percent: l.percent,
        ruleName: l.ruleName,
      })),
      volumeNote: "",
      bonusNote: "",
      net: comm.net_amount == null ? num(comm.amount) : num(comm.net_amount),
      tax,
    };
  }

  return {
    id: num(sale.id),
    number: num(sale.number),
    total: num(sale.total),
    subtotal: num(sale.subtotal),
    discount: num(sale.discount),
    soldAt: new Date(sale.sold_at as string | Date).toISOString(),
    storeName: sale.store_name == null ? null : String(sale.store_name),
    customerName: sale.customer_name == null ? null : String(sale.customer_name),
    customerDocument: sale.document == null ? null : String(sale.document),
    sellerName: sale.seller_name == null ? null : String(sale.seller_name),
    notes: sale.notes == null ? null : String(sale.notes),
    items: items.map((i) => ({
      description: String(i.description ?? ""),
      quantity: num(i.quantity),
      unitPrice: num(i.unit_price),
      discount: num(i.discount),
      total: num(i.total),
    })),
    payments: payments.map((p) => ({
      method: String(p.method),
      amount: num(p.amount),
      received: num(p.received),
      change: num(p.change_amount),
      installments: num(p.installments),
    })),
    commission,
    nfce,
  };
}

function mapPromo(r: Row): Promo {
  return {
    id: num(r.id),
    name: String(r.name),
    kind: String(r.kind),
    percent: r.percent == null ? null : num(r.percent),
    amount: r.amount == null ? null : num(r.amount),
    promoPrice: r.promo_price == null ? null : num(r.promo_price),
    buyQty: r.buy_qty == null ? null : num(r.buy_qty),
    payQty: r.pay_qty == null ? null : num(r.pay_qty),
    minQty: r.min_qty == null ? null : num(r.min_qty),
    productId: r.product_id == null ? null : num(r.product_id),
    categoryId: r.category_id == null ? null : num(r.category_id),
    isActive: Boolean(r.is_active),
    startsAt: String(r.starts_at ?? ""),
    endsAt: String(r.ends_at ?? ""),
  };
}

export const checkoutFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      storeId: number;
      customerId?: number | null;
      sellerId?: number | null;
      notes?: string;
      cpfNaNota?: string;
      discount?: number;
      items: CartItemIn[];
      payments: PayIn[];
      /** Gerada uma vez por tentativa de fechamento no cliente; reenviada igual em cada retry. */
      idempotencyKey?: string;
    }) => ({
      ...d,
      notes: sanitizeMultiline(d.notes, 500) ?? undefined,
      cpfNaNota: parseBrDocument(d.cpfNaNota, "any") ?? undefined,
      idempotencyKey:
        typeof d.idempotencyKey === "string" &&
        d.idempotencyKey.length > 0 &&
        d.idempotencyKey.length <= 100
          ? d.idempotencyKey
          : undefined,
    }),
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "pdv.sell");

    // Reenvio da mesma tentativa (retry depois de rede falha, duplo clique
    // numa aba nova etc.): a venda ja existe, devolve o mesmo comprovante em
    // vez de processar o carrinho de novo. Ver migrations/0031.
    if (data.idempotencyKey) {
      const [existing] = await sql<{ id: number }>`
        select id from sales where company_id = ${tenant.companyId} and idempotency_key = ${data.idempotencyKey}
      `;
      if (existing) return buildCheckoutReceipt(sql, tenant, existing.id);
    }

    await assertStore(sql, tenant, data.storeId);
    await assertOwned(sql, tenant.companyId, "customers", data.customerId);
    await assertOwned(sql, tenant.companyId, "sellers", data.sellerId);
    if (!data.items.length) throw new Error("Inclua ao menos um item.");
    const [regOpen] = await sql<{ id: number }>`
      select id from cash_registers
      where company_id = ${tenant.companyId} and store_id = ${data.storeId} and status = 'open'
      order by opened_at desc limit 1
    `;
    if (!regOpen) throw new Error("Abra o caixa da loja para finalizar a venda.");

    let customerId = data.customerId ?? null;
    if (data.cpfNaNota) {
      const [found] = await sql<{ id: number }>`
        select id from customers
        where company_id = ${tenant.companyId} and document = ${data.cpfNaNota} and deleted_at is null
        limit 1
      `;
      if (found) {
        customerId = found.id;
      } else {
        const [created] = await sql<{ id: number }>`
          insert into customers (company_id, kind, name, document, crm_stage)
          values (
            ${tenant.companyId},
            ${data.cpfNaNota.length === 14 ? "pj" : "pf"},
            ${data.cpfNaNota.length === 14 ? "Consumidor PJ" : "Consumidor"},
            ${data.cpfNaNota},
            'venda'
          )
          returning id
        `;
        customerId = created!.id;
      }
    }

    let customerName: string | null = null;
    let customerDocument: string | null = data.cpfNaNota ?? null;
    if (customerId) {
      const [c] = await sql<{ name: string; document: string | null }>`
        select name, document from customers where id = ${customerId}
      `;
      customerName = c?.name ?? null;
      customerDocument = c?.document ?? customerDocument;
    }

    const [settings] = await sql<{
      allow_negative_stock: boolean;
      print_header: string | null;
      print_footer: string | null;
      receipt_message: string | null;
    }>`
      select allow_negative_stock, print_header, print_footer, receipt_message
        from company_settings where company_id = ${tenant.companyId}
    `;
    const allowNeg = Boolean(settings?.allow_negative_stock);

    const ids = data.items.map((i) => i.variantId);
    const catalog = await sql.query<{
      variant_id: number;
      product_id: number;
      name: string;
      color: string | null;
      size: string | null;
      price: string | number;
      promo_price: string | number | null;
      cost: string | number;
      stock: string | number;
      category_id: number | null;
      category_parent_id: number | null;
    }>(
      `select v.id as variant_id, p.id as product_id, p.name, v.color, v.size,
              coalesce(v.price, p.price) as price, p.promo_price, coalesce(v.cost, p.cost) as cost,
              coalesce(i.quantity,0) as stock, p.category_id, c.parent_id as category_parent_id
         from product_variants v
         join products p on p.id = v.product_id
         left join categories c on c.id = p.category_id
         left join inventories i on i.variant_id = v.id and i.store_id = $2
        where v.company_id = $1 and v.deleted_at is null and p.deleted_at is null
          and v.id in (${ids.map((_, i) => `$${i + 3}`).join(",")})`,
      [tenant.companyId, data.storeId, ...ids],
    );
    const byVar = new Map(catalog.map((c) => [c.variant_id, c]));

    const promoRows = await sql<Row>`
      select id, name, kind, percent, amount, promo_price, buy_qty, pay_qty, min_qty,
             product_id, category_id, is_active, starts_at, ends_at
      from promotions
      where company_id = ${tenant.companyId} and is_active = true
        and starts_at::date <= current_date and ends_at::date >= current_date
    `;
    const promos: Promo[] = promoRows.map(mapPromo);

    let subtotal = 0;
    let costTotal = 0;
    // Parcela de desconto que o OPERADOR concedeu, separada da que a promocao
    // concedeu: o limite do papel vale sobre a escolha do operador; promocao e
    // regra do sistema e nao deve consumir o limite de ninguem.
    let descontoOperador = 0;
    const lines: {
      variantId: number;
      productId: number;
      description: string;
      quantity: number;
      unitPrice: number;
      discount: number;
      total: number;
      cost: number;
      categoryId: number | null;
      parentCategoryId: number | null;
    }[] = [];

    for (const item of data.items) {
      const cat = byVar.get(item.variantId);
      if (!cat) {
        throw new Error("Um item do carrinho não está mais no cadastro. Remova-o e inclua de novo.");
      }
      // isFinite junto: NaN <= 0 e FALSE, entao NaN passava por esta guarda.
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
        throw new Error("Quantidade inválida.");
      }
      // Mesma classe de bug: unitPrice NaN fazia line/subtotal/total virarem
      // NaN, e "total < 0" (mais abaixo) nunca pega NaN -- NaN < 0 e false,
      // entao a venda passava com total NaN gravado no banco. unitPrice
      // negativo so e alcancavel chamando o servidor direto (sem controle
      // nenhum na UI que mande um preco negativo), mas nada aqui barrava.
      if (!Number.isFinite(item.unitPrice) || item.unitPrice < 0) {
        throw new Error("Preço inválido no carrinho.");
      }
      if (!allowNeg && num(cat.stock) < item.quantity) {
        throw new Error(`Estoque insuficiente: ${cat.name}.`);
      }
      const list = num(cat.price);
      const productPromo = num(cat.promo_price);
      const allowed = effectivePrice(list, productPromo);
      const promo = bestPromo(
        promos,
        cat.product_id,
        cat.category_id,
        cat.category_parent_id,
        item.quantity,
        allowed,
      );
      if (
        Math.abs(item.unitPrice - allowed) > 0.009 &&
        Math.abs(item.unitPrice - list) > 0.009 &&
        !(promo && Math.abs(item.unitPrice - promo.unitPrice) < 0.009)
      ) {
        assertCan(tenant.role, "pdv.price_override");
      }
      const descontoPromo = promo?.discount ?? 0;
      const lineGross = Number((item.unitPrice * item.quantity).toFixed(2));
      // O desconto da linha (o enviado ou o de promocao, o maior dos dois --
      // o PDV manda promocao + extra do operador, ver lineDiscountWithExtra
      // em pdv-sale.ts) nunca passa do proprio bruto dela. A tela tambem
      // limita isto, mas o servidor nao pode depender dela: sem este teto,
      // um item.discount maior que unitPrice*quantity deixava aquela linha
      // com total negativo, mascarado por outra linha positiva maior no
      // mesmo carrinho: o total agregado e o percentual de desconto do
      // operador (calculados mais abaixo) ficavam dentro do limite do
      // papel mesmo com uma linha "vendendo ao contrario" -- mesma familia
      // do bug que uma promocao mal configurada ja causava (corrigido antes
      // em computePromo/promo.ts), so que pelo lado do desconto manual.
      const disc = Math.min(lineGross, Math.max(num(item.discount), descontoPromo));
      const line = Number((lineGross - disc).toFixed(2));
      descontoOperador += Math.max(0, disc - descontoPromo);
      subtotal += line;
      costTotal += num(cat.cost) * item.quantity;
      lines.push({
        variantId: item.variantId,
        productId: cat.product_id,
        description: [cat.name, cat.color, cat.size].filter(Boolean).join(" · "),
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discount: disc,
        total: line,
        cost: num(cat.cost),
        categoryId: cat.category_id == null ? null : num(cat.category_id),
        parentCategoryId: cat.category_parent_id == null ? null : num(cat.category_parent_id),
      });
    }

    const headerDisc = num(data.discount);
    if (headerDisc < 0) throw new Error("Desconto inválido.");
    const total = Number((subtotal - headerDisc).toFixed(2));
    if (total < 0) throw new Error("Total inválido.");

    // O limite do papel vale sobre TODO desconto que o operador concedeu --
    // linha e cabecalho somados -- medido sobre o preco depois das promocoes.
    //
    // Antes a conta era `headerDisc / subtotal`, e os descontos de linha ja
    // estavam DENTRO do subtotal: bastava mandar o desconto no item em vez do
    // cabecalho para o percentual dar zero e o teto nunca disparar. O
    // item.discount tambem nao passava por assertCan. Ou seja, um operador com
    // limite de 2% zerava a venda mandando o preco correto (passando na
    // checagem de price_override) e o desconto na linha -- venda finalizada,
    // estoque baixado, nenhum erro. O limite existe justamente para impedir
    // que alguem entregue mercadoria por conta propria.
    if (descontoOperador + headerDisc > 0.009) assertCan(tenant.role, "pdv.discount");
    const discPct = operatorDiscountPct({
      subtotal,
      lineDiscount: descontoOperador,
      headerDiscount: headerDisc,
    });
    if (discPct > tenant.discountLimit + 0.05) {
      throw new Error(`Desconto acima do limite (${tenant.discountLimit}%). Solicite autorização.`);
    }

    // Valida forma e valor ANTES de somar: a soma sozinha (paySum >= total)
    // deixava passar um pagamento negativo compensado por outro positivo, e o
    // negativo em dinheiro reduzia o caixa esperado no fechamento. Ver
    // src/lib/payment-input.ts.
    // Parcelas, bandeira e NSU entravam CRUS -- a correcao anterior tinha
    // fechado so forma e valor. Dava pra gravar 999 parcelas, parcela
    // negativa, parcelamento em debito ou uma bandeira inventada, e e
    // justamente a bandeira que casa a venda com a linha do extrato da
    // adquirente.
    const pagamentos = data.payments.map((p) => {
      const method = parsePaymentMethod(p.method);
      const amount = parsePaymentAmount(num(p.amount));
      return {
        method,
        amount,
        received: method === "dinheiro" ? parseReceived(amount, p.received) : amount,
        installments:
          method === "crediario"
            ? parseCrediarioInstallments(p.installments)
            : parseInstallments(p.installments, method),
        brand: parseCardBrand(p.brand, method),
        nsu: parseNsu(p.nsu),
      };
    });

    const totalCrediario = pagamentos
      .filter((p) => p.method === "crediario")
      .reduce((a, p) => a + p.amount, 0);
    const taxasCartao = pagamentos.some((p) => isCardMethod(p.method))
      ? await loadCardRates(sql, tenant.companyId)
      : [];
    const paySum = pagamentos.reduce((a, p) => a + p.amount, 0);
    if (paySum + 0.05 < total) throw new Error("Pagamento insuficiente.");
    // `amount` e quanto da venda foi quitado, nao a nota que o cliente deu (essa
    // e `received`, e dela sai o troco). Aceitar a mais gravava R$ 100 em especie
    // numa venda de R$ 50: o fechamento passava a cobrar R$ 50 que nunca ficaram
    // na gaveta, e o fluxo de caixa contava uma entrada que nao existiu.
    if (paySum > total + 0.05) {
      throw new Error(
        `Pagamento passa do total em ${formatBRL(paySum - total)}. Se o cliente deu uma nota maior, informe em "Valor recebido".`,
      );
    }

    /*
      TUDO daqui pra baixo numa transacao so: venda, itens, baixa de estoque,
      pagamentos, recebiveis, movimento de caixa, comissao e auditoria.

      Sem isto, cada escrita comitava sozinha. O caso que acontece de
      verdade numa loja com mais de um caixa: a conferencia de estoque la em
      cima le a quantidade num instante, e entre ela e a baixa o outro caixa
      vende a ultima peca -- ai applyStockChange lanca "Estoque
      insuficiente" com a venda e os itens JA gravados. Ficava uma venda
      finalizada, sem pagamento e sem movimento de caixa: o cliente pagou, o
      operador viu erro, e os livros ficaram com uma venda fantasma.

      O parametro se chama `sql` de proposito: dentro deste bloco, `sql` E a
      transacao. Renomear as ~80 referencias abaixo so aumentaria a area de
      revisao sem mudar o comportamento.
    */
    try {
      const gravado = await sql.transaction(async (sql) => {
        // Reconfere o caixa AQUI, travado. O fechamento toma `for update` nesta
        // linha: sem a trava, ele somava o esperado e fechava enquanto a venda
        // ainda gravava, e o dinheiro caia num caixa ja conferido. `for share`
        // nao faz uma venda esperar a outra, so o fechamento.
        const [aindaAberto] = await sql<{ id: number }>`
          select id from cash_registers
           where id = ${regOpen.id} and company_id = ${tenant.companyId} and status = 'open'
           for share
        `;
        if (!aindaAberto) {
          throw new Error("O caixa desta loja acabou de ser fechado. Abra o caixa para finalizar.");
        }
        /*
          Limite de credito do cliente, conferido AQUI DENTRO (nao antes da
          transacao abrir) e com `for update` na linha do cliente -- de
          proposito.

          `credit_limit` existia no cadastro, aparecia na ficha e nunca era
          olhado numa venda: dava pra vender 5 mil no crediario pra quem tem
          limite de 500. Controle que existe na tela e nao existe no
          servidor e pior que nao ter, porque o lojista acredita estar
          protegido.

          Sem o `for update`: dois caixas vendendo pro MESMO cliente no
          crediario, quase ao mesmo tempo, cada um le "ja deve X" ANTES do
          outro commitar o seu -- os dois veem espaço sob o limite, os dois
          passam, a soma dos dois pode furar o limite sem o servidor nunca
          perceber. Travar a linha do cliente serializa: o segundo caixa
          espera o primeiro terminar (commit ou rollback) e só então lê o
          saldo JÁ incluindo a venda dele.

          Conta o que o cliente JA deve (titulos pendentes e parciais, de
          qualquer origem) mais o crediario desta venda. Limite zero
          significa "nao configurado" -- ver src/lib/crediario.ts.
        */
        if (totalCrediario > 0 && customerId) {
          const [cli] = await sql<{ credit_limit: string | number }>`
            select credit_limit from customers
             where id = ${customerId} and company_id = ${tenant.companyId}
             for update
          `;
          const [aberto] = await sql<{ v: string | number }>`
            select coalesce(sum(amount - received_amount), 0) as v
              from accounts_receivable
             where company_id = ${tenant.companyId} and customer_id = ${customerId}
               and deleted_at is null and status in ('pendente', 'parcial', 'vencido')
          `;
          /*
            A lista de status e a MESMA do `open_balance` que a ficha do
            cliente mostra (party.ts). Se divergisse, o lojista veria um
            numero na tela e o bloqueio usaria outro -- e a divergencia
            cairia pro lado errado: 'vencido' e derivado na leitura e nunca
            chega a ser gravado, mas deixa-lo de fora aqui daria MAIS
            credito a quem esta atrasado.
          */
          const check = checkCreditLimit({
            limite: num(cli?.credit_limit),
            emAberto: num(aberto?.v),
            novo: totalCrediario,
          });
          if (!check.ok) {
            // Quem nao tem sales.store (caixa, PDV) nao ve quanto o cliente deve.
            throw new Error(
              can(tenant.role, "sales.store")
                ? check.motivo
                : "Cliente sem limite de crédito para esta venda. Chame o gerente.",
            );
          }
        }
        const number = await nextNumber(sql, tenant.companyId, "sale");
        // print_header/print_footer/receipt_message gravados na própria
        // venda, mesmo motivo do `document` (migration 0021): sem isto, um
        // comprovante reimpresso meses depois (Vendas -> ver venda antiga)
        // mostrava o texto ATUAL de Configurações -- endereço, mensagem
        // promocional, política de troca -- em vez do que o cliente recebeu
        // de verdade na hora da compra. `document`/itens/pagamentos já eram
        // o retrato da venda; só este texto ficava "vivo".
        const [sale] = await sql<{ id: number }>`
          insert into sales (
            company_id, store_id, number, customer_id, seller_id, user_id, status, notes,
            subtotal, discount, total, cost_total, document, idempotency_key,
            print_header, print_footer, receipt_message
          ) values (
            ${tenant.companyId}, ${data.storeId}, ${number}, ${customerId}, ${data.sellerId ?? null},
            ${tenant.userId}, 'finalizada', ${data.notes ?? null}, ${subtotal}, ${headerDisc}, ${total}, ${costTotal},
            ${customerDocument}, ${data.idempotencyKey ?? null},
            ${settings?.print_header ?? null}, ${settings?.print_footer ?? null}, ${settings?.receipt_message ?? null}
          ) returning id
        `;
        const saleId = sale!.id;

        for (const line of lines) {
          await sql`
            insert into sale_items (
              company_id, sale_id, variant_id, product_id, description, quantity, unit_price, discount, total, cost
            ) values (
              ${tenant.companyId}, ${saleId}, ${line.variantId}, ${line.productId}, ${line.description},
              ${line.quantity}, ${line.unitPrice}, ${line.discount}, ${line.total}, ${line.cost}
            )
          `;
          await applyStockChange(sql, {
            companyId: tenant.companyId,
            storeId: data.storeId,
            variantId: line.variantId,
            delta: -line.quantity,
            type: "venda",
            userId: tenant.userId,
            referenceType: "sale",
            referenceId: saleId,
            allowNegative: allowNeg,
          });
        }

        const reg = regOpen;

        for (const pay of pagamentos) {
          const received = pay.received;
          const change = pay.method === "dinheiro" ? Math.max(0, received - pay.amount) : 0;

          // Cartao: a loja nao recebe o bruto, e nao recebe hoje. O liquido e a
          // data de cada parcela sao calculados AQUI, no servidor, e nao vem do
          // cliente -- pelo mesmo motivo que o desconto e o esperado do caixa
          // nao vem: sao numeros que mudam quanto a loja tem a receber.
          const liquidacao = isCardMethod(pay.method)
            ? (() => {
                const taxa = resolveCardRate(
                  taxasCartao,
                  pay.method as CardMethod,
                  pay.brand,
                  pay.installments,
                );
                return splitCardSettlement({
                  gross: pay.amount,
                  feePct: taxa.feePct,
                  settlementDays: taxa.settlementDays,
                  installments: pay.installments,
                  soldAt: new Date(),
                });
              })()
            : null;

          const [payRow] = await sql<{ id: number }>`
            insert into payments (
              company_id, sale_id, method, amount, received, change_amount, installments, brand,
              fee_amount, net_amount, nsu
            )
            values (
              ${tenant.companyId}, ${saleId}, ${pay.method}, ${pay.amount}, ${received}, ${change},
              ${pay.installments}, ${pay.brand},
              ${liquidacao?.fee ?? 0}, ${liquidacao?.net ?? pay.amount}, ${pay.nsu}
            ) returning id
          `;
          const paymentId = payRow!.id;

          if (liquidacao) {
            for (const parcela of liquidacao.installments) {
              const descricao =
                liquidacao.installments.length > 1
                  ? `Cartão ${pay.brand} ${parcela.number}/${liquidacao.installments.length} — venda nº ${number}`
                  : `Cartão ${pay.brand} — venda nº ${number}`;
              await sql`
                insert into accounts_receivable (
                  company_id, store_id, customer_id, sale_id, payment_id, origin,
                  description, due_date, amount, status, user_id
                ) values (
                  ${tenant.companyId}, ${data.storeId}, null, ${saleId}, ${paymentId}, 'cartao',
                  ${descricao}, ${parcela.dueDate}, ${parcela.amount}, 'pendente', ${tenant.userId}
                )
              `;
            }
          }

          if (pay.method === "crediario") {
            if (!customerId) throw new Error("Crediário exige cliente identificado.");
            /*
              Uma linha por PARCELA, nao um titulo unico em 30 dias.

              Crediario de loja e "3x", "5x sem juros", e o carne do cliente tem
              uma linha por mes. Com um titulo so, o financeiro mostrava um
              valor gordo numa data que nunca foi a combinada, e a cobranca mes
              a mes voltava pro caderno.
            */
            const parcelas = splitCrediario(pay.amount, pay.installments, new Date());
            for (const parcela of parcelas) {
              const descricao =
                parcelas.length > 1
                  ? `Crediário ${parcela.number}/${parcelas.length} — venda nº ${number}`
                  : `Crediário venda nº ${number}`;
              await sql`
                insert into accounts_receivable (
                  company_id, store_id, customer_id, sale_id, payment_id, origin,
                  description, due_date, amount, status, user_id
                ) values (
                  ${tenant.companyId}, ${data.storeId}, ${customerId}, ${saleId}, ${paymentId}, 'crediario',
                  ${descricao}, ${parcela.dueDate}, ${parcela.amount}, 'pendente', ${tenant.userId}
                )
              `;
            }
          }
          if (reg) {
            await sql`
              insert into cash_movements (
                company_id, store_id, register_id, user_id, type, method, amount, description, sale_id
              ) values (
                ${tenant.companyId}, ${data.storeId}, ${reg.id}, ${tenant.userId}, 'venda', ${pay.method}, ${pay.amount},
                ${"Venda nº " + number}, ${saleId}
              )
            `;
          }
        }

        let commission: {
          amount: number;
          percent: number;
          note: string;
          lines: { productName: string; amount: number; percent: number; ruleName: string }[];
          volumeNote: string;
          bonusNote: string;
          net?: number;
          tax?: {
            net: number;
            totalTax: number;
            inss: number;
            irrf: number;
            iss: number;
            other: number;
            note: string;
            regime: string;
          };
        } | null = null;
        if (data.sellerId) {
          const [seller] = await sql<{ commission_pct: string | number; name: string }>`
            select commission_pct, name from sellers where id = ${data.sellerId} and company_id = ${tenant.companyId}
          `;
          const pct = num(seller?.commission_pct ?? 0);
          const primaryPay = data.payments.reduce(
            (best, p) => (num(p.amount) > num(best.amount) ? p : best),
            data.payments[0] ?? { method: "", amount: 0 },
          );
          const rules = await loadCommissionRules(sql, tenant.companyId);
          const monthRevenue = await sellerMonthRevenue(
            sql,
            tenant.companyId,
            data.sellerId,
            saleId,
          );
          const targets = await loadSellerTargetBonuses(sql, tenant.companyId, data.sellerId, {
            storeId: data.storeId,
            excludeSaleId: saleId,
          });
          const result = computeCommission({
            sellerId: data.sellerId,
            sellerPercent: pct,
            sellerName: seller?.name ?? "vendedor",
            paymentMethod: primaryPay?.method ?? null,
            headerDiscount: headerDisc,
            monthRevenue,
            rules,
            items: lines.map((l) => ({
              productId: l.productId,
              productName: l.description,
              categoryId: l.categoryId,
              parentCategoryId: l.parentCategoryId,
              quantity: l.quantity,
              total: l.total,
              costTotal: Number((l.cost * l.quantity).toFixed(2)),
              discount: l.discount,
            })),
            targets,
          });
          if (result.amount > 0.009) {
            const tax = await taxForSeller(sql, tenant.companyId, data.sellerId, result.amount, {
              excludeSaleId: saleId,
            });
            const cols = taxInsert(tax);
            await sql`
              insert into commissions (
                company_id, seller_id, sale_id, amount, percent, status, rule_id, note, breakdown,
                net_amount, tax_inss, tax_irrf, tax_iss, tax_other, tax_breakdown
              )
              values (
                ${tenant.companyId}, ${data.sellerId}, ${saleId}, ${result.amount}, ${result.percent},
                'pendente', ${result.ruleId}, ${result.note}, ${JSON.stringify(result.lines)}::jsonb,
                ${cols.net}, ${cols.inss}, ${cols.irrf}, ${cols.iss}, ${cols.other}, ${cols.json}::jsonb
              )
            `;
            commission = {
              amount: result.amount,
              percent: result.percent,
              note: result.note,
              lines: result.lines.map((l) => ({
                productName: l.productName,
                amount: l.amount,
                percent: l.percent,
                ruleName: l.ruleName,
              })),
              volumeNote: result.volumeNote,
              bonusNote: result.bonusNote,
              net: tax.net,
              tax: {
                net: tax.net,
                totalTax: tax.totalTax,
                inss: tax.inss,
                irrf: tax.irrf,
                iss: tax.iss,
                other: tax.other,
                note: tax.note,
                regime: tax.regime,
              },
            };
          }
        }

        if (headerDisc > 0) {
          await audit(sql, tenant, "discount", "sale", saleId, null, { headerDisc, discPct });
        }
        await audit(sql, tenant, "create", "sale", saleId, null, { number, total });

        return { number, saleId, commission };
      });
      const { number, saleId, commission } = gravado;

      let sellerName: string | null = null;
      if (data.sellerId) {
        const [s] = await sql<{
          name: string;
        }>`select name from sellers where id = ${data.sellerId}`;
        sellerName = s?.name ?? null;
      }
      const [store] = await sql<{
        name: string;
      }>`select name from stores where id = ${data.storeId}`;
      // O PDV emite a NFC-e sozinho logo depois, se estiver ligada. A emissao
      // fica FORA desta requisicao: rede do provedor fiscal nao segura venda.
      const nfce = await nfceAutomatica(sql, tenant.companyId);

      return {
        id: saleId,
        number,
        total,
        subtotal,
        discount: headerDisc,
        soldAt: new Date().toISOString(),
        storeName: store?.name ?? null,
        customerName,
        customerDocument,
        sellerName,
        notes: data.notes ?? null,
        items: lines.map((l) => ({
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discount: l.discount,
          total: l.total,
        })),
        // O que foi GRAVADO (validado), nao o que o cliente mandou -- e com
        // recebido/troco/parcelas, que o comprovante precisa mostrar.
        payments: pagamentos.map((p) => ({
          method: p.method,
          amount: p.amount,
          received: p.received,
          change: p.method === "dinheiro" ? Math.max(0, p.received - p.amount) : 0,
          installments: p.installments,
        })),
        commission,
        nfce,
        // Mesmo retrato que acabou de ser gravado na venda (linha ~665) --
        // "ver ultima venda" no PDV usa isto direto, sem reconsultar o
        // servidor, entao precisa ser o congelado, nao o live.
        print_header: settings?.print_header ?? null,
        print_footer: settings?.print_footer ?? null,
        receipt_message: settings?.receipt_message ?? null,
      };
    } catch (err) {
      /*
        Corrida rara: duas requisicoes com a MESMA idempotencyKey entram quase
        juntas (duplo clique que escapou do acaoEmCurso do cliente, duas abas).
        A segunda bate no indice unico de sales_idempotency_key_uidx so DEPOIS
        que a primeira ja comitou -- a venda dela ja existe, entao devolve o
        mesmo comprovante em vez de propagar o erro de unicidade.
      */
      const code = (err as { code?: string } | null)?.code;
      if (code === "23505" && data.idempotencyKey) {
        const [existing] = await sql<{ id: number }>`
          select id from sales where company_id = ${tenant.companyId} and idempotency_key = ${data.idempotencyKey}
        `;
        if (existing) return buildCheckoutReceipt(sql, tenant, existing.id);
      }
      throw err;
    }
  });

const SALE_SORT_COLUMNS = {
  number: "s.number",
  date: "s.sold_at",
  customer: "c.name",
  total: "s.total",
  status: "s.status",
} as const;
const SALE_SORT_KEYS = Object.keys(SALE_SORT_COLUMNS) as (keyof typeof SALE_SORT_COLUMNS)[];

export const listSalesFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      storeId?: number;
      sellerId?: number;
      from?: string;
      to?: string;
      q?: string;
      status?: string;
      sort?: string;
      dir?: string;
      /** Padrão 100, máximo 200. */
      limit?: number;
      offset?: number;
    }) => ({ ...d, page: parsePaging(d), order: parseSort(d, SALE_SORT_KEYS, "date", "desc") }),
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "sales.read");
    const storeId = scopeStore(tenant, data.storeId);
    // `s.cost_total` (selecionado abaixo) nunca aparece na tela de Vendas
    // hoje, mas o payload vai pro cliente do mesmo jeito -- mascarado logo
    // abaixo, mesmo corte do item 198 (Produtos) e de getSaleFn.
    const canSeeCost = can(tenant.role, "purchases.read");
    // Sem sales.store (caixa) so entram as vendas registradas por quem pede.
    // null desarma a clausula nos dois SELECTs abaixo.
    const onlyUserId = can(tenant.role, "sales.store") ? null : tenant.userId;
    // Antes: `limit 200` fixo e sem total -- a partir da 201a venda o historico
    // simplesmente nao mostrava as mais antigas (a nao ser que alguem filtrasse
    // por data), sem nenhum aviso de que havia mais.
    // `row_count`, nao `total`: a query ja seleciona `s.total` (o valor da
    // venda) -- duas colunas chamadas `total` faz a ultima (s.total) vencer
    // no objeto da linha, e o destructure abaixo ESVAZIA `total` de cada
    // item (tira o campo errado) em vez de so tirar a contagem de paginacao.
    // Reproduzido ao vivo: toda venda da lista aparecia "R$ 0,00",
    // independente do valor real gravado -- a mesma causa do item 78
    // (listPurchasesFn), que este arquivo nao tinha herdado ainda.
    const rows = await sql.query<Row>(
      `select count(*) over() as row_count,
              s.id, s.number, s.status, s.total, s.discount, s.sold_at, s.cost_total, s.document,
              c.name as customer_name, sl.name as seller_name, st.name as store_name
         from sales s
         left join customers c on c.id = s.customer_id
         left join sellers sl on sl.id = s.seller_id
         join stores st on st.id = s.store_id
        where s.company_id = $1 and s.deleted_at is null
          and ($2::int is null or s.store_id = $2)
          and ($3::int is null or s.seller_id = $3)
          and ($4::date is null or s.sold_at >= $4::date)
          and ($5::date is null or s.sold_at < ($5::date + interval '1 day'))
          and ($6::text is null or s.status = $6)
          and ($7::text is null or cast(s.number as text) = $7 or lower(c.name) like $8
               or to_tsvector('simple', coalesce(c.name,'')) @@ to_tsquery('simple', $9)
               or c.name ilike ('%' || $7 || '%'))
          and ($12::text is null or s.user_id = $12)
        -- Numero digitado exato vem primeiro, sempre: a devolucao localiza a
        -- venda por numero e so aceita o match exato, entao ele nao pode
        -- ficar atras de vendas de clientes cujo nome casa com o mesmo
        -- texto -- nem atras da ordenacao escolhida pelo usuario (so afeta
        -- QUAL linha sobe ao topo numa busca, nunca a ordem das demais).
        -- s.id no fim desempata ordenacao com valor repetido (duas vendas
        -- no mesmo dia/total), mesma direcao da coluna escolhida.
        order by coalesce(cast(s.number as text) = $7, false) desc,
                 ${SALE_SORT_COLUMNS[data.order.sort]} ${data.order.dir}, s.id ${data.order.dir}
        limit $10 offset $11`,
      [
        tenant.companyId,
        storeId,
        data.sellerId ?? null,
        data.from ?? null,
        data.to ?? null,
        data.status ?? null,
        data.q?.trim() || null,
        data.q?.trim() ? prefixLike(data.q) : null,
        data.q?.trim() ? ftsPrefix(data.q) : "__none__:*",
        data.page.limit,
        data.page.offset,
        onlyUserId,
      ],
    );
    const total = rows.length ? num(rows[0]!.row_count) : 0;
    // KPIs do período independentes da paginação -- mesmo motivo do
    // overdueTotal em listPayablesFn/listReceivablesFn: a tela de Vendas
    // não tinha nenhum indicador, só a tabela crua (achado revisando a
    // tela com o usuário). Mesmos filtros da busca principal (loja,
    // vendedor, período, termo) só que sem `status` -- aqui já se quer os
    // dois números (finalizada e cancelada) em vez de filtrar por um.
    //
    // `status in ('finalizada','devolvida_parcial')` + RETURN_BY_SALE, não
    // só `status = 'finalizada'` com `s.total` cru: pedido do usuário pra
    // conferir se os indicadores batiam com o Dashboard revelou que essa
    // versão ignorava devolução parcial por completo (a venda inteira
    // sumia do faturamento, não só a peça devolvida) -- exatamente o bug
    // que o comentário do RETURN_BY_SALE em insight.ts já documentava.
    const [kpiRow] = await sql.query<{
      revenue: string;
      sales_count: number;
      cancelled_count: number;
    }>(
      `select coalesce(sum(s.total - coalesce(ret.returned_revenue,0)) filter (where s.status in ('finalizada','devolvida_parcial')), 0) as revenue,
              count(*) filter (where s.status in ('finalizada','devolvida_parcial'))::int as sales_count,
              count(*) filter (where s.status = 'cancelada')::int as cancelled_count
         from sales s
         left join customers c on c.id = s.customer_id
         ${RETURN_BY_SALE}
        where s.company_id = $1 and s.deleted_at is null
          and ($2::int is null or s.store_id = $2)
          and ($3::int is null or s.seller_id = $3)
          and ($4::date is null or s.sold_at >= $4::date)
          and ($5::date is null or s.sold_at < ($5::date + interval '1 day'))
          and ($6::text is null or cast(s.number as text) = $6 or lower(c.name) like $7
               or to_tsvector('simple', coalesce(c.name,'')) @@ to_tsquery('simple', $8)
               or c.name ilike ('%' || $6 || '%'))
          and ($9::text is null or s.user_id = $9)`,
      [
        tenant.companyId,
        storeId,
        data.sellerId ?? null,
        data.from ?? null,
        data.to ?? null,
        data.q?.trim() || null,
        data.q?.trim() ? prefixLike(data.q) : null,
        data.q?.trim() ? ftsPrefix(data.q) : "__none__:*",
        onlyUserId,
      ],
    );
    const salesCount = num(kpiRow?.sales_count ?? 0);
    const revenue = num(kpiRow?.revenue ?? 0);
    const kpis = {
      revenue,
      salesCount,
      avgTicket: salesCount ? revenue / salesCount : 0,
      cancelledCount: num(kpiRow?.cancelled_count ?? 0),
    };
    const items = rows.map(({ row_count: _rc, ...r }) => (canSeeCost ? r : { ...r, cost_total: 0 }));
    return { items: dump(items), total, kpis };
  });

export const getSaleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id: number }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "sales.read");
    const [sale] = await sql.query<Row>(
      `select s.*, c.name as customer_name, sl.name as seller_name, st.name as store_name
         from sales s
         left join customers c on c.id = s.customer_id
         left join sellers sl on sl.id = s.seller_id
         join stores st on st.id = s.store_id
        where s.id = $1 and s.company_id = $2`,
      [data.id, tenant.companyId],
    );
    if (!sale) throw new Error("Venda não encontrada.");
    // Caixa (sem sales.store) so abre venda que ele mesmo registrou. Mesma
    // mensagem de "nao existe": nao confirma que o numero pertence a outro.
    if (!can(tenant.role, "sales.store") && sale.user_id !== tenant.userId) {
      throw new Error("Venda não encontrada.");
    }
    assertRecordStore(tenant, sale.store_id as number);
    // Mesmo corte de listSellersFn/retentionGuideFn/listCommissionsFn: quem
    // so tem sales.read (vendedor, financeiro) pode abrir QUALQUER
    // venda da empresa, nao so a propria -- e o detalhamento de IRRF/ISS/
    // liquido e o mesmo dado de folha que essas correcoes ja escondem. O
    // valor bruto da comissao (amount/percent) continua visivel: e a mesma
    // informacao de performance que o ranking do Dashboard ja mostra pra
    // qualquer um com dashboard.store.
    const podeVerFolha = can(tenant.role, "sellers.write");
    // `sale` (abaixo) e o `s.*` cru da query -- inclui `cost_total`, que a
    // tela de Vendas nunca renderiza hoje, mas o payload da função vai pro
    // cliente do mesmo jeito (visível inspecionando a rede). Mesmo corte de
    // custo do item 198 (Produtos): zera pra quem não tem purchases.read,
    // antes que um dia alguém renderize esse campo sem perceber que
    // precisava mascarar.
    const canSeeCost = can(tenant.role, "purchases.read");
    if (!canSeeCost) sale.cost_total = 0;
    const items = await sql<Row>`select * from sale_items where sale_id = ${data.id} order by id`;
    const payments = await sql<Row>`select * from payments where sale_id = ${data.id}`;
    const returned = await sql<{
      sale_item_id: number;
      qty: string | number;
      amount: string | number;
    }>`
      select ri.sale_item_id, coalesce(sum(ri.quantity),0) as qty,
             coalesce(sum(ri.amount),0) as amount
        from return_items ri
        join returns r on r.id = ri.return_id
       where r.sale_id = ${data.id}
       group by ri.sale_item_id
    `;
    const retMap: Record<number, number> = {};
    const retAmount: Record<number, number> = {};
    for (const r of returned) {
      retMap[num(r.sale_item_id)] = num(r.qty);
      retAmount[num(r.sale_item_id)] = num(r.amount);
    }
    const liquido = netItemTotals(
      items.map((i) => ({ id: num(i.id), total: num(i.total) })),
      num(sale.discount),
    );
    /*
      O que cancelar ou devolver esta venda tira da gaveta, pra tela avisar do
      caixa fechado ANTES de a pessoa escrever o motivo. `null` = nada a tirar,
      ou papel que nao faz nenhum dos dois. Quem barra e o caixaDoEstorno.
    */
    const estorna = can(tenant.role, "pdv.cancel") || can(tenant.role, "returns.write");
    const cashRefund =
      estorna && payments.some((p) => p.method === "dinheiro")
        ? await sql.transaction(async (tx) => {
            const inSale = await dinheiroAindaNaVenda(tx, tenant.companyId, num(sale.id));
            const openReceivable = faltaReceber(
              await titulosAbertos(tx, tenant.companyId, num(sale.id)),
            );
            const [aberto] = await tx`
              select 1 from cash_registers
               where store_id = ${num(sale.store_id)} and company_id = ${tenant.companyId}
                 and status = 'open'
               limit 1
            `;
            return { inSale, openReceivable, registerOpen: aberto != null };
          })
        : null;
    const [comm] = await sql.query<Row>(
      `select c.amount, c.percent, c.status, c.note, c.breakdown, cr.name as rule_name,
              c.net_amount, c.tax_inss, c.tax_irrf, c.tax_iss, c.tax_other, c.tax_breakdown
         from commissions c
         left join commission_rules cr on cr.id = c.rule_id
        where c.sale_id = $1 and c.company_id = $2
        order by c.id desc limit 1`,
      [data.id, tenant.companyId],
    );
    return dump({
      sale,
      items: items.map((i) => ({
        id: num(i.id),
        variant_id: num(i.variant_id),
        product_id: num(i.product_id),
        description: String(i.description ?? ""),
        quantity: num(i.quantity),
        unit_price: num(i.unit_price),
        discount: num(i.discount),
        total: num(i.total),
        remaining_qty: num(i.quantity) - (retMap[num(i.id)] ?? 0),
        // Pra tela de Devolucoes mostrar o MESMO valor que o servidor vai gravar.
        net_total: liquido.get(num(i.id)) ?? num(i.total),
        returned_amount: retAmount[num(i.id)] ?? 0,
      })),
      payments,
      cashRefund,
      commission: comm
        ? {
            amount: num(comm.amount),
            percent: num(comm.percent),
            status: String(comm.status ?? "pendente"),
            note: comm.note == null ? null : String(comm.note),
            ruleName: comm.rule_name == null ? null : String(comm.rule_name),
            lines: parseBreakdown(comm.breakdown),
            net: podeVerFolha
              ? comm.net_amount == null
                ? num(comm.amount)
                : num(comm.net_amount)
              : null,
            taxInss: podeVerFolha ? num(comm.tax_inss) : 0,
            taxIrrf: podeVerFolha ? num(comm.tax_irrf) : 0,
            taxIss: podeVerFolha ? num(comm.tax_iss) : 0,
            taxOther: podeVerFolha ? num(comm.tax_other) : 0,
            taxBreakdown: podeVerFolha ? (comm.tax_breakdown ?? null) : null,
          }
        : null,
    });
  });

export const cancelSaleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id: number; reason: string }) => ({
    ...d,
    // Sem isto o motivo ia cru pro banco, pra nota de estoque e pra
    // notificacao de outros usuarios -- sem limite de tamanho nem remocao
    // de caractere de controle, ao contrario de todo outro campo de texto
    // livre da base (ex. savePayableFn.description).
    reason: requireLine(d.reason, "Motivo do cancelamento", 300),
  }))
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "pdv.cancel");

    /*
      Tudo numa transacao so.

      Cancelar uma venda sao SETE escritas: devolve N itens ao estoque,
      marca a venda, cancela recebivel e comissao, lanca a movimentacao de
      caixa, notifica e audita. Sem transacao, uma falha no meio deixava o
      pior estado possivel -- estoque JA devolvido a prateleira com a venda
      ainda 'finalizada'. A peca volta a ser vendavel e continua contada
      como vendida: o estoque passa a mentir pros dois lados de uma vez, e
      ninguem tem como saber que aconteceu.

      `for update` na venda antes de qualquer escrita: dois cancelamentos
      simultaneos (duplo clique, duas abas) passavam os dois pela checagem
      de status e devolviam o estoque DUAS vezes, criando peca do nada. O
      segundo agora espera o primeiro terminar e encontra 'cancelada'.
    */
    await sql.transaction(async (tx) => {
      const [sale] = await tx<{ id: number; status: string; store_id: number; number: number }>`
        select id, status, store_id, number from sales
         where id = ${data.id} and company_id = ${tenant.companyId}
         for update
      `;
      if (!sale) throw new Error("Venda não encontrada.");
      assertRecordStore(tenant, sale.store_id);
      if (sale.status === "cancelada") throw new Error("Venda já cancelada.");
      // So a tela ja barrava isto (botao so aparece com status 'finalizada'),
      // e validacao de tela nao vale pra quem chama o servidor direto -- mesmo
      // principio do cashMoveFn. Sem a checagem aqui, cancelar uma venda que ja
      // teve devolucao parcial devolvia ao estoque a quantidade ORIGINAL de
      // cada item (abaixo, direto de sale_items), sem descontar o que o
      // return_items ja tinha creditado de volta: a peca ja devolvida voltava
      // a contar DUAS vezes, estoque fantasma. Confirmado com transacao
      // revertida antes deste fix.
      if (sale.status !== "finalizada") {
        throw new Error(
          "Venda com devolução não pode ser cancelada. Use Devoluções para o restante.",
        );
      }

      const items = await tx<{ variant_id: number; quantity: string | number }>`
        select variant_id, quantity from sale_items where sale_id = ${sale.id}
      `;
      for (const item of items) {
        await applyStockChange(tx, {
          companyId: tenant.companyId,
          storeId: sale.store_id,
          variantId: item.variant_id,
          delta: num(item.quantity),
          type: "devolucao",
          userId: tenant.userId,
          note: data.reason,
          referenceType: "sale",
          referenceId: sale.id,
          allowNegative: true,
        });
      }
      await tx`
        update sales set status = 'cancelada', cancelled_at = now(), cancel_reason = ${data.reason}
        where id = ${sale.id}
      `;
      await tx`
        update accounts_receivable set status = 'cancelado'
        where sale_id = ${sale.id} and company_id = ${tenant.companyId} and status in ('pendente','parcial')
      `;
      await tx`
        update commissions set status = 'cancelado'
         where sale_id = ${sale.id} and company_id = ${tenant.companyId} and status = 'pendente'
      `;
      /*
        O dinheiro da venda volta pro cliente -- sai da gaveta. Antes o
        lancamento ia com valor 0: o esperado do fechamento continuava
        contando a venda cancelada, e a diferenca aparecia como FALTA do
        operador. Desconta o que ja voltou em devolucao parcial.
      */
      const estorno = await dinheiroAindaNaVenda(tx, tenant.companyId, sale.id);
      const caixaId = await caixaDoEstorno(tx, {
        companyId: tenant.companyId,
        storeId: sale.store_id,
        valor: estorno,
        acao: "cancelar esta venda",
      });
      if (caixaId != null) {
        await tx`
          insert into cash_movements (company_id, store_id, register_id, user_id, type, method, amount, description, sale_id)
          values (${tenant.companyId}, ${sale.store_id}, ${caixaId}, ${tenant.userId}, 'cancelamento',
                  ${estorno > 0.009 ? "dinheiro" : null}, ${estorno}, ${"Cancelamento venda nº " + sale.number}, ${sale.id})
        `;
      }
      await tx`
        insert into notifications (company_id, store_id, kind, title, body, href)
        values (${tenant.companyId}, ${sale.store_id}, 'venda', ${"Venda nº " + sale.number + " cancelada"}, ${data.reason}, ${"/app/vendas?id=" + sale.id})
      `;

      /*
        A nota fiscal fica de fora do cancelamento automatico.

        A justificativa do SEFAZ precisa de 15 caracteres e vai permanente;
        o motivo comercial ("desistiu") nao serve, e esticar texto pra
        alcancar o minimo produziria justificativa vazia de conteudo. Pedir
        os dois no mesmo dialogo destrutivo e mais jeito de errar. Entao
        fica a PENDENCIA, e cancelar a nota e um ato proprio -- que o sino
        cobra ate acontecer.

        Nenhuma chamada de rede aqui dentro, de proposito: uma transacao
        aberta esperando o SEFAZ segura locks da tabela de vendas pelo
        tempo que a rede quiser.
      */
      const [nota] = await tx<Row>`
        select nfce_status, nfce_authorized_at from sales
         where id = ${sale.id} and company_id = ${tenant.companyId}
      `;
      let pendencia: string | null = null;
      if (nota != null && String(nota.nfce_status) === "autorizado") {
        const janela = cancelWindow(
          nota.nfce_authorized_at == null ? null : String(nota.nfce_authorized_at),
        );
        pendencia = pendenciaText(janela.provavelmenteExpirado ? "fora_do_prazo" : "cancelar_nota");
        await marcarPendenciaFiscal(tx, tenant.companyId, sale.id, pendencia);
      }
      await audit(
        tx,
        tenant,
        "cancel",
        "sale",
        sale.id,
        { status: sale.status },
        {
          reason: data.reason,
          pendenciaFiscal: pendencia,
        },
      );
    });
    return { ok: true };
  });

export const createReturnFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      saleId: number;
      kind: "total" | "parcial" | "troca";
      reason: string;
      // Sem `amount`: o valor e calculado no servidor a partir da venda
      // original. Aceitar o campo e ignora-lo faria parecer que ele importa.
      // Sem variantId: a variante sai do item da venda original. Vinda do
      // cliente, devolvia-se o item barato creditando estoque de outro.
      items: { saleItemId: number; quantity: number }[];
    }) => ({
      ...d,
      // Mesmo motivo do cancelSaleFn: ia cru pro banco e pra notificacao
      // de outros usuarios, sem limite nem remocao de caractere de controle.
      reason: requireLine(d.reason, "Motivo da devolução", 300),
    }),
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "returns.write");
    if (!data.items.length) throw new Error("Informe os itens a devolver.");
    /*
      Devolucao inteira numa transacao: cabecalho, itens, volta do estoque,
      estorno da comissao, devolucao em dinheiro no caixa e a notificacao.

      Solto, um erro no meio deixava a devolucao registrada com o estoque
      de parte dos itens de volta e o dinheiro NAO estornado -- ou o
      contrario. E o tipo de meia-operacao que so aparece na conferencia do
      fim do dia, quando ninguem mais lembra do que aconteceu no balcao.

      A conferencia do saldo devolvivel tambem mora aqui dentro, depois do
      `for update` na venda. Lida fora, duas devolucoes simultaneas (duas
      abas, reenvio da rede) viam o mesmo saldo, passavam as duas e
      devolviam a peca duas vezes -- estoque e dinheiro do caixa em dobro.
      O lock tambem serializa com o cancelamento, que trava a mesma linha.
    */
    const ret = await sql.transaction(async (sql) => {
      const [sale] = await sql<{
        id: number;
        store_id: number;
        status: string;
        number: number;
        discount: string | number;
      }>`
        select id, store_id, status, number, discount from sales
         where id = ${data.saleId} and company_id = ${tenant.companyId}
         for update
      `;
      if (!sale) throw new Error("Venda não encontrada.");
      assertRecordStore(tenant, sale.store_id);
      if (sale.status === "cancelada") throw new Error("Venda cancelada não aceita devolução.");
      const original = await sql<{
        id: number;
        variant_id: number;
        quantity: string | number;
        total: string | number;
      }>`
        select id, variant_id, quantity, total from sale_items where sale_id = ${sale.id} order by id
      `;
      const already = await sql<{
        sale_item_id: number;
        qty: string | number;
        amount: string | number;
      }>`
        select ri.sale_item_id, coalesce(sum(ri.quantity),0) as qty,
               coalesce(sum(ri.amount),0) as amount
          from return_items ri
          join returns r on r.id = ri.return_id
         where r.sale_id = ${sale.id}
         group by ri.sale_item_id
      `;
      const used: Record<number, number> = {};
      const jaDevolvido: Record<number, number> = {};
      for (const r of already) {
        used[num(r.sale_item_id)] = num(r.qty);
        jaDevolvido[num(r.sale_item_id)] = num(r.amount);
      }
      // O que o cliente PAGOU por item, com o desconto do fechamento repartido.
      const liquido = netItemTotals(
        original.map((o) => ({ id: o.id, total: num(o.total) })),
        num(sale.discount),
      );
      // O valor devolvido e calculado AQUI, a partir do que a venda cobrou --
      // nao e aceito do cliente. A quantidade ja era conferida (item pertence a
      // venda, respeita o saldo devolvivel), mas `amount` entrava cru: dava para
      // devolver 1 peca de R$ 10 registrando R$ 5.000 de credito. Nao ha
      // desembolso automatico, mas e por esse numero que a loja reembolsa e que
      // os relatorios de devolucao contam. O estorno de comissao, logo abaixo,
      // ja derivava o unitario da venda original -- aqui passa a fazer igual.
      const valorPorItem = new Map<number, number>();
      const varianteDoItem = new Map<number, number>();
      // Soma por item do pedido: o mesmo saleItemId repetido em duas linhas
      // passava a conferencia uma vez por linha.
      const pedido: Record<number, number> = {};
      for (const item of data.items) {
        // isFinite junto: NaN <= 0 e FALSE, entao NaN passava por esta guarda.
        if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
          throw new Error("Quantidade inválida.");
        }
        const orig = original.find((o) => o.id === item.saleItemId);
        if (!orig) throw new Error("Item não pertence a esta venda.");
        const qtdOriginal = num(orig.quantity);
        pedido[item.saleItemId] = (pedido[item.saleItemId] ?? 0) + item.quantity;
        const left = qtdOriginal - (used[item.saleItemId] ?? 0);
        if (pedido[item.saleItemId]! > left + 0.001) {
          throw new Error(`Quantidade acima do disponível para devolução (${left}).`);
        }
        valorPorItem.set(
          item.saleItemId,
          returnAmount({
            net: liquido.get(item.saleItemId) ?? 0,
            soldQty: qtdOriginal,
            returnedQty: used[item.saleItemId] ?? 0,
            returnedAmount: jaDevolvido[item.saleItemId] ?? 0,
            quantity: pedido[item.saleItemId]!,
          }),
        );
        varianteDoItem.set(item.saleItemId, num(orig.variant_id));
      }
      const total = Number([...valorPorItem.values()].reduce((a, v) => a + v, 0).toFixed(2));

      const [retorno] = await sql<{ id: number }>`
        insert into returns (company_id, store_id, sale_id, user_id, kind, reason, total)
        values (${tenant.companyId}, ${sale.store_id}, ${sale.id}, ${tenant.userId}, ${data.kind}, ${data.reason}, ${total})
        returning id
      `;
      for (const [saleItemId, quantidade] of Object.entries(pedido)) {
        const itemId = Number(saleItemId);
        const variantId = varianteDoItem.get(itemId)!;
        await sql`
          insert into return_items (company_id, return_id, sale_item_id, variant_id, quantity, amount)
          values (${tenant.companyId}, ${retorno!.id}, ${itemId}, ${variantId}, ${quantidade}, ${valorPorItem.get(itemId) ?? 0})
        `;
        await applyStockChange(sql, {
          companyId: tenant.companyId,
          storeId: sale.store_id,
          variantId,
          delta: quantidade,
          type: "devolucao",
          userId: tenant.userId,
          note: data.reason,
          referenceType: "return",
          referenceId: retorno!.id,
          allowNegative: true,
        });
      }
      const leftover = original.reduce((a, o) => {
        const back = data.items
          .filter((i) => i.saleItemId === o.id)
          .reduce((s, i) => s + i.quantity, 0);
        return a + Math.max(0, num(o.quantity) - (used[o.id] ?? 0) - back);
      }, 0);
      const kind = leftover <= 0.001 ? "total" : data.kind === "troca" ? "troca" : "parcial";
      if (kind !== data.kind) {
        await sql`update returns set kind = ${kind} where id = ${retorno!.id}`;
      }
      const newStatus = kind === "total" ? "devolvida" : "devolvida_parcial";
      await sql`update sales set status = ${newStatus} where id = ${sale.id}`;
      if (kind === "total") {
        await sql`
          update commissions set status = 'cancelado'
           where sale_id = ${sale.id} and company_id = ${tenant.companyId} and status = 'pendente'
        `;
      } else {
        /*
          Proporcao sobre o que restava ANTES desta devolucao, nao sobre a
          venda original: `pending.amount` ja vem reduzido pelas devolucoes
          anteriores. Com a venda original no denominador, a segunda parcial
          reduzia de novo o que a primeira tinha reduzido -- 4 pecas com
          R$ 20 de comissao, 2 devolvidas uma a uma, sobravam R$ 7,50 em vez
          de R$ 10.
        */
        const valorCom = (devolvidas: (id: number) => number) =>
          original.reduce((a, o) => {
            const qty = num(o.quantity);
            if (qty <= 0) return a;
            return a + Math.max(0, qty - devolvidas(o.id)) * (num(o.total) / qty);
          }, 0);
        const valorAntes = valorCom((id) => used[id] ?? 0);
        const valorDepois = valorCom((id) => (used[id] ?? 0) + (pedido[id] ?? 0));
        const [pending] = await sql<{
          id: number;
          amount: string | number;
          breakdown: unknown;
          seller_id: number;
        }>`
          select id, amount, breakdown, seller_id from commissions
           where sale_id = ${sale.id} and company_id = ${tenant.companyId} and status = 'pendente'
           limit 1
        `;
        if (pending && valorAntes > 0) {
          const ratio = valorDepois / valorAntes;
          const next = Number((num(pending.amount) * ratio).toFixed(2));
          if (next <= 0.009) {
            await sql`update commissions set status = 'cancelado' where id = ${pending.id}`;
          } else {
            const lines = parseBreakdown(pending.breakdown).map((l) => ({
              ...l,
              amount: Number((l.amount * ratio).toFixed(2)),
              base: Number((l.base * ratio).toFixed(2)),
            }));
            const tax = await taxForSeller(sql, tenant.companyId, pending.seller_id, next, {
              excludeSaleId: sale.id,
            });
            const cols = taxInsert(tax);
            await sql`
              update commissions
                 set amount = ${next},
                     breakdown = ${JSON.stringify(lines)}::jsonb,
                     net_amount = ${cols.net},
                     tax_inss = ${cols.inss},
                     tax_irrf = ${cols.irrf},
                     tax_iss = ${cols.iss},
                     tax_other = ${cols.other},
                     tax_breakdown = ${cols.json}::jsonb
               where id = ${pending.id}
            `;
          }
        }
      }

      /*
        TODAS as parcelas em aberto, nao so a primeira. Crediario e cartao
        parcelado gravam uma linha de accounts_receivable POR PARCELA
        (splitCrediario/liquidacao.installments no checkout) -- uma venda de
        3x tem 3 linhas. Pegar so uma (`limit 1`) e descontar o valor
        devolvido INTEIRO dela cortava o troco no zero da propria parcela: o
        resto do valor devolvido sumia, e as parcelas seguintes continuavam
        cobrando o preco cheio de peca que ja voltou pra loja -- cliente
        pagando por algo que devolveu.

        Abate em cascata, da parcela que vence primeiro pra ultima, ate o
        valor devolvido acabar: conserva o valor inteiro (nenhum centavo
        perdido nem duplicado) e da alivio imediato na proxima cobranca.
      */
      const arsAbertas = await titulosAbertos(sql, tenant.companyId, sale.id);
      let restanteDevolucao = total;
      for (const parcela of arsAbertas) {
        if (restanteDevolucao <= 0.009) break;
        const amt = num(parcela.amount);
        const received = num(parcela.received_amount);
        /*
          So abate o que ainda NAO foi pago (amt - received), nao o valor
          cheio da parcela. Cliente que ja tinha pago parte dela em dinheiro
          na Cobranca (settleReceivableFn) e depois devolve a peca: abater
          o valor cheio zerava a parcela (amount=0) mas deixava
          received_amount intacto -- um registro sem sentido (recebeu mais
          do que a parcela vale) que escondia o fato de a loja ter ficado
          com um dinheiro que já não corresponde a peca nenhuma. Aqui o
          restante nao abatido volta pro `restanteDevolucao` e ainda pode
          virar reembolso em dinheiro no passo seguinte (se a venda tambem
          teve pagamento em especie) -- mas se o valor ja recebido veio de
          um PIX ou cartao na propria Cobranca, este sistema nao tem como
          saber e o estorno dessa parte fica manual, com a loja.
        */
        const aindaDevido = Math.max(0, amt - received);
        const abate = Math.min(aindaDevido, restanteDevolucao);
        const nextAmt = Number((amt - abate).toFixed(2));
        restanteDevolucao = Number((restanteDevolucao - abate).toFixed(2));
        // 'vencido' e derivado na leitura (accountStatus, finance.ts) e
        // NUNCA deve ser gravado -- era exatamente isto que quebrava aqui:
        // comparar com `today` e gravar "vencido" direto na coluna. Isso
        // sumia a parcela de tres lugares que filtram so
        // pendente/parcial sem incluir vencido (sino de cobranca em
        // atraso, KPIs do Dashboard, conciliacao de cartao). O estado
        // certo pra gravar depende so de quanto ja foi recebido, igual
        // ao resto do arquivo: nada recebido = pendente, algo recebido
        // mas nao tudo = parcial.
        const status =
          nextAmt <= 0.009
            ? "cancelado"
            : received + 0.009 >= nextAmt
              ? "pago"
              : received > 0.009
                ? "parcial"
                : "pendente";
        await sql`
          update accounts_receivable set amount = ${nextAmt}, status = ${status}
          where id = ${parcela.id}
        `;
      }

      /*
        O que sobra do abatimento, nao `total`: o mesmo valor devolvido nao
        pode sair da loja duas vezes. Antes, o abatimento em cascata (acima)
        perdoava ate `total` em parcelas de crediario/cartao, e o reembolso
        em dinheiro TAMBEM usava `total` inteiro, sem descontar o que ja
        tinha sido perdoado -- uma venda de R$150 (R$100 dinheiro + R$50 em
        2x no crediario) com devolucao do item de R$50 perdoava as duas
        parcelas E devolvia R$50 em especie, entregando R$100 de valor por
        uma devolucao de R$50. Zero aqui significa que o crediario/cartao ja
        cobriu tudo, e nao deve sair mais nada da gaveta.
      */
      const cashRefund = cashRefundPart({
        total,
        openReceivable: faltaReceber(arsAbertas),
        cashInSale: await dinheiroAindaNaVenda(sql, tenant.companyId, sale.id),
      });
      if (cashRefund > 0.009) {
        const caixaId = await caixaDoEstorno(sql, {
          companyId: tenant.companyId,
          storeId: sale.store_id,
          valor: cashRefund,
          acao: "registrar esta devolução",
        });
        await sql`
          insert into cash_movements (company_id, store_id, register_id, user_id, type, method, amount, description, sale_id)
          values (${tenant.companyId}, ${sale.store_id}, ${caixaId}, ${tenant.userId}, 'devolucao', 'dinheiro', ${cashRefund}, ${"Devolução venda nº " + sale.number}, ${sale.id})
        `;
      }

      await sql`
        insert into notifications (company_id, store_id, kind, title, body, href)
        values (
          ${tenant.companyId}, ${sale.store_id}, 'venda',
          ${"Devolução na venda nº " + sale.number},
          ${data.reason},
          ${"/app/devolucoes"}
        )
      `;
      await audit(sql, tenant, "create", "return", retorno!.id, null, {
        saleId: sale.id,
        total,
        kind,
      });

      // `kind` e decidido dentro da transacao (total / parcial / troca).
      return { id: retorno!.id, kind, total, saleId: sale.id };
    });
    /*
      Devolução com nota autorizada não tem conserto único: total dentro
      do prazo se resolve cancelando a nota; parcial, não -- a venda
      aconteceu, só que menor, e cancelar apagaria uma operação que
      existiu. Fora do prazo, nenhuma das duas: só NF-e de devolução, que
      este sistema não emite. Em vez de escolher errado, escreve o que é.
    */
    const [nota] = await sql<Row>`
      select nfce_status, nfce_authorized_at from sales
       where id = ${ret.saleId} and company_id = ${tenant.companyId}
    `;
    let pendencia: string | null = null;
    if (nota != null && String(nota.nfce_status) === "autorizado") {
      const janela = cancelWindow(
        nota.nfce_authorized_at == null ? null : String(nota.nfce_authorized_at),
      );
      // ret.kind sai da transacao como string; o dominio so aceita os tres
      // valores do negocio -- reafirmar aqui evita um "troca" virar parcial
      // por acidente numa refatoracao futura.
      const tipo = ret.kind as "total" | "parcial" | "troca";
      pendencia = pendenciaText(pendenciaForReturn(tipo, janela.provavelmenteExpirado));
      await marcarPendenciaFiscal(sql, tenant.companyId, ret.saleId, pendencia);
    }
    return { id: ret.id, kind: ret.kind, total: ret.total, pendenciaFiscal: pendencia };
  });

const RETURN_SORT_COLUMNS = {
  date: "r.created_at",
  sale: "s.number",
  kind: "r.kind",
  total: "r.total",
} as const;
const RETURN_SORT_KEYS = Object.keys(RETURN_SORT_COLUMNS) as (keyof typeof RETURN_SORT_COLUMNS)[];

export const listReturnsFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { q?: string; sort?: string; dir?: string; limit?: number; offset?: number }) => ({
    ...d,
    page: parsePaging(d),
    order: parseSort(d, RETURN_SORT_KEYS, "date", "desc"),
  }))
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "returns.write");
    const termo = data.q?.trim();
    // `limit 100` fixo, sem busca nem contagem -- achado numa auditoria de
    // UX (ver HANDOFF, item 128), mesma classe do item 63/77. Busca por
    // numero da venda OU motivo da devolucao.
    const rows = await sql.query<Row>(
      `select count(*) over() as row_count, r.*, s.number as sale_number
         from returns r
         join sales s on s.id = r.sale_id
        where r.company_id = $1
          and ($2::text is null or s.number::text ilike $2 or r.reason ilike $2)
          and ($5::int is null or r.store_id = $5)
        order by ${RETURN_SORT_COLUMNS[data.order.sort]} ${data.order.dir}, r.id ${data.order.dir}
        limit $3 offset $4`,
      [
        tenant.companyId,
        termo ? `%${termo}%` : null,
        data.page.limit,
        data.page.offset,
        boundStoreId(tenant),
      ],
    );
    const total = rows.length ? num(rows[0]!.row_count) : 0;
    const items = rows.map((r) => {
      const { row_count: _rc, ...rest } = r;
      return rest;
    });
    // KPIs do filtro atual (mesma busca, sem paginação) -- mesma lacuna
    // das outras telas, achada revisando com o usuário.
    const [kpiRow] = await sql.query<Row>(
      `select count(*)::int as return_count,
              coalesce(sum(r.total), 0) as refund_value,
              count(*) filter (where r.kind = 'total')::int as full_count,
              count(*) filter (where r.kind = 'parcial')::int as partial_count,
              count(*) filter (where r.kind = 'troca')::int as exchange_count
         from returns r
         join sales s on s.id = r.sale_id
        where r.company_id = $1
          and ($2::text is null or s.number::text ilike $2 or r.reason ilike $2)
          and ($3::int is null or r.store_id = $3)`,
      [tenant.companyId, termo ? `%${termo}%` : null, boundStoreId(tenant)],
    );
    const kpis = {
      returnCount: num(kpiRow?.return_count ?? 0),
      refundValue: num(kpiRow?.refund_value ?? 0),
      fullCount: num(kpiRow?.full_count ?? 0),
      partialCount: num(kpiRow?.partial_count ?? 0),
      exchangeCount: num(kpiRow?.exchange_count ?? 0),
    };
    return { items: dump(items), total, kpis };
  });

export type HeldPayload = {
  cart: LineHold[];
  headerDisc: number;
  customerId: number | null;
  sellerId: number | null;
  notes: string;
};

type LineHold = {
  variantId: number;
  qty: number;
  lineDiscount: number;
  override?: number;
  promoName?: string | null;
  productId: number;
  name: string;
  label: string;
  sku: string | null;
  barcode: string | null;
  color: string | null;
  size: string | null;
  model: string | null;
  price: number;
  listPrice: number;
  cost: number;
  unit: string;
  stock: number;
  imageUrl: string | null;
};

export const holdSaleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      storeId: number;
      customerId?: number | null;
      sellerId?: number | null;
      notes?: string;
      discount?: number;
      payloadJson: string;
    }) => d,
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "pdv.sell");
    await assertStore(sql, tenant, data.storeId);
    await assertOwned(sql, tenant.companyId, "customers", data.customerId);
    await assertOwned(sql, tenant.companyId, "sellers", data.sellerId);
    let parsed: HeldPayload;
    try {
      parsed = JSON.parse(data.payloadJson) as HeldPayload;
    } catch {
      throw new Error("Carrinho inválido.");
    }
    if (!parsed.cart?.length) throw new Error("Não há itens para guardar.");
    const [row] = await sql<{ id: number }>`
      insert into held_sales (
        company_id, store_id, user_id, customer_id, seller_id, notes, discount, payload
      ) values (
        ${tenant.companyId}, ${data.storeId}, ${tenant.userId}, ${data.customerId ?? null},
        ${data.sellerId ?? null}, ${data.notes ?? null}, ${data.discount ?? 0}, ${data.payloadJson}
      )
      returning id
    `;
    return { id: row!.id };
  });

export const listHeldFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { storeId: number; limit?: number }) => ({
    ...d,
    // `limit 40` sem contagem nem paginação era um teto silencioso (mesma
    // classe de bug já corrigida em listSalesFn/listProductsFn, ver item
    // 63/91 do HANDOFF): como a ordem é "mais recente primeiro", quem
    // passasse de 40 vendas guardadas simultâneas nunca mais via nem
    // conseguia Recuperar/Descartar as mais ANTIGAS -- ficavam presas pra
    // sempre no banco, e resolver as 40 visíveis não ajudava a revelar as
    // de baixo, porque a lista sempre mostra as mais novas. `total` deixa
    // a tela avisar "há mais" e `limit` (crescente a cada "carregar mais")
    // deixa alcançar as antigas de verdade, sem mudar a ordem padrão.
    page: parsePaging(d, { defaultLimit: 40, maxLimit: 200 }),
  }))
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "pdv.sell");
    await assertStore(sql, tenant, data.storeId);
    const rows = await sql<Row>`
      select count(*) over() as row_count,
             h.id, h.created_at, h.discount, h.notes, h.payload, c.name as customer_name, s.name as seller_name
        from held_sales h
        left join customers c on c.id = h.customer_id
        left join sellers s on s.id = h.seller_id
       where h.company_id = ${tenant.companyId} and h.store_id = ${data.storeId}
       order by h.created_at desc
       limit ${data.page.limit}
    `;
    const total = rows.length ? num(rows[0]!.row_count) : 0;
    const items = rows.map((r) => {
      let itemCount = 0;
      try {
        const p = JSON.parse(String(r.payload ?? "{}")) as HeldPayload;
        itemCount = Array.isArray(p.cart) ? p.cart.length : 0;
      } catch {
        itemCount = 0;
      }
      return {
        id: num(r.id),
        createdAt: String(r.created_at ?? ""),
        customerName: r.customer_name == null ? null : String(r.customer_name),
        sellerName: r.seller_name == null ? null : String(r.seller_name),
        notes: r.notes == null ? null : String(r.notes),
        items: itemCount,
      };
    });
    return { items, total };
  });

export const resumeHeldFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id: number; storeId: number }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "pdv.sell");
    await assertStore(sql, tenant, data.storeId);
    // Um comando so (delete ... returning): com select e depois delete, dois
    // cliques em Recuperar (duas abas) liam a mesma venda antes de qualquer
    // um apagar, e o mesmo carrinho abria duas vezes.
    const [row] = await sql<Row>`
      delete from held_sales
       where id = ${data.id} and company_id = ${tenant.companyId} and store_id = ${data.storeId}
      returning *
    `;
    if (!row) throw new Error("Venda guardada não encontrada. Talvez já tenha sido recuperada.");

    /*
      Preco de AGORA das pecas guardadas. O carrinho guardado leva o preco da
      hora em que foi guardado; se mudou no meio (promocao acabou, preco
      corrigido), o checkout le a diferenca como alteracao manual de preco:
      o caixa travava em "Sem permissao" e o admin vendia calado pelo preco
      velho.
    */
    let ids: number[] = [];
    try {
      const payload = JSON.parse(String(row.payload ?? "{}")) as {
        cart?: { variantId?: unknown }[];
      };
      ids = (Array.isArray(payload.cart) ? payload.cart : [])
        .map((l) => Number(l?.variantId))
        .filter((n) => Number.isInteger(n) && n > 0);
    } catch {
      ids = [];
    }
    const atuais = ids.length
      ? await sql.query<{
          variant_id: number;
          price: string | number;
          promo_price: string | number | null;
          stock: string | number;
        }>(
          `select v.id as variant_id, coalesce(v.price, p.price) as price, p.promo_price,
                  coalesce(i.quantity, 0) as stock
             from product_variants v
             join products p on p.id = v.product_id
             left join inventories i on i.variant_id = v.id and i.store_id = $2
            where v.company_id = $1 and v.deleted_at is null and p.deleted_at is null
              and v.id in (${ids.map((_, i) => `$${i + 3}`).join(",")})`,
          [tenant.companyId, data.storeId, ...ids],
        )
      : [];

    return {
      id: num(row.id),
      customerId: row.customer_id == null ? null : num(row.customer_id),
      sellerId: row.seller_id == null ? null : num(row.seller_id),
      notes: row.notes == null ? "" : String(row.notes),
      discount: num(row.discount),
      payloadJson: String(row.payload ?? "{}"),
      // Mesma regra do searchPosFn: preco = promocional do produto se houver.
      current: atuais.map((a) => ({
        variantId: num(a.variant_id),
        price: effectivePrice(num(a.price), num(a.promo_price)),
        listPrice: num(a.price),
        stock: num(a.stock),
      })),
    };
  });

export const discardHeldFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id: number }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "pdv.sell");
    const presa = boundStoreId(tenant);
    await sql`
      delete from held_sales
       where id = ${data.id} and company_id = ${tenant.companyId}
         and (${presa}::int is null or store_id = ${presa})
    `;
    return { ok: true as const };
  });

export type PromoRow = Promo & { productName: string | null; categoryName: string | null };

export const listPromotionsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<PromoRow[]> => {
    const { sql, tenant } = await requireTenant(context.userId);
    const rows = await sql<Row>`
      select pr.*, p.name as product_name, c.name as category_name
        from promotions pr
        left join products p on p.id = pr.product_id
        left join categories c on c.id = pr.category_id
       where pr.company_id = ${tenant.companyId}
       order by pr.created_at desc, pr.id desc
    `;
    return rows.map((r) => ({
      ...mapPromo(r),
      productName: r.product_name == null ? null : String(r.product_name),
      categoryName: r.category_name == null ? null : String(r.category_name),
    }));
  });

/**
 * Lista de promoções pra TELA de administração (`promocoes.tsx`) — busca e
 * paginação, achado faltando numa auditoria de UX (ver HANDOFF, item 128).
 *
 * Função SEPARADA de `listPromotionsFn` de propósito: aquela é usada pelo
 * PDV (`use-pdv-sale.ts`) pra calcular o melhor preço de cada item na
 * venda, e precisa de TODAS as promoções ativas, nunca só uma página --
 * paginar ali faria uma promoção real ficar fora do cálculo e cobrar
 * errado no caixa. Reaproveitar a mesma função pras duas telas trocando só
 * os parâmetros arriscava esse descasamento silencioso; mais seguro ter
 * duas funções com responsabilidades diferentes do que uma só emendada.
 */
const PROMO_SORT_COLUMNS = {
  name: "pr.name",
  kind: "pr.kind",
  starts: "pr.starts_at",
  ends: "pr.ends_at",
} as const;
const PROMO_SORT_KEYS = Object.keys(PROMO_SORT_COLUMNS) as (keyof typeof PROMO_SORT_COLUMNS)[];

export const listPromotionsAdminFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { q?: string; sort?: string; dir?: string; limit?: number; offset?: number }) => ({
    ...d,
    page: parsePaging(d),
    order: parseSort(d, PROMO_SORT_KEYS, "name", "asc"),
  }))
  .handler(
    async ({
      context,
      data,
    }): Promise<{
      items: PromoRow[];
      total: number;
      kpis: {
        promoCount: number;
        liveCount: number;
        scheduledCount: number;
        expiredCount: number;
        inactiveCount: number;
      };
    }> => {
      const { sql, tenant } = await requireTenant(context.userId);
      // Sem gate nenhum antes -- so a TELA (promocoes.tsx) e o menu (nav.ts)
      // exigiam promotions.write pra chegar aqui; o servidor deixava passar
      // qualquer papel autenticado. Nao e listPromotionsFn (essa sim e pra
      // todo mundo, o PDV precisa dela pra calcular preco) -- esta e a lista
      // ADMIN, com config completa de cada promocao, paginacao e busca.
      // Reusa promotions.write (nao existe promotions.read nesta base) --
      // o mesmo perm que ja guarda savePromotionFn/setPromotionActiveFn e o
      // proprio menu, sem criar uma permissao nova so pra isto.
      assertCan(tenant.role, "promotions.write");
      const termo = data.q?.trim();
      const rows = await sql.query<Row>(
        `select count(*) over() as row_count, pr.*, p.name as product_name, c.name as category_name
         from promotions pr
         left join products p on p.id = pr.product_id
         left join categories c on c.id = pr.category_id
        where pr.company_id = $1
          and ($2::text is null or pr.name ilike $2 or p.name ilike $2 or c.name ilike $2)
        order by ${PROMO_SORT_COLUMNS[data.order.sort]} ${data.order.dir} nulls last, pr.created_at desc, pr.id desc
        limit $3 offset $4`,
        [tenant.companyId, termo ? `%${termo}%` : null, data.page.limit, data.page.offset],
      );
      const total = rows.length ? num(rows[0]!.row_count) : 0;
      const items = rows.map((r) => ({
        ...mapPromo(r),
        productName: r.product_name == null ? null : String(r.product_name),
        categoryName: r.category_name == null ? null : String(r.category_name),
      }));
      // KPIs do filtro atual (mesma busca, sem paginação) -- a tela só tinha
      // tabela crua, achado revisando com o usuário. Mesma definição de
      // "ativa agora" que `isPromoLive` (promo.ts) usa pro PDV de verdade
      // (is_active + dentro do período), pra não arriscar o card discordar
      // do badge de cada linha, que já usa a mesma função.
      const [kpiRow] = await sql.query<Row>(
        `select count(*)::int as promo_count,
              count(*) filter (where pr.is_active and pr.starts_at <= $3::date and pr.ends_at >= $3::date)::int as live_count,
              count(*) filter (where pr.is_active and pr.starts_at > $3::date)::int as scheduled_count,
              count(*) filter (where pr.is_active and pr.ends_at < $3::date)::int as expired_count,
              count(*) filter (where not pr.is_active)::int as inactive_count
         from promotions pr
         left join products p on p.id = pr.product_id
         left join categories c on c.id = pr.category_id
        where pr.company_id = $1
          and ($2::text is null or pr.name ilike $2 or p.name ilike $2 or c.name ilike $2)`,
        [tenant.companyId, termo ? `%${termo}%` : null, ymdLocal()],
      );
      const kpis = {
        promoCount: num(kpiRow?.promo_count ?? 0),
        liveCount: num(kpiRow?.live_count ?? 0),
        scheduledCount: num(kpiRow?.scheduled_count ?? 0),
        expiredCount: num(kpiRow?.expired_count ?? 0),
        inactiveCount: num(kpiRow?.inactive_count ?? 0),
      };
      return { items: dump(items) as PromoRow[], total, kpis };
    },
  );

function promoSnapshot(p: Promo) {
  return {
    name: p.name,
    kind: p.kind,
    percent: p.percent,
    amount: p.amount,
    promoPrice: p.promoPrice,
    buyQty: p.buyQty,
    payQty: p.payQty,
    minQty: p.minQty,
    productId: p.productId,
    categoryId: p.categoryId,
    startsAt: p.startsAt.slice(0, 10),
    endsAt: p.endsAt.slice(0, 10),
    isActive: p.isActive,
  };
}

export const savePromotionFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      id?: number;
      name: string;
      kind: string;
      percent?: number | null;
      amount?: number | null;
      promoPrice?: number | null;
      buyQty?: number | null;
      payQty?: number | null;
      minQty?: number | null;
      /** undefined mantém o escopo atual (na edição); null limpa. */
      productId?: number | null;
      categoryId?: number | null;
      startsAt: string;
      endsAt: string;
      isActive?: boolean;
    }) => ({ ...d, parsed: parsePromoInput(d) }),
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "promotions.write");
    const v = data.parsed;
    await assertOwned(sql, tenant.companyId, "products", data.productId);
    await assertOwned(sql, tenant.companyId, "categories", data.categoryId);
    if (data.productId != null && data.categoryId != null) {
      throw new Error("Escolha um produto ou uma categoria, não os dois.");
    }
    return sql.transaction(async (sql) => {
      if (data.id) {
        const [cur] = await sql<Row>`
          select * from promotions where id = ${data.id} and company_id = ${tenant.companyId} for update
        `;
        if (!cur) throw new Error("Promoção não encontrada.");
        const before = mapPromo(cur);
        // Escopo omitido na edição mantém o que já estava; só null limpa.
        // Escolher produto limpa a categoria (e vice-versa): o produto vence
        // em promoApplies, então manter os dois deixaria a categoria morta.
        let productId = data.productId === undefined ? before.productId : data.productId;
        let categoryId = data.categoryId === undefined ? before.categoryId : data.categoryId;
        if (data.productId != null) categoryId = null;
        else if (data.categoryId != null) productId = null;
        const isActive = data.isActive ?? before.isActive;
        await sql`
          update promotions set name = ${v.name}, kind = ${v.kind}, percent = ${v.percent},
            amount = ${v.amount}, promo_price = ${v.promoPrice},
            buy_qty = ${v.buyQty}, pay_qty = ${v.payQty}, min_qty = ${v.minQty},
            product_id = ${productId}, category_id = ${categoryId},
            starts_at = ${v.startsAt}, ends_at = ${v.endsAt}, is_active = ${isActive}
          where id = ${data.id} and company_id = ${tenant.companyId}
        `;
        await auditUpdate(
          sql,
          tenant,
          "promotion",
          data.id,
          promoSnapshot(before),
          promoSnapshot({ ...before, ...v, productId, categoryId, isActive }),
        );
        return { id: data.id };
      }
      const productId = data.productId ?? null;
      const categoryId = data.categoryId ?? null;
      const isActive = data.isActive ?? true;
      const [row] = await sql<{ id: number }>`
        insert into promotions (
          company_id, name, kind, percent, amount, promo_price, buy_qty, pay_qty, min_qty,
          product_id, category_id, starts_at, ends_at, is_active
        ) values (
          ${tenant.companyId}, ${v.name}, ${v.kind}, ${v.percent}, ${v.amount},
          ${v.promoPrice}, ${v.buyQty}, ${v.payQty}, ${v.minQty},
          ${productId}, ${categoryId}, ${v.startsAt}, ${v.endsAt}, ${isActive}
        ) returning id
      `;
      await audit(
        sql,
        tenant,
        "create",
        "promotion",
        row!.id,
        null,
        promoSnapshot({ id: row!.id, ...v, productId, categoryId, isActive }),
      );
      return { id: row!.id };
    });
  });

export const setPromotionActiveFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id: number; isActive: boolean }) => {
    if (!Number.isSafeInteger(d.id) || d.id <= 0) throw new Error("Promoção inválida.");
    if (typeof d.isActive !== "boolean")
      throw new Error("Informe se a promoção fica ativa ou inativa.");
    return d;
  })
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "promotions.write");
    return sql.transaction(async (sql) => {
      const [cur] = await sql<Row>`
        select * from promotions where id = ${data.id} and company_id = ${tenant.companyId} for update
      `;
      if (!cur) throw new Error("Promoção não encontrada.");
      const before = mapPromo(cur);
      if (before.isActive !== data.isActive) {
        await sql`update promotions set is_active = ${data.isActive} where id = ${data.id} and company_id = ${tenant.companyId}`;
        await auditUpdate(
          sql,
          tenant,
          "promotion",
          data.id,
          promoSnapshot(before),
          promoSnapshot({ ...before, isActive: data.isActive }),
        );
      }
      return { id: data.id, isActive: data.isActive };
    });
  });
