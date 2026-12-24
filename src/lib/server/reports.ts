import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { summarizeBreaks, totalBreaks } from "@/lib/cash-break";
import { assertCan } from "@/lib/permissions";
import {
  ACCOUNT_STATUS_LABELS,
  PAYMENT_LABELS,
  SALE_STATUS_LABELS,
  type PaymentMethod,
} from "@/lib/constants";
import { formatBRL, formatDoc, formatPct, formatQty, plural } from "@/lib/format";
import { dump, type Row } from "@/lib/json";
import { num } from "@/lib/utils";
import { assertStoreOptional, requireTenant, scopeStore } from "./context";
import { ITEM_NET } from "./insight";
import { loadRetentionGuide } from "./retention";
import { ymdLocal } from "@/lib/local-date";
import { eachYmd } from "@/lib/period";

export type ColKind = "money" | "qty" | "pct" | "text" | "date";

export type ReportKpi = { label: string; value: string; hint?: string };

type ChartRow = { name: string; value: number; note?: string };

export type ReportChart =
  | { kind: "bar" | "area"; data: ChartRow[] }
  /** Duas listas na mesma escala, que nao podem ser somadas (a receber x a pagar). */
  | { kind: "pair"; groups: { label: string; data: ChartRow[] }[] };

export type ReportPack = {
  title: string;
  columns: string[];
  rows: (string | number)[][];
  kinds: ColKind[];
  kpis: ReportKpi[];
  chart: ReportChart | null;
  totals: ReportTotals;
};

/**
 * Colunas em que somar linha por linha daria numero errado: o total certo
 * (ticket medio = faturamento / vendas) ou `null` para deixar em branco. Vale
 * para o cartao do topo e para o rodape, que somavam os tickets medios.
 */
export type ReportTotals = Record<number, number | null>;

function payLabel(method: string) {
  return PAYMENT_LABELS[method as PaymentMethod] ?? method;
}

function commStatus(s: string) {
  if (s === "pendente") return "Pendente";
  if (s === "pago") return "Pago";
  if (s === "cancelado") return "Cancelado";
  return s;
}

function sumCol(rows: (string | number)[][], i: number) {
  return rows.reduce((a, r) => a + num(r[i]), 0);
}

/** Total de uma coluna de media: soma de uma dividida pela soma da outra. */
function ratioCol(rows: (string | number)[][], over: number, by: number) {
  const n = sumCol(rows, by);
  return n > 0 ? sumCol(rows, over) / n : 0;
}

function autoKpis(
  columns: string[],
  rows: (string | number)[][],
  kinds: ColKind[],
  totals: ReportTotals,
): ReportKpi[] {
  const kpis: ReportKpi[] = [{ label: "Registros", value: String(rows.length) }];
  kinds.forEach((kind, i) => {
    if (kind !== "money" && kind !== "qty") return;
    if (totals[i] === null) return;
    const s = totals[i] ?? sumCol(rows, i);
    kpis.push({
      label: columns[i] ?? "Total",
      value: kind === "money" ? formatBRL(s) : formatQty(s),
    });
  });
  return kpis;
}

function pack(opts: {
  title: string;
  columns: string[];
  rows: (string | number)[][];
  kinds: ColKind[];
  kpis?: ReportKpi[];
  chart?: ReportChart | null;
  totals?: ReportTotals;
}): ReportPack {
  const totals = opts.totals ?? {};
  return dump({
    title: opts.title,
    columns: opts.columns,
    rows: opts.rows,
    kinds: opts.kinds,
    kpis: opts.kpis ?? autoKpis(opts.columns, opts.rows, opts.kinds, totals),
    chart: opts.chart ?? null,
    totals,
  });
}

function empty(title: string, columns: string[], kinds: ColKind[]) {
  return pack({ title, columns, rows: [], kinds, kpis: [{ label: "Registros", value: "0" }] });
}

/**
 * Liquido de devolucao, por venda (`s` precisa ser o alias de `sales`).
 *
 * `sales.total`/`sales.cost_total` NUNCA sao reduzidos numa devolucao
 * parcial -- o valor fiscal original tem que ficar intacto. Sem este join,
 * todo relatorio que soma `total` filtrando so `status = 'finalizada'` fazia
 * a venda com devolucao parcial SUMIR INTEIRA do relatorio, nao so o valor
 * devolvido. Mesmo padrao ja validado em insight.ts/commission.ts.
 */
const RETURN_BY_SALE = `
  left join lateral (
    select coalesce(sum(ri.amount), 0) as returned_revenue,
           coalesce(sum(ri.quantity * si.cost), 0) as returned_cost
      from return_items ri
      join sale_items si on si.id = ri.sale_item_id
     where si.sale_id = s.id
  ) ret on true`;

/** Mesma coisa, por LINHA (`si` precisa ser o alias de `sale_items`) -- mais preciso quando o relatorio ja agrega por item/produto. */
const RETURN_BY_ITEM = `
  left join lateral (
    select coalesce(sum(ri.quantity), 0) as returned_qty,
           coalesce(sum(ri.amount), 0) as returned_amount
      from return_items ri where ri.sale_item_id = si.id
  ) ret on true`;

function prevWindow(from: string, to: string) {
  const a = new Date(`${from}T00:00:00`);
  const b = new Date(`${to}T00:00:00`);
  const days = Math.max(1, Math.round((b.getTime() - a.getTime()) / 86400000) + 1);
  const prevTo = new Date(a.getTime() - 86400000);
  const prevFrom = new Date(prevTo.getTime() - (days - 1) * 86400000);
  const ymd = ymdLocal;
  return { from: ymd(prevFrom), to: ymd(prevTo), days };
}

export const reportFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      type: string;
      from: string;
      to: string;
      storeId?: number | null;
      sellerId?: number | null;
    }) => d,
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "reports.read");
    return sql.transaction(async (sql) => {
      const storeId = scopeStore(tenant, data.storeId);
      await assertStoreOptional(sql, tenant, storeId);
      const cid = tenant.companyId;
      const sellerId = data.sellerId ?? null;
      const params = [cid, data.from, data.to, storeId, sellerId];
      const type = data.type;

      if (type === "resumo") {
        const kpiSql = `select coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as revenue, count(*)::int as sales,
                             coalesce(avg(s.total - coalesce(ret.returned_revenue,0)),0) as ticket,
                             coalesce(sum((s.total - coalesce(ret.returned_revenue,0)) - (s.cost_total - coalesce(ret.returned_cost,0))),0) as profit,
                             coalesce(sum(s.discount),0) as disc, coalesce(sum(s.cost_total - coalesce(ret.returned_cost,0)),0) as cost
                        from sales s
                        ${RETURN_BY_SALE}
                       where s.company_id = $1 and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
                         and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
                         and ($4::int is null or s.store_id = $4)
                         and ($5::int is null or s.seller_id = $5)`;
        const [cur] = await sql.query<{
          revenue: string | number;
          sales: number;
          ticket: string | number;
          profit: string | number;
          disc: string | number;
          cost: string | number;
        }>(kpiSql, params);
        const prev = prevWindow(data.from, data.to);
        const [old] = await sql.query<{ revenue: string | number; profit: string | number }>(
          kpiSql,
          [cid, prev.from, prev.to, storeId, sellerId],
        );
        const revenue = num(cur?.revenue);
        const profit = num(cur?.profit);
        const prevRev = num(old?.revenue);
        const trend = prevRev ? ((revenue - prevRev) / prevRev) * 100 : revenue ? 100 : 0;
        const series = await sql.query<{ d: string; total: string | number; n: number }>(
          `select to_char(s.sold_at::date, 'YYYY-MM-DD') as d,
                coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as total, count(*)::int as n
           from sales s
           ${RETURN_BY_SALE}
          where s.company_id = $1 and s.deleted_at is null and s.status in ('finalizada','devolvida_parcial')
            and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
            and ($4::int is null or s.store_id = $4)
            and ($5::int is null or s.seller_id = $5)
          group by 1, s.sold_at::date order by s.sold_at::date`,
          params,
        );
        // Mesmo store_id do resto do relatorio -- sem isso, uma empresa com
        // duas lojas via o "A receber"/"A pagar" da OUTRA loja somado aqui,
        // mesmo com uma loja especifica selecionada no filtro do topo.
        const [rec] = await sql.query<{ v: string | number }>(
          `select coalesce(sum(amount - received_amount),0) as v from accounts_receivable
          where company_id = $1 and deleted_at is null and status in ('pendente','parcial','vencido')
            and ($2::int is null or store_id = $2)`,
          [cid, storeId],
        );
        const [pay] = await sql.query<{ v: string | number }>(
          `select coalesce(sum(amount - paid_amount),0) as v from accounts_payable
          where company_id = $1 and deleted_at is null and status in ('pendente','parcial','vencido')
            and ($2::int is null or store_id = $2)`,
          [cid, storeId],
        );
        const rows = series.map((s) => [s.d, num(s.n), num(s.total)]);
        return pack({
          title: "Resumo executivo",
          columns: ["Dia", "Vendas", "Faturamento"],
          rows,
          kinds: ["date", "qty", "money"],
          kpis: [
            {
              label: "Faturamento",
              value: formatBRL(revenue),
              hint: `${trend >= 0 ? "+" : ""}${formatPct(trend)} vs período anterior`,
            },
            { label: "Vendas", value: formatQty(num(cur?.sales)) },
            { label: "Ticket médio", value: formatBRL(num(cur?.ticket)) },
            {
              label: "Lucro bruto",
              value: formatBRL(profit),
              hint: revenue ? formatPct((profit / revenue) * 100) + " de margem" : undefined,
            },
            { label: "A receber", value: formatBRL(num(rec?.v)) },
            { label: "A pagar", value: formatBRL(num(pay?.v)) },
          ],
          // Dia sem venda entra com zero: sem ele a linha ligava dois dias
          // distantes como se fossem vizinhos.
          chart: {
            kind: "area",
            data: eachYmd(data.from, data.to).map((name) => {
              const s = series.find((x) => x.d === name);
              return { name, value: num(s?.total), note: plural(num(s?.n), "venda", "vendas") };
            }),
          },
        });
      }

      if (type === "vendas" || type === "periodo") {
        const rows = (
          await sql.query<Row>(
            `select s.number, s.sold_at, c.name as customer, sl.name as seller, s.total, s.status
             from sales s
             left join customers c on c.id = s.customer_id
             left join sellers sl on sl.id = s.seller_id
            where s.company_id = $1 and s.deleted_at is null
              and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
              and ($4::int is null or s.store_id = $4)
              and ($5::int is null or s.seller_id = $5)
            order by s.sold_at desc`,
            params,
          )
        ).map((r) => [
          String(r.number),
          String(r.sold_at),
          String(r.customer ?? "—"),
          String(r.seller ?? "—"),
          num(r.total),
          SALE_STATUS_LABELS[String(r.status)] ?? String(r.status),
        ]);
        return pack({
          title: "Vendas detalhadas",
          columns: ["Número", "Data", "Cliente", "Vendedor", "Total", "Status"],
          rows,
          kinds: ["text", "date", "text", "text", "money", "text"],
        });
      }

      if (type === "vendedor") {
        const rows = (
          await sql.query<Row>(
            /*
            A subquery de comissao precisa do MESMO filtro de loja que o
            resto da linha -- sem o join com `sales`/`store_id`, filtrar o
            relatorio por uma loja estreitava Faturamento/Ticket pra ela
            mas a coluna Comissao continuava somando o vendedor nas DUAS
            lojas. `left join` (nao `join`) pra uma comissao sem venda
            associada continuar contando quando nenhuma loja esta
            filtrada.
          */
            `select coalesce(sl.name,'Sem vendedor') as name, count(*)::int as n,
                  sum(s.total - coalesce(ret.returned_revenue,0)) as total,
                  avg(s.total - coalesce(ret.returned_revenue,0)) as ticket,
                  coalesce((select sum(c.amount) from commissions c
                            left join sales cs on cs.id = c.sale_id
                            where c.company_id = $1 and c.seller_id = s.seller_id
                              and c.created_at >= $2::date and c.created_at < ($3::date + interval '1 day')
                              and ($4::int is null or cs.store_id = $4)),0) as comm
             from sales s left join sellers sl on sl.id = s.seller_id
             ${RETURN_BY_SALE}
            where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
              and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
              and ($4::int is null or s.store_id = $4)
              and ($5::int is null or s.seller_id = $5)
            group by s.seller_id, sl.name
            order by total desc`,
            params,
          )
        ).map((r) => [String(r.name), num(r.n), num(r.total), num(r.ticket), num(r.comm)]);
        return pack({
          title: "Performance de vendedores",
          columns: ["Vendedor", "Vendas", "Faturamento", "Ticket médio", "Comissão"],
          rows,
          totals: { 3: ratioCol(rows, 2, 1) },
          kinds: ["text", "qty", "money", "money", "money"],
          chart: { kind: "bar", data: rows.map((r) => ({ name: String(r[0]), value: num(r[2]) })) },
        });
      }

      if (type === "produto" || type === "mais" || type === "menos") {
        const dir = type === "menos" ? "asc" : "desc";
        const title =
          type === "menos"
            ? "Menos vendidos"
            : type === "mais"
              ? "Mais vendidos"
              : "Mix de produtos";
        const rows = (
          await sql.query<Row>(
            `select si.description,
                  sum(si.quantity - coalesce(ret.returned_qty,0)) as qty,
                  sum(${ITEM_NET} - coalesce(ret.returned_amount,0)) as total,
                  sum(si.cost * (si.quantity - coalesce(ret.returned_qty,0))) as cost,
                  sum((${ITEM_NET} - coalesce(ret.returned_amount,0)) - si.cost * (si.quantity - coalesce(ret.returned_qty,0))) as profit
             from sale_items si join sales s on s.id = si.sale_id
             ${RETURN_BY_ITEM}
            where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
              and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
              and ($4::int is null or s.store_id = $4)
              and ($5::int is null or s.seller_id = $5)
            group by si.description
            order by total ${dir}
            limit 80`,
            params,
          )
        ).map((r) => [String(r.description), num(r.qty), num(r.total), num(r.cost), num(r.profit)]);
        return pack({
          title,
          columns: ["Produto", "Qtd", "Faturamento", "Custo", "Lucro"],
          rows,
          kinds: ["text", "qty", "money", "money", "money"],
          chart: {
            kind: "bar",
            data: rows
              .slice(0, 8)
              .map((r) => ({ name: String(r[0]), value: num(r[2]) })),
          },
        });
      }

      if (type === "abc") {
        const raw = (
          await sql.query<Row>(
            `select si.description,
                  sum(${ITEM_NET} - coalesce(ret.returned_amount,0)) as total,
                  sum(si.quantity - coalesce(ret.returned_qty,0)) as qty
             from sale_items si join sales s on s.id = si.sale_id
             ${RETURN_BY_ITEM}
            where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
              and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
              and ($4::int is null or s.store_id = $4)
              and ($5::int is null or s.seller_id = $5)
            group by si.description
            order by total desc`,
            params,
          )
        ).map((r) => ({ name: String(r.description), total: num(r.total), qty: num(r.qty) }));
        const grand = raw.reduce((a, r) => a + r.total, 0);
        let acc = 0;
        const rows = raw.map((r) => {
          acc += r.total;
          const share = grand ? (r.total / grand) * 100 : 0;
          const cum = grand ? (acc / grand) * 100 : 0;
          const klass = cum <= 80 ? "A" : cum <= 95 ? "B" : "C";
          return [r.name, r.qty, r.total, share, cum, klass] as (string | number)[];
        });
        const count = (k: string) => rows.filter((r) => r[5] === k).length;
        return pack({
          title: "Curva ABC de produtos",
          columns: ["Produto", "Qtd", "Faturamento", "%", "% acum.", "Classe"],
          rows,
          kinds: ["text", "qty", "money", "pct", "pct", "text"],
          kpis: [
            { label: "Classe A", value: String(count("A")), hint: "até 80% da receita" },
            { label: "Classe B", value: String(count("B")), hint: "80–95%" },
            { label: "Classe C", value: String(count("C")), hint: "cauda" },
            { label: "Faturamento", value: formatBRL(grand) },
          ],
          chart: {
            kind: "bar",
            data: [
              {
                name: "Classe A",
                value: rows.filter((r) => r[5] === "A").reduce((a, r) => a + num(r[2]), 0),
              },
              {
                name: "Classe B",
                value: rows.filter((r) => r[5] === "B").reduce((a, r) => a + num(r[2]), 0),
              },
              {
                name: "Classe C",
                value: rows.filter((r) => r[5] === "C").reduce((a, r) => a + num(r[2]), 0),
              },
            ],
          },
        });
      }

      if (type === "categoria") {
        const rows = (
          await sql.query<Row>(
            `select coalesce(c.name,'Sem categoria') as name,
                  sum(si.quantity - coalesce(ret.returned_qty,0)) as qty,
                  sum(${ITEM_NET} - coalesce(ret.returned_amount,0)) as total
             from sale_items si
             join sales s on s.id = si.sale_id
             join products p on p.id = si.product_id
             left join categories c on c.id = p.category_id
             ${RETURN_BY_ITEM}
            where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
              and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
              and ($4::int is null or s.store_id = $4)
              and ($5::int is null or s.seller_id = $5)
            group by 1 order by total desc`,
            params,
          )
        ).map((r) => [String(r.name), num(r.qty), num(r.total)]);
        return pack({
          title: "Vendas por categoria",
          columns: ["Categoria", "Qtd", "Faturamento"],
          rows,
          kinds: ["text", "qty", "money"],
          chart: { kind: "bar", data: rows.map((r) => ({ name: String(r[0]), value: num(r[2]) })) },
        });
      }

      if (type === "cliente") {
        const rows = (
          await sql.query<Row>(
            `select coalesce(c.name,'Consumidor') as name, count(*)::int as n,
                  sum(s.total - coalesce(ret.returned_revenue,0)) as total,
                  avg(s.total - coalesce(ret.returned_revenue,0)) as ticket
             from sales s left join customers c on c.id = s.customer_id
             ${RETURN_BY_SALE}
            where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
              and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
              and ($4::int is null or s.store_id = $4)
              and ($5::int is null or s.seller_id = $5)
            group by 1 order by total desc limit 80`,
            params,
          )
        ).map((r) => [String(r.name), num(r.n), num(r.total), num(r.ticket)]);
        return pack({
          title: "Ranking de clientes",
          columns: ["Cliente", "Compras", "Total", "Ticket médio"],
          rows,
          totals: { 3: ratioCol(rows, 2, 1) },
          kinds: ["text", "qty", "money", "money"],
          chart: {
            kind: "bar",
            data: rows
              .slice(0, 8)
              .map((r) => ({ name: String(r[0]), value: num(r[2]) })),
          },
        });
      }

      if (type === "lucro" || type === "margem") {
        const rows = (
          await sql.query<Row>(
            `select to_char(s.sold_at::date,'YYYY-MM-DD') as d,
                  sum(s.total - coalesce(ret.returned_revenue,0)) as total,
                  sum(s.cost_total - coalesce(ret.returned_cost,0)) as cost,
                  sum((s.total - coalesce(ret.returned_revenue,0)) - (s.cost_total - coalesce(ret.returned_cost,0))) as profit
             from sales s
             ${RETURN_BY_SALE}
            where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
              and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
              and ($4::int is null or s.store_id = $4)
              and ($5::int is null or s.seller_id = $5)
            group by 1 order by 1`,
            params,
          )
        ).map((r) => {
          const total = num(r.total);
          const cost = num(r.cost);
          const profit = num(r.profit);
          return [String(r.d), total, cost, profit, total ? (profit / total) * 100 : 0];
        });
        const rev = sumCol(rows, 1);
        const prof = sumCol(rows, 3);
        return pack({
          title: "Lucro e margem",
          columns: ["Período", "Faturamento", "CMV", "Lucro", "Margem %"],
          rows,
          kinds: ["date", "money", "money", "money", "pct"],
          kpis: [
            { label: "Faturamento", value: formatBRL(rev) },
            { label: "CMV", value: formatBRL(sumCol(rows, 2)) },
            { label: "Lucro bruto", value: formatBRL(prof) },
            { label: "Margem", value: rev ? formatPct((prof / rev) * 100) : "0%" },
          ],
          chart: {
            kind: "area",
            data: eachYmd(data.from, data.to).map((name) => ({
              name,
              value: num(rows.find((r) => r[0] === name)?.[3]),
            })),
          },
        });
      }

      if (type === "dre") {
        /*
        `subtotal` precisa descontar devolucao igual `revenue`/`cost` --
        senao "Receita de vendas" - "Descontos" nao bate com "Receita
        liquida" na propria tabela do DRE sempre que ha devolucao parcial
        no periodo (subtotal - desconto = total, e total ja sai liquido de
        devolucao). Reproduzido ao vivo: venda de R$200 com devolucao
        parcial de R$100 mostrava Receita de vendas R$200 - Descontos R$0
        = R$200, mas Receita liquida R$100 -- as duas primeiras linhas do
        proprio relatorio nao reconciliavam com a terceira.
      */
        const [s] = await sql.query<{
          revenue: string | number;
          disc: string | number;
          cost: string | number;
          subtotal: string | number;
        }>(
          `select coalesce(sum(s.total - coalesce(ret.returned_revenue,0)),0) as revenue,
                coalesce(sum(s.discount),0) as disc,
                coalesce(sum(s.cost_total - coalesce(ret.returned_cost,0)),0) as cost,
                coalesce(sum(s.subtotal - coalesce(ret.returned_revenue,0)),0) as subtotal
           from sales s
           ${RETURN_BY_SALE}
          where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial') and s.deleted_at is null
            and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
            and ($4::int is null or s.store_id = $4)
            and ($5::int is null or s.seller_id = $5)`,
          params,
        );
        const [ex] = await sql.query<{ v: string | number }>(
          `select coalesce(sum(amount),0) as v from expenses
          where company_id = $1 and deleted_at is null
            and spent_at >= $2::date and spent_at <= $3::date
            and ($4::int is null or store_id = $4)`,
          params.slice(0, 4),
        );
        const net = num(s?.revenue);
        const disc = num(s?.disc);
        const subtotal = num(s?.subtotal);
        const cost = num(s?.cost);
        const gross = net - cost;
        const expenses = num(ex?.v);
        const result = gross - expenses;
        const rows: (string | number)[][] = [
          ["Receita de vendas", subtotal],
          ["Descontos concedidos", disc],
          ["Receita líquida", net],
          ["CMV (custo das mercadorias)", cost],
          ["Lucro bruto", gross],
          ["Despesas operacionais", expenses],
          ["Resultado do período", result],
        ];
        return pack({
          title: "DRE simplificado",
          columns: ["Conta", "Valor"],
          rows,
          kinds: ["text", "money"],
          kpis: [
            { label: "Receita líquida", value: formatBRL(net) },
            {
              label: "Lucro bruto",
              value: formatBRL(gross),
              hint: net ? formatPct((gross / net) * 100) : undefined,
            },
            { label: "Despesas", value: formatBRL(expenses) },
            { label: "Resultado", value: formatBRL(result) },
          ],
          chart: {
            kind: "bar",
            data: [
              { name: "Receita", value: net },
              { name: "CMV", value: cost },
              { name: "Despesas", value: expenses },
              { name: "Resultado", value: result },
            ],
          },
        });
      }

      if (type === "pagamento") {
        const rows = (
          await sql.query<Row>(
            // p.amount (nao s.total): o que entrou de verdade por forma de
            // pagamento no checkout, e devolucao nao desfaz o pagamento
            // original -- so devolvida_parcial entra no filtro, sem descontar
            // nada, pra parar de sumir a venda inteira da mistura.
            `select p.method, count(*)::int as n, sum(p.amount) as total
             from payments p join sales s on s.id = p.sale_id
            where s.company_id = $1 and s.status in ('finalizada','devolvida_parcial')
              and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
              and ($4::int is null or s.store_id = $4)
              and ($5::int is null or s.seller_id = $5)
            group by p.method order by total desc`,
            params,
          )
        ).map((r) => [payLabel(String(r.method)), num(r.n), num(r.total)]);
        return pack({
          title: "Mix de pagamentos",
          columns: ["Forma", "Operações", "Valor"],
          rows,
          kinds: ["text", "qty", "money"],
          chart: { kind: "bar", data: rows.map((r) => ({ name: String(r[0]), value: num(r[2]) })) },
        });
      }

      if (type === "estoque" || type === "minimo") {
        const rows = (
          await sql.query<Row>(
            `select p.name, v.color, v.size, i.quantity, st.name as store,
                  greatest(i.min_stock, p.min_stock) as min_stock,
                  coalesce(v.cost, p.cost) as cost
             from inventories i
             join product_variants v on v.id = i.variant_id
             join products p on p.id = v.product_id
             join stores st on st.id = i.store_id
            where i.company_id = $1 and p.deleted_at is null
              -- "> 0": igual ao card de estoque baixo do Dashboard (insight.ts).
              -- Sem minimo configurado (0 e 0), quantidade 0 nao e "abaixo do
              -- minimo" -- e ausencia de minimo. Sem este guard, variante sem
              -- minimo e sem estoque entrava no relatorio que o Dashboard,
              -- do mesmo jeito, decide que nao e pendencia.
              and ($2::text <> 'minimo' or (
                i.quantity <= greatest(i.min_stock, p.min_stock)
                and greatest(i.min_stock, p.min_stock) > 0
              ))
              and ($3::int is null or i.store_id = $3)
            order by p.name`,
            [cid, type, storeId],
          )
        ).map((r) => [
          String(r.name),
          String(r.color ?? "—"),
          String(r.size ?? "—"),
          num(r.quantity),
          num(r.min_stock),
          num(r.cost) * num(r.quantity),
          String(r.store),
        ]);
        return pack({
          title: type === "minimo" ? "Estoque abaixo do mínimo" : "Posição de estoque",
          columns: ["Produto", "Cor", "Tam.", "Qtd", "Mínimo", "Valor a custo", "Loja"],
          rows,
          // O minimo e de cada item; somado, nao diz nada.
          totals: { 4: null },
          ...(type === "minimo"
            ? {
                kpis: [
                  { label: "Itens abaixo do mínimo", value: String(rows.length) },
                  {
                    label: "Peças para voltar ao mínimo",
                    value: formatQty(rows.reduce((a, r) => a + Math.max(0, num(r[4]) - num(r[3])), 0)),
                  },
                ],
              }
            : {}),
          kinds: ["text", "text", "text", "qty", "qty", "money", "text"],
        });
      }

      if (type === "giro") {
        const days = prevWindow(data.from, data.to).days;
        const soldSql = `coalesce((select sum(si.quantity - coalesce(
                              (select sum(ri.quantity) from return_items ri where ri.sale_item_id = si.id), 0))
                            from sale_items si
                            join sales s on s.id = si.sale_id
                           where si.variant_id = v.id and s.status in ('finalizada','devolvida_parcial')
                             and s.company_id = $1
                             and s.sold_at >= $2::date and s.sold_at < ($3::date + interval '1 day')
                             and ($4::int is null or s.store_id = $4)),0)`;
        const rows = (
          await sql.query<Row>(
            `select concat_ws(' · ', p.name, nullif(v.color, ''), nullif(v.size, '')) as name,
                  coalesce(sum(i.quantity),0) as stock,
                  ${soldSql} as sold
             from product_variants v
             join products p on p.id = v.product_id
             left join inventories i on i.variant_id = v.id and ($4::int is null or i.store_id = $4)
            where v.company_id = $1 and p.deleted_at is null and v.deleted_at is null
            group by v.id, p.name
            having ${soldSql} > 0
            order by sold desc
            limit 80`,
            params.slice(0, 4),
          )
        ).map((r) => {
          const stock = num(r.stock);
          const sold = num(r.sold);
          const giro = stock > 0 ? sold / stock : sold > 0 ? sold : 0;
          /*
          Direto (estoque * dias / vendidos), nao `days / giro`: pra quem
          vendeu TUDO que tinha (estoque zerado), `giro` cai no fallback
          acima (vira o proprio `sold`, so pra nao sumir da lista) e
          `days / giro` saia como `dias / vendidos` -- um numero de dias
          de cobertura POSITIVO pra quem tem ZERO peca na prateleira. Com
          zero estoque a cobertura so pode ser zero, e e exatamente o que
          a formula direta ja da (stock=0 no numerador), sem precisar de
          caso especial.
        */
          const cover = stock > 0 && sold > 0 ? (stock * days) / sold : 0;
          // Duas casas no giro e dia inteiro na cobertura: "53,667 dias" e precisao que o dado nao tem.
          return [String(r.name), stock, sold, Math.round(giro * 100) / 100, Math.round(cover)];
        });
        return pack({
          title: "Giro de estoque",
          columns: ["Produto", "Estoque", "Vendidos", "Giro", "Dias de cobertura"],
          rows,
          kinds: ["text", "qty", "qty", "qty", "qty"],
          kpis: [
            { label: "Itens com venda", value: String(rows.length) },
            { label: "Dias do período", value: String(days) },
          ],
        });
      }

      if (type === "pagar" || type === "receber") {
        const table = type === "pagar" ? "accounts_payable" : "accounts_receivable";
        const openExpr = type === "pagar" ? "amount - paid_amount" : "amount - received_amount";
        const rows = (
          await sql.query<Row>(
            `select description, due_date, amount, ${openExpr} as open_amt, status from ${table}
            where company_id = $1 and deleted_at is null
              and due_date >= $2::date and due_date <= $3::date
              and ($4::int is null or store_id = $4)
            order by due_date`,
            [cid, data.from, data.to, storeId],
          )
        ).map((r) => [
          String(r.description),
          String(r.due_date),
          num(r.amount),
          num(r.open_amt),
          ACCOUNT_STATUS_LABELS[String(r.status)] ?? String(r.status),
        ]);
        return pack({
          title: type === "pagar" ? "Contas a pagar" : "Contas a receber",
          columns: ["Descrição", "Vencimento", "Valor", "Em aberto", "Status"],
          rows,
          kinds: ["text", "date", "money", "money", "text"],
        });
      }

      if (type === "aging") {
        const rec = await sql.query<Row>(
          `select description, due_date, amount - received_amount as open_amt
           from accounts_receivable
          where company_id = $1 and deleted_at is null and status in ('pendente','parcial','vencido')
            and amount - received_amount > 0.009
            and ($2::int is null or store_id = $2)`,
          [cid, storeId],
        );
        const pay = await sql.query<Row>(
          `select description, due_date, amount - paid_amount as open_amt
           from accounts_payable
          where company_id = $1 and deleted_at is null and status in ('pendente','parcial','vencido')
            and amount - paid_amount > 0.009
            and ($2::int is null or store_id = $2)`,
          [cid, storeId],
        );
        const bucket = (due: string) => {
          const d = new Date(`${String(due).slice(0, 10)}T12:00:00`);
          const today = new Date();
          today.setHours(12, 0, 0, 0);
          const diff = Math.floor((today.getTime() - d.getTime()) / 86400000);
          if (diff <= 0) return "A vencer";
          if (diff <= 30) return "1–30 dias";
          if (diff <= 60) return "31–60 dias";
          if (diff <= 90) return "61–90 dias";
          return "90+ dias";
        };
        const rows = [
          ...rec.map((r) => [
            "Receber",
            String(r.description),
            String(r.due_date),
            num(r.open_amt),
            bucket(String(r.due_date)),
          ]),
          ...pay.map((r) => [
            "Pagar",
            String(r.description),
            String(r.due_date),
            num(r.open_amt),
            bucket(String(r.due_date)),
          ]),
        ];
        const order = ["A vencer", "1–30 dias", "31–60 dias", "61–90 dias", "90+ dias"];
        const faixas = (tipo: string) =>
          order.map((name) => ({
            name,
            value: rows.filter((r) => r[0] === tipo && r[4] === name).reduce((a, r) => a + num(r[3]), 0),
          }));
        return pack({
          title: "Aging de títulos",
          columns: ["Tipo", "Descrição", "Vencimento", "Saldo", "Faixa"],
          rows,
          kinds: ["text", "text", "date", "money", "text"],
          kpis: [
            { label: "A receber", value: formatBRL(rec.reduce((a, r) => a + num(r.open_amt), 0)) },
            { label: "A pagar", value: formatBRL(pay.reduce((a, r) => a + num(r.open_amt), 0)) },
            {
              label: "Vencidos 90+",
              value: formatBRL(
                rows.filter((r) => r[4] === "90+ dias").reduce((a, r) => a + num(r[3]), 0),
              ),
            },
          ],
          // Uma lista por tipo: o grafico somava o que a loja tem a receber com
          // o que tem a pagar, um total que nao quer dizer nada.
          chart: {
            kind: "pair",
            groups: [
              { label: "A receber", data: faixas("Receber") },
              { label: "A pagar", data: faixas("Pagar") },
            ],
          },
        });
      }

      if (type === "comissao") {
        const raw = await sql.query<Row>(
          /*
          Mesmo vazamento de loja do relatorio "vendedor" (ver comentario
          abaixo) e dos cards de comissao do Dashboard (insight.ts): sem
          o join com `sales` pra filtrar por `store_id`, trocar de loja no
          seletor do topo nao mudava este relatorio -- "Comissoes" sempre
          somava as DUAS lojas juntas.
        */
          `select sl.id as seller_id, sl.name, s.number, coalesce(c.note, cr.name, 'Padrão') as rule_name,
                c.percent, c.amount, coalesce(c.net_amount, c.amount) as net_amount,
                coalesce(c.tax_inss,0)+coalesce(c.tax_irrf,0)+coalesce(c.tax_iss,0)+coalesce(c.tax_other,0) as tax_total,
                c.status
           from commissions c
           join sellers sl on sl.id = c.seller_id
           left join sales s on s.id = c.sale_id
           left join commission_rules cr on cr.id = c.rule_id
          where c.company_id = $1
            and c.created_at >= $2::date and c.created_at < ($3::date + interval '1 day')
            and ($4::int is null or s.store_id = $4)
            and ($5::int is null or sl.id = $5)
          order by c.created_at desc`,
          params,
        );
        const rows = raw.map((r) => [
          String(r.name),
          r.number != null ? String(r.number) : "—",
          String(r.rule_name ?? "Padrão"),
          num(r.percent),
          num(r.amount),
          num(r.tax_total),
          num(r.net_amount),
          commStatus(String(r.status)),
        ]);
        const pending = rows.filter((r) => r[7] === "Pendente").reduce((a, r) => a + num(r[6]), 0);
        const paid = rows.filter((r) => r[7] === "Pago").reduce((a, r) => a + num(r[6]), 0);
        // Agrupado pelo ID do vendedor, nao pelo nome: nada impede dois
        // vendedores com o mesmo nome (sellers.name nao e unico), e agrupar
        // por nome somaria a comissao dos dois num bar so do grafico --
        // mesma classe do bug achado no painel de NCM (listNcmPendingFn).
        const bySeller = new Map<number, { name: string; value: number }>();
        for (const r of raw) {
          const id = num(r.seller_id);
          const g = bySeller.get(id) ?? { name: String(r.name), value: 0 };
          g.value += num(r.net_amount);
          bySeller.set(id, g);
        }
        return pack({
          title: "Comissões",
          columns: [
            "Vendedor",
            "Venda",
            "Regra",
            "Percentual",
            "Bruto",
            "Impostos",
            "Líquido",
            "Status",
          ],
          rows,
          kinds: ["text", "text", "text", "pct", "money", "money", "money", "text"],
          kpis: [
            { label: "Bruto", value: formatBRL(sumCol(rows, 4)) },
            { label: "Líquido", value: formatBRL(sumCol(rows, 6)) },
            { label: "Pendente (líq.)", value: formatBRL(pending) },
            { label: "Pago (líq.)", value: formatBRL(paid) },
          ],
          chart: {
            kind: "bar",
            data: [...bySeller.values()],
          },
        });
      }

      if (type === "retencoes") {
        // Mesmo vazamento do tipo "comissao" acima: sem o storeId,
        // loadRetentionGuide somava as duas lojas juntas (ver retention.ts).
        const guide = await loadRetentionGuide(sql, cid, data.from, data.to, sellerId, storeId);
        const rows = guide.rows.map((r) => [
          r.sellerName,
          r.regimeLabel,
          r.document ? formatDoc(r.document) : "—",
          r.gross,
          r.inss,
          r.irrf,
          r.iss,
          r.other,
          r.net,
          r.employerInss,
          r.employerFgts,
        ]);
        return pack({
          title: "Retenções de comissão",
          columns: [
            "Vendedor",
            "Regime",
            "CPF/CNPJ",
            "Bruto",
            "INSS",
            "IRRF",
            "ISS",
            "Outros",
            "Líquido",
            "INSS patronal",
            "FGTS",
          ],
          rows,
          kinds: [
            "text",
            "text",
            "text",
            "money",
            "money",
            "money",
            "money",
            "money",
            "money",
            "money",
            "money",
          ],
          kpis: [
            { label: "Folha líquida", value: formatBRL(guide.totals.net) },
            { label: "Retido na fonte", value: formatBRL(guide.totals.withheld) },
            { label: "GPS (INSS)", value: formatBRL(guide.totals.gps) },
            { label: "Custo da loja", value: formatBRL(guide.totals.cost) },
          ],
          chart: {
            kind: "bar",
            data: [
              { name: "INSS", value: guide.totals.inss },
              { name: "IRRF", value: guide.totals.irrf },
              { name: "ISS", value: guide.totals.iss },
              { name: "Outros", value: guide.totals.other },
              { name: "Patronal", value: guide.totals.employerInss },
              { name: "FGTS", value: guide.totals.employerFgts },
            ].filter((d) => d.value > 0.009),
          },
        });
      }

      /*
      Quebra de caixa por operador.

      O periodo filtra pelo FECHAMENTO (closed_at), nao pela abertura: a
      diferenca nasce quando se conta, e um turno aberto dia 30 e fechado dia
      1 pertence ao mes em que foi conferido. O filtro converte o parametro
      (closed_at >= $2::date) em vez da coluna, pra o indice parcial de
      cash_registers continuar servindo.
    */
      if (type === "quebra") {
        const turnos = await sql.query<Row>(
          `select coalesce(ua.name, r.user_id) as operador,
                r.difference_amount, r.expected_amount, r.difference_reason,
                r.expected_revealed_at, r.user_id, r.closed_by
           from cash_registers r
           left join "user" ua on ua.id = r.user_id
          where r.company_id = $1 and r.status = 'closed'
            and r.closed_at >= $2::date and r.closed_at < ($3::date + interval '1 day')
            and ($4::int is null or r.store_id = $4)
          order by r.closed_at desc`,
          [cid, data.from, data.to, storeId],
        );

        const linhas = summarizeBreaks(
          turnos.map((t) => ({
            operador: t.operador == null ? "" : String(t.operador),
            operadorId: t.user_id == null ? "" : String(t.user_id),
            diff: num(t.difference_amount),
            explicada: t.difference_reason != null,
            cego: t.expected_revealed_at == null,
            fechadoPeloDono: t.closed_by == null || String(t.closed_by) === String(t.user_id),
            movimento: Math.abs(num(t.expected_amount)),
          })),
        );
        const totais = totalBreaks(linhas);

        const rows = linhas.map((o) => [
          o.operador,
          o.turnos,
          o.comDiferenca,
          o.faltas,
          o.sobras,
          o.desvio,
          o.desvioPorTurno,
          o.desvioPct,
          o.maiorFalta,
          o.liquido,
          o.semExplicar,
        ]);

        /*
        KPIs escritos a mao, nao pelo autoKpis: somar "desvio por turno" e
        "% do movimento" entre operadores nao significa nada, e um total
        sem sentido no topo de um relatorio sobre dinheiro e pior que
        nenhum -- alguem acaba usando.
      */
        const kpis: ReportKpi[] = [
          {
            label: "Desvio total",
            value: formatBRL(totais.desvio),
            hint: "soma dos erros, sem deixar falta cancelar sobra",
          },
          { label: "Faltou", value: formatBRL(totais.faltas) },
          { label: "Sobrou", value: formatBRL(totais.sobras) },
          {
            label: "Resultado líquido",
            value: formatBRL(totais.liquido),
            hint: "quanto faltou no caixa — não mede acerto",
          },
          { label: "Turnos conferidos", value: String(totais.turnos) },
        ];
        if (totais.semExplicar > 0) {
          kpis.push({
            label: "Sem explicação",
            value: String(totais.semExplicar),
            hint: "diferenças acima da tolerância que ninguém justificou",
          });
        }
        if (totais.fechadosPorOutro > 0) {
          kpis.push({
            label: "Fechados por outro",
            value: String(totais.fechadosPorOutro),
            hint: "quem trabalhou o turno não foi quem contou — atribuição mais fraca",
          });
        }

        return pack({
          title: "Quebra de caixa por operador",
          columns: [
            "Operador",
            "Turnos",
            "Com diferença",
            "Faltou",
            "Sobrou",
            "Desvio",
            "Desvio/turno",
            "% do movimento",
            "Maior falta",
            "Líquido",
            "Sem explicar",
          ],
          rows,
          kinds: [
            "text",
            "qty",
            "qty",
            "money",
            "money",
            "money",
            "money",
            "pct",
            "money",
            "money",
            "qty",
          ],
          kpis,
          // Ranking pelo DESVIO, que e o que o relatorio existe pra apontar.
          chart: { kind: "bar", data: linhas.map((o) => ({ name: o.operador, value: o.desvio })) },
        });
      }

      return empty("Relatório", ["Info"], ["text"]);
    });
  });
