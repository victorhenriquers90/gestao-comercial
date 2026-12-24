import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { CASH_DIFFERENCE_TOLERANCE, registerAgeLabel } from "@/lib/cash-count";
import { APP_NAME } from "@/lib/constants";
import { formatBRL, plural } from "@/lib/format";
import { assertCan, can, isRole, type Role, DEFAULT_DISCOUNT_LIMIT } from "@/lib/permissions";
import { num } from "@/lib/utils";
import { assertStore, audit, boundStoreId, requireTenant } from "./context";
import { acceptInvite, findOpenInvite } from "./invite-gate";
import { getSql } from "@/lib/db";
import { hashInviteToken, inviteExpiry, newInviteToken } from "@/lib/invite";
import { INVITE_COOKIE, INVITE_TTL_DAYS, PENDING_COMPANY_COOKIE } from "@/lib/invite-constants";
import { deleteCookie, setCookie } from "@tanstack/react-start/server";
import { dump, type Row } from "@/lib/json";
import { ftsPrefix, prefixLike } from "@/lib/search";
import { onlyDigits, parseCnpj } from "@/lib/document";
import { clampIss, ISS_DEFAULT } from "@/lib/tax";
import { isTaxRegime } from "@/lib/nfce";
import {
  optionalLine,
  parseCursor,
  parseUf,
  requireIsoDate,
  requireLine,
  requireRange,
  sanitizeCode,
  sanitizeImageUrl,
  sanitizeMultiline,
} from "@/lib/sanitize";

const AUDIT_PAGE_SIZE = 40;

export const getTenantFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { tenant } = await requireTenant(context.userId);
    return tenant;
  });

export const globalSearchFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { q: string }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    const q = data.q.trim();
    if (q.length < 2) return [] as { type: string; id: number; title: string; subtitle: string; href: string }[];
    const like = prefixLike(q);
    const fts = ftsPrefix(q);
    const contains = `%${q}%`;
    // So entra na busca de telefone com 4+ digitos (igual listCustomersFn):
    // null desarma a clausula sem precisar compor o SQL condicionalmente.
    const phoneDigits = onlyDigits(q).length >= 4 ? onlyDigits(q) : null;
    // A busca global devolvia as cinco secoes para QUALQUER papel autenticado:
    // era o unico caminho de leitura sem assertCan, e furava o que as telas
    // barram. Um "Operador de PDV" (so pdv.sell, pdv.discount, customers.read,
    // cash.read, cash.write) recebia por aqui nome/SKU de produto, razao social
    // de fornecedor e numero/total de venda e de compra -- justamente o que o
    // papel nao pode ler, "nem no menu nem no servidor". Cada secao agora so e
    // consultada se o papel tiver a permissao correspondente; clientes segue
    // aparecendo para o PDV porque customers.read faz parte do papel.
    const podeProdutos = can(tenant.role, "products.read");
    const podeClientes = can(tenant.role, "customers.read");
    const podeFornecedores = can(tenant.role, "suppliers.read");
    const podeVendas = can(tenant.role, "sales.read");
    const podeCompras = can(tenant.role, "purchases.read");
    const products = !podeProdutos ? [] : await sql<{ id: number; name: string; sku: string | null; barcode: string | null }>`
      select id, name, sku, barcode from products
      where company_id = ${tenant.companyId} and deleted_at is null
        and (
          sku = ${q} or barcode = ${q} or internal_code = ${q}
          or lower(name) like ${like} or lower(coalesce(sku,'')) like ${like}
          or to_tsvector('simple', coalesce(name,'')) @@ to_tsquery('simple', ${fts})
          or name ilike ${contains}
        )
      order by name limit 6
    `;
    const customers = !podeClientes ? [] : await sql<{ id: number; name: string; document: string | null }>`
      select id, name, document from customers
      where company_id = ${tenant.companyId} and deleted_at is null
        and (
          document = ${q} or phone = ${q}
          or lower(name) like ${like} or lower(coalesce(phone,'')) like ${like}
          or to_tsvector('simple', coalesce(name,'')) @@ to_tsquery('simple', ${fts})
          or name ilike ${contains}
          or (${phoneDigits}::text is not null and regexp_replace(coalesce(phone,''), '\\D', '', 'g') like ('%' || ${phoneDigits} || '%'))
        )
      limit 5
    `;
    const suppliers = !podeFornecedores ? [] : await sql<{ id: number; legal_name: string; trade_name: string | null }>`
      select id, legal_name, trade_name from suppliers
      where company_id = ${tenant.companyId} and deleted_at is null
        and (
          document = ${q}
          or lower(legal_name) like ${like} or lower(coalesce(trade_name,'')) like ${like}
          or to_tsvector('simple', coalesce(legal_name,'') || ' ' || coalesce(trade_name,'')) @@ to_tsquery('simple', ${fts})
          or legal_name ilike ${contains} or trade_name ilike ${contains}
        )
      limit 4
    `;
    const presa = boundStoreId(tenant);
    // Sem sales.store (caixa) so acha venda que ele mesmo registrou.
    const soPropriasVendas = can(tenant.role, "sales.store") ? null : tenant.userId;
    const sales = !podeVendas ? [] : await sql<{ id: number; number: number; total: string | number }>`
      select id, number, total from sales
      where company_id = ${tenant.companyId} and deleted_at is null
        and (cast(number as text) = ${q} or cast(id as text) = ${q})
        and (${soPropriasVendas}::text is null or user_id = ${soPropriasVendas})
        and (${presa}::int is null or store_id = ${presa})
      limit 4
    `;
    const purchases = !podeCompras ? [] : await sql<{ id: number; number: number; total: string | number }>`
      select id, number, total from purchases
      where company_id = ${tenant.companyId} and deleted_at is null
        and (cast(number as text) = ${q} or cast(id as text) = ${q})
        and (${presa}::int is null or store_id = ${presa})
      limit 3
    `;
    return [
      ...products.map((p) => ({
        type: "produto",
        id: p.id,
        title: p.name,
        subtitle: p.sku || p.barcode || "Produto",
        href: `/app/produtos?id=${p.id}`,
      })),
      ...customers.map((c) => ({
        type: "cliente",
        id: c.id,
        title: c.name,
        subtitle: c.document || "Cliente",
        href: `/app/clientes?id=${c.id}`,
      })),
      ...suppliers.map((s) => ({
        type: "fornecedor",
        id: s.id,
        title: s.trade_name || s.legal_name,
        subtitle: "Fornecedor",
        href: `/app/fornecedores?id=${s.id}`,
      })),
      ...sales.map((s) => ({
        type: "venda",
        id: s.id,
        title: `Venda nº ${s.number}`,
        subtitle: formatBRL(num(s.total)),
        href: `/app/vendas?id=${s.id}`,
      })),
      ...purchases.map((p) => ({
        type: "compra",
        id: p.id,
        title: `Pedido nº ${p.number}`,
        subtitle: formatBRL(num(p.total)),
        href: `/app/compras?id=${p.id}`,
      })),
    ];
  });

export const listNotificationsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    /*
      Cada aviso so sai pra quem pode abrir a tela dele. Sem isto o sino era um
      caminho de leitura sem permissao: o operador de PDV recebia o total em
      atraso dos clientes e as vendas canceladas pelos colegas. Quem e preso a
      uma loja (`presa`) so recebe o que e dela.
    */
    const presa = boundStoreId(tenant);
    const veEstoque = can(tenant.role, "stock.read");
    const veFinanceiro = can(tenant.role, "finance.read");
    const veCaixa = can(tenant.role, "cash.write");
    const veVendas = can(tenant.role, "sales.store");
    const veCrm = can(tenant.role, "crm.write");
    const low = !veEstoque ? [] : await sql<{ n: number }>`
      select count(*)::int as n from inventories i
      join product_variants v on v.id = i.variant_id
      join products p on p.id = v.product_id
      where i.company_id = ${tenant.companyId} and p.deleted_at is null
        and (${presa}::int is null or i.store_id = ${presa})
        and i.quantity <= greatest(i.min_stock, p.min_stock) and greatest(i.min_stock, p.min_stock) > 0
    `;
    const overduePay = !veFinanceiro ? [] : await sql<{ n: number }>`
      select count(*)::int as n from accounts_payable
      where company_id = ${tenant.companyId} and deleted_at is null
        and status in ('pendente','parcial') and due_date < current_date
        and (${presa}::int is null or store_id = ${presa})
    `;
    /*
      Cobranca do CLIENTE, nao repasse de cartao.

      O aviso anterior contava todo recebivel vencido. Agora que a venda no
      cartao tambem gera recebivel, isso encheria o sino de 'atraso' da
      adquirente -- que nao e cobranca, e conciliacao: ninguem liga pra
      maquininha pedindo o dinheiro. Fica so o que uma PESSOA deve.
    */
    const recVencido = !veFinanceiro ? [] : await sql<{ n: number; v: string | number }>`
      select count(*)::int as n, coalesce(sum(amount - received_amount), 0) as v
        from accounts_receivable
       where company_id = ${tenant.companyId} and deleted_at is null
         and status in ('pendente','parcial') and origin <> 'cartao'
         and customer_id is not null and due_date < current_date
         and (${presa}::int is null or store_id = ${presa})
    `;
    /*
      'Vence hoje' tem aviso proprio: e o unico dia em que o telefonema
      ainda EVITA o atraso, em vez de cobrar um que ja aconteceu. Sem ele o
      sino so avisa quando ja e tarde.
    */
    const recHoje = !veFinanceiro ? [] : await sql<{ n: number; v: string | number }>`
      select count(*)::int as n, coalesce(sum(amount - received_amount), 0) as v
        from accounts_receivable
       where company_id = ${tenant.companyId} and deleted_at is null
         and status in ('pendente','parcial') and origin <> 'cartao'
         and customer_id is not null and due_date = current_date
         and (${presa}::int is null or store_id = ${presa})
    `;
    /*
      Diferenca de caixa sem explicacao.

      O fechamento cego produz um numero que alguem precisa justificar --
      e justificativa que fica "pra depois" nunca acontece. Aqui e estado,
      nao evento: some sozinho quando a explicacao entra, e enquanto nao
      entrar continua aparecendo todo dia pra quem abre o sistema.
    */
    const caixaDivergente = !veCaixa ? [] : await sql<{ n: number; v: string | number }>`
      select count(*)::int as n, coalesce(sum(abs(difference_amount)), 0) as v
        from cash_registers
       where company_id = ${tenant.companyId} and status = 'closed'
         and difference_reason is null
         and abs(difference_amount) > ${CASH_DIFFERENCE_TOLERANCE}
         and (${presa}::int is null or store_id = ${presa})
    `;
    /*
      Caixa que atravessou o dia sem fechar.

      Conferencia cega nao conserta caixa que nao fecha: enquanto segue
      aberto, o esperado vai somando dias e a gaveta nao -- e cada dia a
      mais apaga a chance de saber QUANDO o dinheiro sumiu.

      Filtro pelo PARAMETRO convertido (opened_at < current_date), nao pela
      coluna (opened_at::date < current_date): assim o indice de
      cash_registers ainda serve. Mesmo resultado -- current_date vira meia-
      noite de hoje no fuso da sessao, e abrir antes disso e ter aberto em
      outro dia.
    */
    const caixaVelho = !veCaixa ? [] : await sql<{ n: number; dias: number }>`
      select count(*)::int as n,
             coalesce(max(current_date - opened_at::date), 0)::int as dias
        from cash_registers
       where company_id = ${tenant.companyId} and status = 'open'
         and opened_at < current_date::timestamptz
         and (${presa}::int is null or store_id = ${presa})
    `;
    /*
      Pendencia fiscal: nota valida pra venda que nao existe mais.

      Some sozinha quando o cancelamento sai ou quando alguem resolve pelo
      contador -- e enquanto nao sai, continua aparecendo. Um documento
      fiscal torto que ninguem ve e um problema que so aparece na
      fiscalizacao, quando ja nao da pra consertar barato.
    */
    const fiscalPendente = !veVendas ? [] : await sql<{ n: number }>`
      select count(*)::int as n from sales
       where company_id = ${tenant.companyId} and deleted_at is null
         and nfce_pendencia is not null
         and (${presa}::int is null or store_id = ${presa})
    `;
    // join customers ... deleted_at is null: sem isto, excluir o cliente
    // nunca fechava a tarefa dele -- o sininho continuava avisando um
    // follow-up vencido de alguem que nao existe mais no cadastro.
    const dueTasks = !veCrm ? [] : await sql<{ n: number }>`
      select count(*)::int as n from crm_tasks t
      join customers c on c.id = t.customer_id and c.deleted_at is null
      where t.company_id = ${tenant.companyId} and t.done_at is null
        and t.due_at is not null and t.due_at < now() + interval '1 day'
    `;
    const stored = !veVendas ? [] : await sql<{
      id: number;
      kind: string;
      title: string;
      body: string | null;
      href: string | null;
      created_at: string;
    }>`
      select id, kind, title, body, href, created_at from notifications
      where company_id = ${tenant.companyId} and read_at is null
        and (${presa}::int is null or store_id is null or store_id = ${presa})
      order by created_at desc limit 12
    `;
    /*
      `dismissible` separa os dois tipos de aviso que convivem aqui.

      Os derivados (estoque baixo, cobranca, tarefas) sao ESTADO: somem
      quando o problema acaba, e nao ha o que marcar como lido. Os
      armazenados sao EVENTO e se dispensam. Sem essa marca, o botao
      "Limpar" aparecia mesmo quando so havia derivados -- e nao limpava
      nada, porque nao havia nada pra limpar.
    */
    const items: {
      id: string;
      title: string;
      body: string;
      href: string;
      kind: string;
      dismissible: boolean;
    }[] = [];
    if (num(low[0]?.n) > 0) {
      items.push({
        id: "low",
        kind: "estoque",
        title: "Estoque baixo",
        body: `${plural(num(low[0]!.n), "item", "itens")} no ponto de reposição${presa == null && tenant.stores.length > 1 ? ", somando todas as lojas" : ""}.`,
        href: "/app/estoque?filtro=baixo",
        dismissible: false,
      });
    }
    if (num(overduePay[0]?.n) > 0) {
      items.push({
        id: "ap",
        kind: "financeiro",
        title: "Contas vencidas",
        body: `${plural(num(overduePay[0]!.n), "conta a pagar vencida", "contas a pagar vencidas")}.`,
        href: "/app/financeiro",
        dismissible: false,
      });
    }
    if (num(recHoje[0]?.n) > 0) {
      items.push({
        id: "cob-hoje",
        kind: "financeiro",
        title: "Parcelas vencendo hoje",
        body: `${plural(num(recHoje[0]!.n), "parcela", "parcelas")} de cliente, ${formatBRL(num(recHoje[0]?.v))}. Hoje ainda dá pra evitar o atraso.`,
        href: "/app/financeiro?tab=cobranca",
        dismissible: false,
      });
    }
    if (num(recVencido[0]?.n) > 0) {
      items.push({
        id: "cob-vencido",
        kind: "financeiro",
        title: "Cobrança em atraso",
        body: `${plural(num(recVencido[0]!.n), "parcela de cliente vencida", "parcelas de cliente vencidas")}, ${formatBRL(num(recVencido[0]?.v))}.`,
        href: "/app/financeiro?tab=cobranca",
        dismissible: false,
      });
    }
    if (num(caixaDivergente[0]?.n) > 0) {
      items.push({
        id: "caixa-dif",
        kind: "financeiro",
        title: "Diferença de caixa sem explicação",
        body: `${plural(num(caixaDivergente[0]!.n), "fechamento", "fechamentos")}, ${formatBRL(num(caixaDivergente[0]?.v))} no total.`,
        href: "/app/caixa",
        dismissible: false,
      });
    }
    if (num(caixaVelho[0]?.n) > 0) {
      const dias = num(caixaVelho[0]?.dias);
      items.push({
        id: "caixa-aberto",
        kind: "financeiro",
        title: "Caixa aberto desde outro dia",
        body:
          `${plural(num(caixaVelho[0]!.n), "caixa", "caixas")} sem fechar, o mais antigo ${registerAgeLabel(dias)}. ` +
          "Enquanto não fechar, o esperado soma todos esses dias e a conferência do turno deixa de existir.",
        href: "/app/caixa",
        dismissible: false,
      });
    }
    if (num(fiscalPendente[0]?.n) > 0) {
      items.push({
        id: "fiscal-pend",
        kind: "financeiro",
        title: "Pendência fiscal",
        body: `${plural(num(fiscalPendente[0]!.n), "venda", "vendas")} com nota fiscal divergente do que foi vendido.`,
        href: "/app/vendas",
        dismissible: false,
      });
    }
    if (num(dueTasks[0]?.n) > 0) {
      items.push({
        id: "crm",
        kind: "crm",
        title: "Tarefas do CRM",
        body: `${plural(num(dueTasks[0]!.n), "follow-up vencido ou para hoje", "follow-ups vencidos ou para hoje")}.`,
        href: "/app/crm",
        dismissible: false,
      });
    }
    for (const n of stored) {
      items.push({
        id: String(n.id),
        kind: n.kind,
        title: n.title,
        body: n.body ?? "",
        href: n.href ?? "/app",
        dismissible: true,
      });
    }
    return items;
  });

export const getSettingsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    const [company] = await sql<Row>`
      select id, name, trade_name, document, email, phone, address, city, state, zip, logo_url,
             ie, tax_regime
      from companies where id = ${tenant.companyId}
    `;
    const settings = await sql<Row>`select * from company_settings where company_id = ${tenant.companyId}`;
    // Equipe e convites so para quem pode ver gente. O resto do retorno
    // (empresa, settings, lojas) fica aberto de proposito: o PDV depende dele
    // para montar o comprovante e ler allow_negative_stock, entao fechar a
    // funcao inteira quebraria a venda. Antes, sem separar, o operador de PDV
    // recebia nome, e-mail, papel e limite de desconto de cada colega.
    const podeVerEquipe = can(tenant.role, "users.read");
    const members = !podeVerEquipe ? [] : await sql<{
      id: number;
      user_id: string;
      role: string;
      discount_limit: string | number | null;
      is_active: boolean;
      name: string | null;
      email: string | null;
      store_id: number | null;
    }>`
      select m.id, m.user_id, m.role, m.discount_limit, m.is_active, u.name, u.email, m.store_id
      from memberships m
      left join "user" u on u.id = m.user_id
      where m.company_id = ${tenant.companyId}
      order by m.is_active desc, m.id
    `;
    const invites = !podeVerEquipe
      ? []
      : await sql<Row>`
          select id, email as label, role, store_id, created_at, expires_at,
                 (token_hash is null or expires_at <= now()) as vencido
            from pending_invites
           where company_id = ${tenant.companyId} and accepted_at is null
           order by created_at desc
        `;
    const stores = await sql<Row>`
      select id, name, code, phone, address, city, state, zip, is_active
      from stores where company_id = ${tenant.companyId} and deleted_at is null
    `;
    return dump({
      company: company ?? null,
      settings: settings[0] ?? null,
      members: members.map((m) => ({
        id: m.id,
        user_id: m.user_id,
        role: m.role,
        discount_limit: m.discount_limit == null ? null : num(m.discount_limit),
        is_active: m.is_active,
        name: m.name,
        email: m.email,
        store_id: m.store_id,
      })),
      invites,
      stores,
      appName: APP_NAME,
    });
  });

export const saveCompanyFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      name: string;
      tradeName?: string;
      document?: string;
      email?: string;
      phone?: string;
      address?: string;
      city?: string;
      state?: string;
      zip?: string;
      logoUrl?: string | null;
      printHeader?: string;
      printFooter?: string;
      receiptMessage?: string;
      allowNegativeStock?: boolean;
      issRate?: number;
      issWithhold?: boolean;
      ie?: string;
      taxRegime?: string;
      nfceEnabled?: boolean;
    }) => ({
      ...d,
      name: requireLine(d.name, "Nome da loja"),
      tradeName: optionalLine(d.tradeName) ?? undefined,
      document: parseCnpj(d.document) ?? undefined,
      email: optionalLine(d.email, 120) ?? undefined,
      phone: sanitizeCode(d.phone, 32) ?? undefined,
      address: optionalLine(d.address, 200) ?? undefined,
      city: optionalLine(d.city, 80) ?? undefined,
      state: parseUf(d.state),
      zip: sanitizeCode(d.zip, 16) ?? undefined,
      logoUrl: sanitizeImageUrl(d.logoUrl),
      printHeader: sanitizeMultiline(d.printHeader, 500) ?? undefined,
      printFooter: sanitizeMultiline(d.printFooter, 500) ?? undefined,
      receiptMessage: sanitizeMultiline(d.receiptMessage, 500) ?? undefined,
      ie: sanitizeCode(d.ie, 20) ?? undefined,
      taxRegime: isTaxRegime(d.taxRegime) ? d.taxRegime : undefined,
    }),
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "settings.write");
    // Dados da empresa, configuracoes e auditoria gravam juntos ou nao gravam.
    return sql.transaction(async (sql) => {
      // `ie` grava DIRETO, como todo campo de texto abaixo -- nao mais
      // coalesce(novo, ie). O formulario (configuracoes.tsx) sempre manda
      // "ie" (campo controlado), entao "" so vira undefined quando o usuario
      // limpa o campo de proposito. Com o coalesce antigo essa limpeza nunca
      // gravava: o valor velho voltava sempre, e a IE so podia ser TROCADA,
      // nunca apagada -- uma empresa que vira isenta ficava presa com a
      // inscricao antiga pra sempre. `tax_regime` mantem o coalesce: vem de
      // um <select> fechado, "undefined" ali significa "algo inesperado",
      // nao "usuario limpou de proposito".
      await sql`
        update companies set
          name = ${data.name},
          trade_name = ${data.tradeName ?? null},
          document = ${data.document ?? null},
          email = ${data.email ?? null},
          phone = ${data.phone ?? null},
          address = ${data.address ?? null},
          city = ${data.city ?? null},
          state = ${data.state ?? null},
          zip = ${data.zip ?? null},
          logo_url = ${data.logoUrl ?? null},
          ie = ${data.ie ?? null},
          tax_regime = coalesce(${data.taxRegime ?? null}, tax_regime),
          updated_at = now()
        where id = ${tenant.companyId}
      `;
      const [cur] = await sql<{
        iss_rate: string | number | null;
        iss_withhold: boolean | null;
        nfce_enabled: boolean | null;
      }>`
        select iss_rate, iss_withhold, nfce_enabled from company_settings where company_id = ${tenant.companyId}
      `;
      const issRate = data.issRate != null ? clampIss(data.issRate) : cur?.iss_rate == null ? ISS_DEFAULT : clampIss(cur.iss_rate);
      const issWithhold = data.issWithhold != null ? data.issWithhold : cur?.iss_withhold !== false;
      const nfceEnabled = data.nfceEnabled != null ? data.nfceEnabled : cur?.nfce_enabled === true;
      await sql`
        insert into company_settings (
          company_id, print_header, print_footer, receipt_message, allow_negative_stock, iss_rate, iss_withhold,
          nfce_enabled
        )
        values (
          ${tenant.companyId}, ${data.printHeader ?? null}, ${data.printFooter ?? null}, ${data.receiptMessage ?? null},
          ${Boolean(data.allowNegativeStock)}, ${issRate}, ${issWithhold}, ${nfceEnabled}
        )
        on conflict (company_id) do update set
          print_header = excluded.print_header,
          print_footer = excluded.print_footer,
          receipt_message = excluded.receipt_message,
          allow_negative_stock = excluded.allow_negative_stock,
          iss_rate = excluded.iss_rate,
          nfce_enabled = excluded.nfce_enabled,
          iss_withhold = excluded.iss_withhold,
          updated_at = now()
      `;
      await audit(sql, tenant, "update", "company", tenant.companyId, null, { name: data.name });
      return { ok: true };
    });
  });

export const saveStoreFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      id?: number;
      name: string;
      code?: string;
      phone?: string;
      address?: string;
      city?: string;
      state?: string;
      zip?: string;
    }) => ({
      id: d.id,
      name: requireLine(d.name, "Nome da loja", 120),
      // undefined = campo nao enviado (mantem o gravado); null = apagado de proposito.
      code: d.code === undefined ? undefined : sanitizeCode(d.code, 20),
      phone: d.phone === undefined ? undefined : sanitizeCode(d.phone, 32),
      address: d.address === undefined ? undefined : optionalLine(d.address, 200),
      city: d.city === undefined ? undefined : optionalLine(d.city, 80),
      state: d.state === undefined ? undefined : (parseUf(d.state) ?? null),
      zip: d.zip === undefined ? undefined : sanitizeCode(d.zip, 16),
    }),
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "settings.write");
    type StoreFields = {
      name: string;
      code: string | null;
      phone: string | null;
      address: string | null;
      city: string | null;
      state: string | null;
      zip: string | null;
    };
    // Duas lojas com o mesmo nome (ou codigo) aparecem iguais nos seletores e
    // nos relatorios por loja: ninguem distingue qual e qual.
    const sameName = await sql<{ id: number }>`
      select id from stores
      where company_id = ${tenant.companyId} and deleted_at is null
        and id <> ${data.id ?? 0} and lower(name) = lower(${data.name})
    `;
    if (sameName.length) throw new Error("Já existe uma loja com esse nome.");
    if (data.code) {
      const sameCode = await sql<{ id: number }>`
        select id from stores
        where company_id = ${tenant.companyId} and deleted_at is null
          and id <> ${data.id ?? 0} and lower(code) = lower(${data.code})
      `;
      if (sameCode.length) throw new Error("Já existe uma loja com esse código.");
    }
    if (data.id) {
      const [cur] = await sql<StoreFields>`
        select name, code, phone, address, city, state, zip from stores
        where id = ${data.id} and company_id = ${tenant.companyId} and deleted_at is null
      `;
      if (!cur) throw new Error("Loja não encontrada.");
      const next: StoreFields = {
        name: data.name,
        code: data.code === undefined ? cur.code : data.code,
        phone: data.phone === undefined ? cur.phone : data.phone,
        address: data.address === undefined ? cur.address : data.address,
        city: data.city === undefined ? cur.city : data.city,
        state: data.state === undefined ? cur.state : data.state,
        zip: data.zip === undefined ? cur.zip : data.zip,
      };
      await sql`
        update stores set name = ${next.name}, code = ${next.code}, phone = ${next.phone},
          address = ${next.address}, city = ${next.city}, state = ${next.state},
          zip = ${next.zip}, updated_at = now()
        where id = ${data.id} and company_id = ${tenant.companyId}
      `;
      await audit(sql, tenant, "update", "store", data.id, cur, next);
      return { id: data.id };
    }
    const [row] = await sql<{ id: number }>`
      insert into stores (company_id, name, code, phone, address, city, state, zip)
      values (${tenant.companyId}, ${data.name}, ${data.code ?? null}, ${data.phone ?? null}, ${data.address ?? null}, ${data.city ?? null}, ${data.state ?? null}, ${data.zip ?? null})
      returning id
    `;
    await audit(sql, tenant, "create", "store", row!.id, null, { name: data.name });
    return { id: row!.id };
  });

/*
  Fechar loja: nao existia NENHUM jeito de tirar uma loja do caminho -- uma
  vez criada, ficava pra sempre em todo seletor "Loja" do sistema (PDV,
  Produtos, Compras, Financeiro, Metas...), mesmo que o negocio tivesse
  fechado aquele ponto de verdade. `deleted_at` ja existia na tabela e
  `requireTenant`/`assertStore` ja filtram por ele em todo lugar que
  importa -- faltava so o caminho de escrita.

  Dois jeitos de travar que nao tem como contornar depois (por isso recusa
  em vez de fechar e deixar quebrado):
  - Ultima loja ativa: sem nenhuma loja restante, `defaultStoreId` (em
    `requireTenant`) cai pra `0` -- PDV, vendas, caixa, tudo que depende de
    uma loja valida trava pra empresa inteira.
  - Caixa aberto na loja: a gaveta ficaria aberta e inalcancavel (a loja
    some do seletor, ninguem mais consegue abrir a tela de Caixa daquela
    loja pra fechar o que ja estava aberto).

  Nao apaga nada: vendas, estoque, caixas e metas antigos da loja continuam
  no banco com o `store_id` original -- so somem dos seletores de loja
  ATIVA (os mesmos que ja escondiam loja de outra empresa). Um relatorio
  que ja faz join com `sales`/`stores` sem filtrar `deleted_at` ainda mostra
  o nome da loja fechada no historico; só não aparece mais como opção pra
  filtrar daqui pra frente.
*/
export const closeStoreFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id: number }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "settings.write");
    return sql.transaction(async (sql) => {
      /*
        Trava TODA loja ativa da empresa, em ordem de id, nao so a que esta
        fechando -- mesmo raciocinio do updateMemberFn logo abaixo (guarda
        de "nao pode chegar a zero" depende do conjunto inteiro, nao so da
        linha que muda). Sem isto: empresa com 2 lojas ativas, duas
        chamadas concorrentes fechando a loja A e a loja B cada uma ve
        "ainda tem 2" antes da outra commitar, as duas passam, a empresa
        fica sem loja nenhuma.
      */
      const ativas = await sql<{ id: number; name: string }>`
        select id, name from stores
        where company_id = ${tenant.companyId} and deleted_at is null
        order by id
        for update
      `;
      const cur = ativas.find((s) => s.id === data.id);
      if (!cur) throw new Error("Loja não encontrada.");
      if (ativas.length <= 1) {
        throw new Error("Não é possível fechar a única loja ativa da empresa.");
      }
      const [caixaAberto] = await sql<{ id: number }>`
        select id from cash_registers
        where company_id = ${tenant.companyId} and store_id = ${data.id} and status = 'open'
        limit 1
      `;
      if (caixaAberto) {
        throw new Error("Esta loja tem um caixa aberto. Feche o caixa antes de fechar a loja.");
      }
      await sql`
        update stores set deleted_at = now(), updated_at = now()
        where id = ${data.id} and company_id = ${tenant.companyId}
      `;
      await audit(sql, tenant, "close", "store", data.id, { name: cur.name }, null);
      return { ok: true };
    });
  });

/*
  Convite = link com token. Antes o convite casava pelo e-mail (ou, se ja
  existisse conta com aquele e-mail, entrava direto na empresa) -- e como o
  cadastro nao confere posse do e-mail, quem cadastrasse o endereco
  primeiro levava o papel convidado. O token so aparece aqui, uma vez; no
  banco fica o hash.
*/
export const inviteMemberFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { label?: string; role: string; storeId?: number | null }) => ({
    ...d,
    label: optionalLine(d.label, 120) ?? "",
  }))
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "users.write");
    const role: Role = isRole(data.role) ? data.role : "vendedor";
    // Sem loja = acesso a empresa inteira (mesma convencao de
    // updateMemberFn). `acceptInvite` (invite-gate.ts) ja le este campo e
    // grava em memberships.store_id ao aceitar -- so faltava a invite em
    // si poder carregar um valor.
    const storeId = data.storeId ?? null;
    if (storeId != null) await assertStore(sql, tenant, storeId);
    const token = newInviteToken();
    const [row] = await sql<{ id: number }>`
      insert into pending_invites (company_id, email, role, store_id, invited_by, token_hash, expires_at)
      values (${tenant.companyId}, ${data.label}, ${role}, ${storeId}, ${tenant.userId},
              ${hashInviteToken(token)}, ${inviteExpiry().toISOString()})
      returning id
    `;
    await audit(sql, tenant, "invite", "membership", row!.id, null, { role, label: data.label, storeId });
    return { token, expiresInDays: INVITE_TTL_DAYS };
  });

// Link perdido ou vencido: gera outro. O antigo para de valer na hora.
export const renewInviteFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id: number }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "users.write");
    const token = newInviteToken();
    const [row] = await sql<{ id: number }>`
      update pending_invites
         set token_hash = ${hashInviteToken(token)}, expires_at = ${inviteExpiry().toISOString()}
       where id = ${data.id} and company_id = ${tenant.companyId} and accepted_at is null
      returning id
    `;
    if (!row) throw new Error("Convite não encontrado ou já aceito.");
    await audit(sql, tenant, "renew", "invite", data.id, null, null);
    return { token, expiresInDays: INVITE_TTL_DAYS };
  });

export const revokeInviteFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id: number }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "users.write");
    await sql`
      delete from pending_invites
       where id = ${data.id} and company_id = ${tenant.companyId} and accepted_at is null
    `;
    await audit(sql, tenant, "revoke", "invite", data.id, null, null);
    return { ok: true };
  });

/**
 * Guarda o nome da loja escolhido no formulario de cadastro, ANTES do
 * signUp.email() -- sem login ainda, mesmo momento do `openInviteFn`
 * abaixo. Chamado antes de proposito: o login.tsx tem um efeito que navega
 * sozinho pra /app assim que a sessao fica logada, sem esperar nada que o
 * `onEmail` ainda esteja fazendo -- guardando o nome num cookie (em vez de
 * mandar direto numa chamada que `ensureTenant` so olharia DEPOIS do
 * signUp), o nome fica pronto pra QUALQUER requisicao que crie a empresa
 * primeiro, nao importa qual delas vence a corrida.
 */
export const stashCompanyNameFn = createServerFn({ method: "POST" })
  .validator((d: { companyName: string }) => ({
    companyName: requireLine(d.companyName, "Nome da loja"),
  }))
  .handler(async ({ data }) => {
    setCookie(PENDING_COMPANY_COOKIE, data.companyName, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 1800,
    });
    return { ok: true };
  });

/**
 * Abre o link de convite: sem login (quem chega ainda nao tem conta).
 * Guarda o token num cookie httpOnly -- e dali que o cadastro (hook do
 * Better Auth) e o primeiro acesso a /app o leem. Devolve so o que a tela
 * precisa pra dizer "voce foi convidado para X como Y".
 */
export const openInviteFn = createServerFn({ method: "POST" })
  .validator((d: { token: string }) => d)
  .handler(async ({ data }) => {
    const sql = await getSql();
    const inv = await findOpenInvite(sql, data.token);
    if (!inv) throw new Error("Convite inválido ou expirado. Peça um novo link ao administrador.");
    setCookie(INVITE_COOKIE, data.token, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 86_400,
    });
    return { companyName: inv.companyName, role: inv.role, label: inv.label };
  });

// Quem ja tem conta e esta logado abre o link: aceita na hora.
export const acceptInviteFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { token: string }) => d)
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await acceptInvite(sql, context.userId, data.token);
    try {
      deleteCookie(INVITE_COOKIE, { path: "/" });
    } catch {
      // sem cookie pra limpar
    }
    return { ok: true };
  });

export const listAuditFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { before?: number; userId?: string; from?: string; to?: string }) => ({
    before: parseCursor(d.before),
    userId: d.userId || undefined,
    from: d.from ? requireIsoDate(d.from, "Data inicial") : undefined,
    to: d.to ? requireIsoDate(d.to, "Data final") : undefined,
  }))
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "audit.read");
    // Cursor por id (não offset): registro novo entrando enquanto o dono
    // navega não repete nem pula linha. Busca 41 para saber se há mais.
    // Os filtros (usuário, período) convivem com o cursor: cada um checa
    // "não veio" antes de comparar, então o mesmo cursor de página funciona
    // com ou sem filtro ativo -- só muda o que entra no `where`.
    const rows = await sql<Row>`
      select a.id, a.user_id, u.name as user_name, a.action, a.entity, a.entity_id,
             a.before_data, a.after_data, a.created_at
      from audit_logs a
      left join "user" u on u.id = a.user_id
      where a.company_id = ${tenant.companyId}
        and (${data.before ?? null}::bigint is null or a.id < ${data.before ?? null}::bigint)
        and (${data.userId ?? null}::text is null or a.user_id = ${data.userId ?? null}::text)
        and (${data.from ?? null}::date is null or a.created_at >= ${data.from ?? null}::date)
        and (${data.to ?? null}::date is null or a.created_at < (${data.to ?? null}::date + interval '1 day'))
      order by a.id desc
      limit ${AUDIT_PAGE_SIZE + 1}
    `;
    const page = rows.slice(0, AUDIT_PAGE_SIZE);
    const hasMore = rows.length > AUDIT_PAGE_SIZE;
    return dump({ rows: page, nextBefore: hasMore ? Number(page[page.length - 1]!.id) : null });
  });

export const markNotificationReadFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { id?: number }) => d)
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    // Dispensar vale pra empresa toda, entao so dispensa quem recebe o aviso
    // (mesma regra do listNotificationsFn).
    assertCan(tenant.role, "sales.store");
    const presa = boundStoreId(tenant);
    if (data.id) {
      await sql`
        update notifications set read_at = now()
        where id = ${data.id} and company_id = ${tenant.companyId} and read_at is null
          and (${presa}::int is null or store_id is null or store_id = ${presa})
      `;
    } else {
      await sql`
        update notifications set read_at = now()
        where company_id = ${tenant.companyId} and read_at is null
          and (${presa}::int is null or store_id is null or store_id = ${presa})
      `;
    }
    return { ok: true };
  });

export const updateMemberFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (d: {
      id: number;
      role?: string;
      discountLimit?: number | null;
      isActive?: boolean;
      storeId?: number | null;
    }) => d,
  )
  .handler(async ({ context, data }) => {
    const { sql, tenant } = await requireTenant(context.userId);
    assertCan(tenant.role, "users.write");
    // Quem tem users.write e admin (unica role com essa permissao), entao
    // sempre passa pelo assertStore -- nao ha como um papel restrito
    // atribuir loja a ninguem por aqui.
    if (data.storeId != null) await assertStore(sql, tenant, data.storeId);
    return sql.transaction(async (sql) => {
      /*
        Trava, numa consulta so, o alvo E todo admin ativo da empresa -- nao
        so a linha que esta mudando.

        A contagem "ainda sobra admin?" depende de TODAS as linhas de admin,
        nao so da que esta sendo editada: travar so o alvo nao impede duas
        chamadas concorrentes rebaixando/desativando DOIS admins DIFERENTES
        ao mesmo tempo, cada uma vendo "ainda tem 2" antes da outra
        commitar -- a empresa fica sem admin nenhum sem o servidor notar
        (mesma classe de corrida ja corrigida no limite de credito do
        cliente, em commerce.ts).

        Ordem de id igual nas duas pontas evita deadlock: as duas chamadas
        tentam travar o MESMO conjunto na MESMA ordem, entao uma sempre
        espera a outra terminar em vez de cada uma travar metade do
        conjunto e truncar a outra.
      */
      const rows = await sql<{
        id: number;
        user_id: string;
        role: string;
        is_active: boolean;
        discount_limit: string | number | null;
        store_id: number | null;
      }>`
        select id, user_id, role, is_active, discount_limit, store_id from memberships
        where company_id = ${tenant.companyId}
          and (id = ${data.id} or (role = 'admin' and is_active = true))
        order by id
        for update
      `;
      const member = rows.find((r) => r.id === data.id);
      if (!member) throw new Error("Usuário não encontrado.");
      if (data.isActive === false && member.user_id === tenant.userId) {
        throw new Error("Você não pode desativar a si mesmo.");
      }
      // O que nao veio no pedido fica como esta. Antes `isActive ?? true`
      // reativava quem estivesse desativado a cada troca de papel, e o limite de
      // desconto voltava ao padrao do papel mesmo sem o papel mudar.
      const role = data.role && isRole(data.role) ? data.role : member.role;
      const isActive = data.isActive ?? member.is_active;
      if (member.is_active && member.role === "admin" && (role !== "admin" || !isActive)) {
        const admins = rows.filter((r) => r.role === "admin" && r.is_active).length;
        if (admins <= 1) throw new Error("Mantenha ao menos um administrador.");
      }
      // Mesmo padrao do commissionPct (party.ts): sem isto, um valor gigante
      // ou negativo gravado em discount_limit vira a UNICA trava do servidor
      // contra desconto ilimitado no PDV (checkoutFn compara discPct contra
      // isto) -- gigante libera desconto sem fim, negativo trava QUALQUER
      // venda daquele operador, mesmo sem desconto nenhum.
      const limit =
        data.discountLimit != null
          ? requireRange(data.discountLimit, "Limite de desconto", 0, 100)
          : role === member.role && member.discount_limit != null
            ? member.discount_limit
            : DEFAULT_DISCOUNT_LIMIT[role as Role];
      // undefined = mantem a loja atual; null = libera pra empresa inteira
      // (mesma convencao de "ausente guarda, presente e vazio apaga" ja
      // usada em saveCustomerFn/saveSupplierFn) -- so que aqui "vazio" e
      // um valor valido de verdade (acesso amplo), nao um campo em branco.
      const storeId = data.storeId === undefined ? member.store_id : data.storeId;
      await sql`
        update memberships
           set role = ${role},
               discount_limit = ${limit},
               is_active = ${isActive},
               store_id = ${storeId}
         where id = ${member.id} and company_id = ${tenant.companyId}
      `;
      await audit(
        sql,
        tenant,
        "update",
        "membership",
        member.id,
        { role: member.role, isActive: member.is_active, storeId: member.store_id },
        { role, limit, isActive, storeId },
      );
      return { ok: true };
    });
  });
