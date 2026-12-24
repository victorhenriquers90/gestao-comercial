import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { assertCan, can } from "@/lib/permissions";
import { eachMonth, eachYmd, resolvePeriod, type PeriodKey } from "@/lib/period";
import { num } from "@/lib/utils";
import { assertStore, assertStoreOptional, requireTenant, scopeStore } from "./context";
import { ymdLocal } from "@/lib/local-date";

function andEq(params: unknown[], column: string, value: number | null | undefined) {
  if (value == null) return "";
  params.push(value);
  return ` and ${column} = $${params.length}`;
}

/**
 * Liquido de devolucao, por venda (`s` precisa ser o alias da tabela `sales`).
 *
 * `sales.total`/`sales.cost_total` NUNCA sao reduzidos numa devolucao
 * parcial -- o valor fiscal original tem que ficar intacto (e' por isso que
 * o comprovante e a NFC-e ja emitida continuam mostrando o total cheio).
 * Sem este join, todo KPI que soma `total` filtrando so `status =
 * 'finalizada'` fazia a venda com devolucao parcial SUMIR INTEIRA da conta
 * -- uma devolucao de uma peca de R$10 numa venda de R$500 tirava os R$500
 * inteiros do faturamento, nao so os R$10. A correcao e' na LEITURA: soma o
 * que foi devolvido e desconta na hora de agregar, incluindo
 * `devolvida_parcial` no filtro de status.
 */
export const RETURN_BY_SALE = `
  left join lateral (
    select coalesce(sum(ri.amount), 0) as returned_revenue,
           coalesce(sum(ri.quantity * si.cost), 0) as returned_cost
      from return_items ri
      join sale_items si on si.id = ri.sale_item_id
     where si.sale_id = s.id
  ) ret on true`;

/**
 * Receita do item com o desconto do FECHAMENTO repartido (`si.total` so tem o
 * da linha). Precisa ser liquida porque `return_items.amount` tambem e: subtrair
 * um do outro na base cheia deixava faturamento num item todo devolvido, e o
 * total por produto passava do faturamento das vendas. Precisa de `s` e `si`.
 */
export const ITEM_NET = "(si.total * coalesce(s.total / nullif(s.subtotal, 0), 1))";

export const dashboardFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      period: PeriodKey;
      from?: string;
      to?: string;
      storeId?: number | null;
      sellerId?: number | null;
    }) => d,
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    // dashboard.store, nao dashboard.read: o caixa le o painel, mas so do
    // proprio turno (myShiftFn) -- este aqui devolve a loja inteira.
    assertCan(tenant.role, "dashboard.store");
    return sql.transaction(async (sql) => {
      // "vendedor" tem dashboard.read (pra ver faturamento/ranking do
      // dia), mas NAO finance.read -- lucro, contas a pagar/receber, saldo e
      // os agregados de folha (comissao pendente, retencao, encargos) sao
      // dado do dono/gerente, nao do balcao. Sem este corte, qualquer
      // funcionario com acesso ao painel via o lucro exato de cada periodo e
      // o total da folha de comissao da equipe inteira -- achado revisando a
      // pedido do usuario ("funcionarios... nao tendo acesso a tantas
      // informacoes do sistema, por questao de seguranca").
      const canSeeFinance = can(tenant.role, "finance.read");
      const storeId = scopeStore(tenant, data.storeId);
      await assertStoreOptional(sql, tenant, storeId);
      const range = resolvePeriod(data.period, data.from, data.to);
      const sellerId = data.sellerId ?? null;

      const kpiParams: unknown[] = [tenant.companyId, range.from, range.to];
      const kpiScope = `${andEq(kpiParams, "s.store_id", storeId)}${andEq(kpiParams, "s.seller_id", sellerId)}`;
      const kpiSql = `
      select coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as revenue,
             count(*)::int as sales,
             coalesce(avg(s.total - coalesce(ret.returned_revenue,0)),0) as ticket,
             coalesce(sum((s.total - coalesce(ret.returned_revenue,0)) - (s.cost_total - coalesce(ret.returned_cost,0))),0) as profit
        from sales s
        ${RETURN_BY_SALE}
       where s.company_id = $1 and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
         and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
         ${kpiScope}`;

      const today = ymdLocal();
      const monthStart = `${today.slice(0, 7)}-01`;

      // As quatro linhas abaixo (hoje, mes, tendencia de 12 meses, produtos)
      // so filtravam por loja -- o filtro "Vendedor" do painel (mesmo seletor
      // que ja escopa corretamente o KPI "Faturamento do periodo" e o
      // grafico "Vendas do periodo" logo ao lado) ficava mudo pra elas.
      // Selecionar um vendedor mostrava "Faturamento hoje"/"do mes" da LOJA
      // INTEIRA lado a lado com um "Faturamento do periodo" ja filtrado --
      // dois numeros de escopos diferentes na mesma tela, sem nada indicando
      // a diferenca. `topSellers` continua sem filtro de proposito: e um
      // ranking pra comparar vendedores entre si, nao teria sentido reduzido
      // a um so.
      const todayParams: unknown[] = [tenant.companyId];
      const todayScope = `${andEq(todayParams, "s.store_id", storeId)}${andEq(todayParams, "s.seller_id", sellerId)}`;
      const monthParams: unknown[] = [tenant.companyId, monthStart];
      const monthScope = `${andEq(monthParams, "s.store_id", storeId)}${andEq(monthParams, "s.seller_id", sellerId)}`;
      const seriesParams: unknown[] = [tenant.companyId, range.from, range.to];
      const seriesScope = `${andEq(seriesParams, "s.store_id", storeId)}${andEq(seriesParams, "s.seller_id", sellerId)}`;
      const monthlyParams: unknown[] = [tenant.companyId];
      const monthlyScope = `${andEq(monthlyParams, "s.store_id", storeId)}${andEq(monthlyParams, "s.seller_id", sellerId)}`;
      const mixParams: unknown[] = [tenant.companyId, range.from, range.to];
      const mixScope = `${andEq(mixParams, "s.store_id", storeId)}${andEq(mixParams, "s.seller_id", sellerId)}`;
      const sellerParams: unknown[] = [tenant.companyId, range.from, range.to];
      const sellerScope = andEq(sellerParams, "s.store_id", storeId);
      const lowParams: unknown[] = [tenant.companyId];
      const lowScope = andEq(lowParams, "i.store_id", storeId);
      // `commissions` nao tem `store_id` proprio -- so da pra escopar por loja
      // juntando com `sales` pelo `sale_id`, igual ja foi corrigido no
      // relatorio "Por vendedor". Sem o join, os dois cards de comissao abaixo
      // ficavam mudos pro seletor "Loja" exatamente como "A receber"/"A pagar"
      // ficavam antes do fix documentado logo abaixo -- mesma classe de bug,
      // achada na mesma leitura.
      const commParams: unknown[] = [tenant.companyId];
      const commScope = `${andEq(commParams, "cs.store_id", storeId)}${andEq(commParams, "c.seller_id", sellerId)}`;
      // "A receber"/"A pagar" tambem ficavam mudos pro seletor "Loja" -- mesma
      // falha das quatro linhas acima, so que na outra dimensao (loja, nao
      // vendedor). accounts_receivable/accounts_payable tem store_id pra isso;
      // sem o filtro, uma empresa com duas lojas via o total das DUAS somado
      // no card, mesmo com uma loja especifica selecionada no topo.
      const recParams: unknown[] = [tenant.companyId];
      const recScope = andEq(recParams, "store_id", storeId);
      const payParams: unknown[] = [tenant.companyId];
      const payScope = andEq(payParams, "store_id", storeId);

      // Sequencial, nao Promise.all: as 14 queries rodam na MESMA conexao
      // (ja dentro da transacao de cima) -- node-postgres so suporta uma
      // query em voo por vez por `Client`, despachar varias concorrentes
      // nele dispara "Calling client.query() when the client is already
      // executing a query" (deprecated, sera erro no pg v9). Perde paralelismo
      // entre as 14, mas ainda fica bem abaixo do custo de 14 transacoes
      // soltas (o problema original que motivou embrulhar isto numa so).
      const [cur] = await sql.query<{
        revenue: string | number;
        sales: number;
        ticket: string | number;
        profit: string | number;
      }>(kpiSql, kpiParams);
      const [prev] = await sql.query<{
        revenue: string | number;
        sales: number;
        ticket: string | number;
        profit: string | number;
      }>(kpiSql, [tenant.companyId, range.prevFrom, range.prevTo, ...kpiParams.slice(3)]);
      const [todayK] = await sql.query<{ revenue: string | number; sales: number }>(
        `select coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as revenue, count(*)::int as sales
           from sales s
           ${RETURN_BY_SALE}
          where s.company_id = $1 and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
            and s.sold_at >= current_date and s.sold_at < current_date + interval '1 day'
            ${todayScope}`,
        todayParams,
      );
      const [monthK] = await sql.query<{ revenue: string | number }>(
        `select coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as revenue
           from sales s
           ${RETURN_BY_SALE}
          where s.company_id = $1 and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
            and s.sold_at >= $2::date
            ${monthScope}`,
        monthParams,
      );
      const [rec] = await sql.query<{ v: string | number }>(
        `select coalesce(sum(amount - received_amount),0) as v from accounts_receivable
          where company_id = $1 and deleted_at is null and status in ('pendente','parcial')
            ${recScope}`,
        recParams,
      );
      const [pay] = await sql.query<{ v: string | number }>(
        `select coalesce(sum(amount - paid_amount),0) as v from accounts_payable
          where company_id = $1 and deleted_at is null and status in ('pendente','parcial')
            ${payScope}`,
        payParams,
      );
      const series = await sql.query<{ d: string; total: string | number; n: number }>(
        `select to_char(s.sold_at::date, 'YYYY-MM-DD') as d,
                coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as total, count(*)::int as n
           from sales s
           ${RETURN_BY_SALE}
          where s.company_id = $1 and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
            and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
            ${seriesScope}
          group by 1 order by 1`,
        seriesParams,
      );
      const monthly = await sql.query<{ m: string; total: string | number }>(
        `select to_char(date_trunc('month', s.sold_at), 'YYYY-MM') as m,
                coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as total
           from sales s
           ${RETURN_BY_SALE}
          where s.company_id = $1 and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
            -- date_trunc: contar 11 meses a partir de hoje comecava no meio do
            -- primeiro mes, e a primeira coluna saia pela metade.
            and s.sold_at >= date_trunc('month', current_date) - interval '11 months'
            ${monthlyScope}
          group by 1 order by 1`,
        monthlyParams,
      );
      const topProducts = await sql.query<{ name: string; qty: string | number; total: string | number }>(
        // Liquido por LINHA (nao por venda): o return_items de uma devolucao
        // aponta pro sale_item exato, entao da pra descontar so a peca
        // devolvida do produto certo, mais preciso que ratear por venda.
        `select si.description as name,
                sum(si.quantity - coalesce(ret.returned_qty,0)) as qty,
                sum(${ITEM_NET} - coalesce(ret.returned_amount,0)) as total
           from sale_items si
           join sales s on s.id = si.sale_id
           left join lateral (
             select coalesce(sum(ri.quantity),0) as returned_qty,
                    coalesce(sum(ri.amount),0) as returned_amount
               from return_items ri where ri.sale_item_id = si.id
           ) ret on true
          where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
            and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
            ${mixScope}
          group by si.description
          order by total desc limit 5`,
        mixParams,
      );
      const topSellers = await sql.query<{ name: string; total: string | number; n: number }>(
        `select coalesce(sl.name, 'Sem vendedor') as name,
                sum(s.total - coalesce(ret.returned_revenue,0)) as total, count(*)::int as n
           from sales s
           left join sellers sl on sl.id = s.seller_id
           ${RETURN_BY_SALE}
          where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
            and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
            ${sellerScope}
          group by 1
          order by total desc limit 6`,
        sellerParams,
      );
      // LEFT JOIN a partir de product_variants, não `from inventories` com
      // INNER JOIN: a mesma classe de bug que listStockFn (catalog.ts) já
      // tinha corrigido, achada de novo aqui conferindo se os indicadores
      // batiam entre as telas. Uma variante que nunca teve nenhum
      // movimento de estoque (produto novo sem compra recebida) não tem
      // linha em `inventories` -- `from inventories` descartava essa
      // variante de QUALQUER alerta, inclusive "abaixo do mínimo" e
      // "zerado", que são exatamente os casos que deveriam pegar isso.
      const lowStock = await sql.query<{
        name: string;
        quantity: string | number;
        min_stock: string | number;
        store: string | null;
        n: number;
      }>(
        `select concat_ws(' · ', p.name, nullif(v.color, ''), nullif(v.size, '')) as name,
                count(*) over()::int as n,
                coalesce(i.quantity, 0) as quantity,
                greatest(coalesce(i.min_stock, 0), coalesce(p.min_stock, 0)) as min_stock,
                st.name as store
           from product_variants v
           join products p on p.id = v.product_id
           left join inventories i on i.variant_id = v.id and i.company_id = v.company_id ${lowScope}
           left join stores st on st.id = i.store_id
          where v.company_id = $1 and p.deleted_at is null and v.deleted_at is null
            and coalesce(i.quantity, 0) <= greatest(coalesce(i.min_stock, 0), coalesce(p.min_stock, 0))
            and greatest(coalesce(i.min_stock, 0), coalesce(p.min_stock, 0)) > 0
          order by coalesce(i.quantity, 0) asc
          limit 6`,
        lowParams,
      );
      const targets = await sql.query<{
        id: number;
        name: string;
        amount: string | number;
        period_start: string;
        period_end: string;
        store_id: number | null;
        seller_id: number | null;
        bonus_kind: string | null;
        bonus_value: string | number | null;
      }>(
        /*
          Mesmo filtro "nulo = vale pra qualquer um" que o calculo de
          realizado logo abaixo ja usa, so que aqui filtrando QUAIS metas
          aparecem, nao o valor de cada uma. Sem isto o card de Metas era o
          unico da tela que o seletor de Loja/Vendedor do topo nao
          alcancava -- trocar pra "Loja Shopping" continuava mostrando uma
          meta de "Loja Centro" lado a lado com KPIs ja filtrados pra
          Shopping, sem nada indicando que eram escopos diferentes.
        */
        `select id, name, amount, period_start, period_end, store_id, seller_id, bonus_kind, bonus_value
           from targets
          where company_id = $1
            and deleted_at is null
            and period_start <= current_date and period_end >= current_date
            and ($2::int is null or store_id is null or store_id = $2)
            and ($3::int is null or seller_id is null or seller_id = $3)
          /* A meta da loja abre a lista; com um vendedor escolhido, a dele. */
          order by case when (seller_id is null) = ($3::int is null) then 0 else 1 end,
                   case when bonus_kind <> 'none' then 0 else 1 end, amount desc
          limit 6`,
        [tenant.companyId, storeId, sellerId],
      );
      const [pending] = await sql.query<{ net: string | number; gross: string | number }>(
        `select coalesce(sum(coalesce(c.net_amount, c.amount)),0) as net,
                coalesce(sum(c.amount),0) as gross
           from commissions c
           left join sales cs on cs.id = c.sale_id
          where c.company_id = $1 and c.status = 'pendente'
            ${commScope}`,
        commParams,
      );
      const [paidMonth] = await sql.query<{
        net: string | number;
        withheld: string | number;
        employer: string | number;
      }>(
        `select coalesce(sum(coalesce(c.net_amount, c.amount)),0) as net,
                coalesce(sum(coalesce(c.tax_inss,0)+coalesce(c.tax_irrf,0)+coalesce(c.tax_iss,0)+coalesce(c.tax_other,0)),0) as withheld,
                coalesce(sum(
                  coalesce((c.tax_breakdown->>'employerInss')::numeric, 0)
                  + coalesce((c.tax_breakdown->>'employerFgts')::numeric, 0)
                ),0) as employer
           from commissions c
           left join sales cs on cs.id = c.sale_id
          where c.company_id = $1 and c.status = 'pago'
            and (
              c.paid_at >= date_trunc('month', now())
              or (c.paid_at is null and c.created_at >= date_trunc('month', now()))
            )
            ${commScope}`,
        commParams,
      );

      const targetIds = targets.map((t) => num(t.id));
      const realized =
        targetIds.length === 0
          ? []
          : await sql.query<{ id: number; v: string | number }>(
              `select t.id, coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as v
               from targets t
               left join sales s
                 on s.company_id = t.company_id
                and s.status in ('finalizada','devolvida_parcial')
                and s.deleted_at is null
                and s.sold_at >= t.period_start
                and s.sold_at < (t.period_end + interval '1 day')
                and (t.store_id is null or s.store_id = t.store_id)
                and (t.seller_id is null or s.seller_id = t.seller_id)
                and (t.category_id is null or exists (
                  select 1 from sale_items si join products p on p.id = si.product_id
                   where si.sale_id = s.id and p.category_id = t.category_id
                ))
               ${RETURN_BY_SALE}
              where t.company_id = $1 and t.id = any($2::int[])
              group by t.id`,
              [tenant.companyId, targetIds],
            );
      const realizedById = new Map(realized.map((r) => [num(r.id), num(r.v)]));
      const targetRows = targets.map((t) => {
        const amount = num(t.amount);
        const done = realizedById.get(num(t.id)) ?? 0;
        const hit = done + 0.009 >= amount;
        const remaining = Math.max(0, amount - done);
        const kind = String(t.bonus_kind ?? "none");
        const bonusValue = num(t.bonus_value);
        const pctBonus = bonusValue.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
        let bonusHint = "";
        if (kind === "extra_percent" && bonusValue > 0) {
          bonusHint = hit
            ? `+${pctBonus}% de bônus nas vendas`
            : `Faltam ${remaining.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} para +${pctBonus}%`;
        } else if (kind === "extra_fixed" && bonusValue > 0) {
          const fixed = bonusValue.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
          bonusHint = hit
            ? `Bônus de ${fixed} já cruzado`
            : `Faltam ${remaining.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} para o bônus de ${fixed}`;
        }
        return {
          id: num(t.id),
          name: String(t.name ?? ""),
          amount,
          realized: done,
          progress: amount ? (done / amount) * 100 : 0,
          start: String(t.period_start).slice(0, 10),
          end: String(t.period_end).slice(0, 10),
          bonusHint,
        };
      });
      const monthNetPaid = num(paidMonth?.net);
      const monthWithheld = num(paidMonth?.withheld);
      const monthEmployer = num(paidMonth?.employer);

      const pct = (a: number, b: number) => (b ? ((a - b) / b) * 100 : a ? 100 : 0);

      return {
        range,
        canSeeFinance,
        todayRevenue: num(todayK?.revenue),
        todaySales: num(todayK?.sales),
        monthRevenue: num(monthK?.revenue),
        revenue: num(cur?.revenue),
        salesCount: num(cur?.sales),
        ticket: num(cur?.ticket),
        // Zerado (nao omitido) pra manter o tipo do retorno estavel -- quem
        // le confia em `canSeeFinance`, nao em o campo existir ou nao; ver
        // o mesmo padrao em listSellersFn (podeVerFolha) pro salario/CPF.
        profit: canSeeFinance ? num(cur?.profit) : 0,
        receivables: canSeeFinance ? num(rec?.v) : 0,
        payables: canSeeFinance ? num(pay?.v) : 0,
        balance: canSeeFinance ? num(rec?.v) - num(pay?.v) : 0,
        pendingCommissionNet: canSeeFinance ? num(pending?.net) : 0,
        pendingCommissionGross: canSeeFinance ? num(pending?.gross) : 0,
        monthCommissionNet: canSeeFinance ? Number(monthNetPaid.toFixed(2)) : 0,
        monthTaxWithheld: canSeeFinance ? Number(monthWithheld.toFixed(2)) : 0,
        monthEmployerCharges: canSeeFinance ? Number(monthEmployer.toFixed(2)) : 0,
        trend: {
          revenue: pct(num(cur?.revenue), num(prev?.revenue)),
          sales: pct(num(cur?.sales), num(prev?.sales)),
          ticket: pct(num(cur?.ticket), num(prev?.ticket)),
          profit: canSeeFinance ? pct(num(cur?.profit), num(prev?.profit)) : 0,
        },
        /*
          A consulta so devolve linha pra dia (ou mes) que teve venda. Sem
          completar com zero, loja nova virava uma serie de 1 ponto -- que o
          grafico nao desenha -- e o eixo dos meses pulava de marco para maio
          como se fossem vizinhos.
        */
        series: eachYmd(range.from, range.to).map((date) => {
          const s = series.find((x) => x.d === date);
          return { date, total: num(s?.total), n: num(s?.n) };
        }),
        monthly: monthly[0]
          ? eachMonth(monthly[0].m, today.slice(0, 7)).map((month) => ({
              month,
              total: num(monthly.find((x) => x.m === month)?.total),
            }))
          : [],
        topProducts: topProducts.map((p) => ({
          name: p.name,
          qty: num(p.qty),
          total: num(p.total),
        })),
        topSellers: topSellers.map((p) => ({ name: p.name, total: num(p.total), n: num(p.n) })),
        lowStock: lowStock.map((p) => ({
          name: p.name,
          quantity: num(p.quantity),
          minStock: num(p.min_stock),
          store: p.store ?? "—",
        })),
        /** Quantos ha ao todo: a lista acima traz so os mais criticos. */
        lowStockCount: num(lowStock[0]?.n),
        targets: targetRows,
      };
    });
  });

/**
 * Painel do caixa: so o que ELE vendeu no turno atual.
 *
 * "Turno" = o caixa aberto da loja (`cash_registers.status = 'open'`), de
 * `opened_at` ate agora. As vendas nao guardam o id do caixa, entao o corte e
 * pelo operador (`sales.user_id`) + loja + `sold_at >= opened_at`. De
 * proposito NAO traz forma de pagamento nem total em dinheiro: o fechamento
 * do caixa e cego (`cash.reveal`), e somar dinheiro vendido aqui entregaria o
 * esperado da gaveta pela porta dos fundos.
 */
export const myShiftFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { storeId: number }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "dashboard.read");
    return sql.transaction(async (sql) => {
      await assertStore(sql, tenant, data.storeId);

      const [reg] = await sql.query<{ opened_at: string | Date }>(
        `select opened_at from cash_registers
          where company_id = $1 and store_id = $2 and status = 'open'
          order by opened_at desc limit 1`,
        [tenant.companyId, data.storeId],
      );
      if (!reg) {
        return {
          open: false as const,
          openedAt: null,
          revenue: 0,
          salesCount: 0,
          ticket: 0,
          topProducts: [] as { name: string; qty: number; total: number }[],
        };
      }

      const params = [tenant.companyId, data.storeId, tenant.userId, reg.opened_at];
      const [k] = await sql.query<{ revenue: string | number; sales: number }>(
        `select coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as revenue,
                count(*)::int as sales
           from sales s
           ${RETURN_BY_SALE}
          where s.company_id = $1 and s.store_id = $2 and s.user_id = $3
            and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
            and s.sold_at >= $4`,
        params,
      );
      const top = await sql.query<{ name: string; qty: string | number; total: string | number }>(
        `select si.description as name,
                sum(si.quantity - coalesce(ret.returned_qty,0)) as qty,
                sum(${ITEM_NET} - coalesce(ret.returned_amount,0)) as total
           from sale_items si
           join sales s on s.id = si.sale_id
           left join lateral (
             select coalesce(sum(ri.quantity),0) as returned_qty,
                    coalesce(sum(ri.amount),0) as returned_amount
               from return_items ri where ri.sale_item_id = si.id
           ) ret on true
          where s.company_id = $1 and s.store_id = $2 and s.user_id = $3
            and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
            and s.sold_at >= $4
          group by si.description
          order by total desc limit 6`,
        params,
      );

      const revenue = num(k?.revenue);
      const salesCount = num(k?.sales);
      return {
        open: true as const,
        openedAt: new Date(reg.opened_at).toISOString(),
        revenue,
        salesCount,
        ticket: salesCount ? revenue / salesCount : 0,
        topProducts: top.map((p) => ({ name: p.name, qty: num(p.qty), total: num(p.total) })),
      };
    });
  });
