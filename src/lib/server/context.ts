import { dbSource, getSql, getTenantSql, type Sql } from "@/lib/db";
import { demoSeedEnabled } from "@/lib/demo-seed";
import { INVITE_COOKIE, NO_ACCESS_MESSAGE, PENDING_COMPANY_COOKIE, multiTenantEnabled } from "@/lib/invite-constants";
import { DEFAULT_DISCOUNT_LIMIT, isRole, type Role } from "@/lib/permissions";
import { num } from "@/lib/utils";
import { seedCompany } from "./seed";

export type StoreRef = { id: number; name: string; city: string | null };

export type Tenant = {
  userId: string;
  userName: string;
  userEmail: string | null;
  companyId: number;
  companyName: string;
  tradeName: string | null;
  document: string | null;
  role: Role;
  discountLimit: number;
  defaultStoreId: number;
  /**
   * `memberships.store_id` cru, sem o fallback que `defaultStoreId` aplica.
   *
   * `defaultStoreId` sempre resolve pra um numero concreto (cai na primeira
   * loja da empresa quando `store_id` e null) -- certo pro valor inicial do
   * seletor, errado pra decidir quem so pode mexer na propria loja: um null
   * aqui significa "acesso a empresa inteira", e `defaultStoreId` apagaria
   * essa diferenca. Ver `assertStore`.
   */
  homeStoreId: number | null;
  stores: StoreRef[];
};

export async function requireTenant(userId: string): Promise<{ sql: Sql; tenant: Tenant }> {
  const sql = await getSql();
  const convite = await readInviteCookie();
  const nomeLoja = await readPendingCompanyName();
  try {
    const tenant = await ensureTenant(sql, userId, convite, nomeLoja);
    // `sql` cru so serve pra DESCOBRIR o tenant (loadTenant le `memberships`
    // por user_id, nao da pra saber o company_id por uma GUC que esse
    // proprio lookup ainda nao revelou). A partir daqui, todo mundo que usa
    // o retorno deste `requireTenant` passa a ter `app.company_id` definido
    // em toda instrucao (ver `getTenantSql`, db.ts) -- RLS nas tabelas de
    // negocio enxerga a mesma empresa que o filtro `where company_id = ...`
    // que o app ja escreve a mao, sem precisar mudar nenhum dos call-sites.
    return { sql: getTenantSql(sql, tenant.companyId), tenant };
  } finally {
    // Usado ou recusado, o cookie sai: um convite vencido preso nele
    // repetiria o mesmo erro em toda requisicao.
    if (convite) await clearInviteCookie();
    if (nomeLoja) await clearPendingCompanyName();
  }
}

/*
  import() dinamico, nao estatico: este arquivo chega ao bundle do
  navegador (via server/nfce.ts), e modulo so-de-servidor importado no topo
  quebra a pagina no carregamento. Mesmo padrao do gate-session.server.ts.
  Fora de uma requisicao (script, teste) nao ha cookie -- e nao e erro.
*/
async function readInviteCookie(): Promise<string | null> {
  try {
    const { getCookie } = await import("@tanstack/react-start/server");
    return getCookie(INVITE_COOKIE) ?? null;
  } catch {
    return null;
  }
}

async function clearInviteCookie(): Promise<void> {
  try {
    const { deleteCookie } = await import("@tanstack/react-start/server");
    deleteCookie(INVITE_COOKIE, { path: "/" });
  } catch {
    // idem
  }
}

async function readPendingCompanyName(): Promise<string | null> {
  try {
    const { getCookie } = await import("@tanstack/react-start/server");
    return getCookie(PENDING_COMPANY_COOKIE) ?? null;
  } catch {
    return null;
  }
}

async function clearPendingCompanyName(): Promise<void> {
  try {
    const { deleteCookie } = await import("@tanstack/react-start/server");
    deleteCookie(PENDING_COMPANY_COOKIE, { path: "/" });
  } catch {
    // idem
  }
}

/*
  Confere a loja E, de quebra, se quem esta chamando tem acesso a ela.

  `homeStoreId` nulo (admin tipicamente, mas vale pra qualquer papel sem
  loja fixa no cadastro) e acesso a empresa inteira -- mesma regra que o
  resto do sistema ja usa pra "sem filtro = tudo". Admin SEMPRE passa,
  mesmo com `homeStoreId` preenchido: o cadastro dele guarda a loja padrao
  do seletor, nao uma restricao -- o admin real do piloto tem
  `store_id = 7` (Loja Centro) e precisa continuar acessando a Loja
  Shopping tambem.

  Quem tem `homeStoreId` preenchido e nao e admin so passa pra ESSA loja.
  Pedir a loja errada (de proposito, trocando o seletor, ou por payload
  direto) recusa aqui -- unico ponto de entrada de `storeId` de quase todo
  modulo ja escrito (compras, estoque, caixa, PDV, financeiro), entao
  travar aqui cobre todos eles de uma vez.
*/
export async function assertStore(
  sql: Sql,
  tenant: Pick<Tenant, "companyId" | "role" | "homeStoreId">,
  storeId: number,
): Promise<void> {
  const rows = await sql<{ id: number }>`
    select id from stores
    where id = ${storeId} and company_id = ${tenant.companyId} and deleted_at is null
  `;
  if (!rows.length) throw new Error("Loja inválida para esta empresa.");
  if (tenant.role !== "admin" && tenant.homeStoreId != null && tenant.homeStoreId !== storeId) {
    throw new Error(OUTRA_LOJA);
  }
}

const OUTRA_LOJA = "Você só tem acesso à loja onde está cadastrado.";

/** Loja a que a pessoa esta presa, ou `null` = empresa inteira. Admin nunca e preso. */
export function boundStoreId(tenant: Pick<Tenant, "role" | "homeStoreId">): number | null {
  return tenant.role === "admin" ? null : tenant.homeStoreId;
}

/**
 * Loja que uma LEITURA deve filtrar.
 *
 * `assertStoreOptional` deixa passar `storeId` vazio, e nas leituras vazio
 * significa "todas": quem e preso a uma loja via a empresa inteira so por
 * omitir o campo. Aqui vazio vira a loja da pessoa. Para quem nao e preso,
 * nada muda (`company_id` ja barra loja de outra empresa).
 */
export function scopeStore(
  tenant: Pick<Tenant, "role" | "homeStoreId">,
  storeId: number | null | undefined,
): number | null {
  const presa = boundStoreId(tenant);
  if (presa == null) return storeId ?? null;
  if (storeId != null && storeId !== presa) throw new Error(OUTRA_LOJA);
  return presa;
}

/**
 * Para acao por ID (cancelar venda, baixar titulo...): o pedido nao traz
 * loja, entao quem manda e a loja GRAVADA no registro. Sem isto, um gerente
 * preso a loja 1 cancelava a venda da loja 2 so sabendo o numero.
 */
export function assertRecordStore(
  tenant: Pick<Tenant, "role" | "homeStoreId">,
  storeId: number | string | null | undefined,
): void {
  const presa = boundStoreId(tenant);
  if (presa != null && (storeId == null || Number(storeId) !== presa)) throw new Error(OUTRA_LOJA);
}

/**
 * Mesma regra do `assertStore`, mas pro caso comum de `storeId` opcional
 * (titulo/meta/vendedor sem loja = empresa inteira). Existia sete vezes
 * cada handler chamando `assertOwned(sql, tenant.companyId, "stores", ...)`
 * em vez disto -- `assertOwned` so confere que a loja e da empresa, nunca
 * olha `homeStoreId`, entao um papel preso a uma loja conseguia escrever
 * titulo/meta/comissao/vendedor em QUALQUER outra loja da mesma empresa.
 */
export async function assertStoreOptional(
  sql: Sql,
  tenant: Pick<Tenant, "companyId" | "role" | "homeStoreId">,
  storeId: number | null | undefined,
): Promise<void> {
  if (storeId == null) return;
  await assertStore(sql, tenant, storeId);
}

const OWNED = {
  customers: "Cliente inválido",
  sellers: "Vendedor inválido",
  suppliers: "Fornecedor inválido",
  brands: "Marca inválida",
  categories: "Categoria inválida",
  products: "Produto inválido",
  stores: "Loja inválida",
} as const;

// Qualquer conta nova ganha empresa propria no mesmo banco: um id vindo do
// cliente pode ser de outra empresa, e o join na leitura mostraria os dados dela.
export async function assertOwned(
  sql: Sql,
  companyId: number,
  table: keyof typeof OWNED,
  id: number | null | undefined,
): Promise<void> {
  if (id == null) return;
  const rows = await sql.query<{ id: number }>(
    `select id from ${table} where id = $1 and company_id = $2`,
    [id, companyId],
  );
  if (!rows.length) throw new Error(`${OWNED[table]} para esta empresa.`);
}

export async function assertVariants(
  sql: Sql,
  companyId: number,
  variantIds: number[],
): Promise<void> {
  /*
    Confere que cada variante citada pertence a esta empresa.

    Sem isto, `applyStockChange` cria a linha de inventario pelo id que
    chegou, sem perguntar de quem ele e: da pra referenciar a variante de
    OUTRA empresa e passar a ve-la nos joins de estoque e movimentacao, que
    trazem nome e detalhe do produto. A loja nao consegue alterar o estoque
    alheio (a linha nasce com o company_id de quem chamou), mas ve o que nao
    e dela -- e o mesmo tipo de vazamento que o globalSearch tinha.
  */
  const ids = [...new Set(variantIds.filter((id) => Number.isInteger(id)))];
  if (ids.length === 0) return;
  const rows = await sql.query<{ id: number }>(
    `select id from product_variants where company_id = $1 and id = any($2::int[])`,
    [companyId, ids],
  );
  if (rows.length !== ids.length) {
    throw new Error("Produto inválido para esta empresa.");
  }
}

export async function assertFreeDocument(
  sql: Sql,
  table: "customers" | "sellers" | "suppliers",
  companyId: number,
  document: string | null | undefined,
  exceptId: number | undefined,
  label: string,
): Promise<void> {
  if (!document) return;
  const rows = await sql.query<{ id: number }>(
    `select id from ${table}
      where company_id = $1 and document = $2 and deleted_at is null
        and ($3::int is null or id <> $3)
      limit 1`,
    [companyId, document, exceptId ?? null],
  );
  if (rows.length) throw new Error(`Já existe ${label} com este documento.`);
}

export async function nextNumber(sql: Sql, companyId: number, key: string): Promise<number> {
  const rows = await sql.query<{ value: number }>(
    `insert into company_counters (company_id, key, value)
     values ($1, $2, 1)
     on conflict (company_id, key)
     do update set value = company_counters.value + 1
     returning value`,
    [companyId, key],
  );
  return num(rows[0]?.value);
}

export async function audit(
  sql: Sql,
  tenant: Tenant,
  action: string,
  entity: string,
  entityId: string | number | null,
  before: unknown = null,
  after: unknown = null,
) {
  await sql.query(
    `insert into audit_logs (company_id, user_id, action, entity, entity_id, before_data, after_data)
     values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`,
    [
      tenant.companyId,
      tenant.userId,
      action,
      entity,
      entityId == null ? null : String(entityId),
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
    ],
  );
}

/** Edição só entra na trilha se algo mudou; salvar sem alterar nada não gera linha "alterou X" vazia. */
export async function auditUpdate(
  sql: Sql,
  tenant: Tenant,
  entity: string,
  entityId: string | number,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await audit(sql, tenant, "update", entity, entityId, before, after);
}

async function loadUser(sql: Sql, userId: string) {
  const rows = await sql<{ id: string; name: string; email: string | null }>`
    select id, name, email from "user" where id = ${userId}
  `;
  return rows[0] ?? { id: userId, name: "Usuário", email: null };
}

async function loadTenant(sql: Sql, userId: string): Promise<Tenant | null> {
  const rows = await sql<{
    company_id: number;
    company_name: string;
    trade_name: string | null;
    document: string | null;
    role: string;
    discount_limit: string | number | null;
    store_id: number | null;
  }>`
    select m.company_id, c.name as company_name, c.trade_name, c.document,
           m.role, m.discount_limit, m.store_id
    from memberships m
    join companies c on c.id = m.company_id
    where m.user_id = ${userId} and m.is_active = true and c.deleted_at is null
    order by m.id asc
    limit 1
  `;
  if (!rows.length) return null;
  const m = rows[0]!;
  // `stores` tem RLS (0046) e o `sql` daqui e o cru, sem empresa no escopo: em
  // producao isto voltava VAZIO e calado -- seletor de loja sumido, e loja 0
  // pra quem nao tem loja fixa. A empresa acabou de ser descoberta na consulta
  // acima, entao ja da pra escopar. (`memberships` e `companies` nao tem RLS.)
  const stores = await getTenantSql(sql, m.company_id)<StoreRef>`
    select id, name, city from stores
    where company_id = ${m.company_id} and deleted_at is null
    order by id
  `;
  const role: Role = isRole(m.role) ? m.role : "vendedor";
  const user = await loadUser(sql, userId);
  const discountLimit =
    m.discount_limit == null ? DEFAULT_DISCOUNT_LIMIT[role] : num(m.discount_limit);
  return {
    userId,
    userName: user.name,
    userEmail: user.email,
    companyId: m.company_id,
    companyName: m.company_name,
    tradeName: m.trade_name,
    document: m.document,
    role,
    discountLimit,
    defaultStoreId: m.store_id ?? stores[0]?.id ?? 0,
    homeStoreId: m.store_id,
    stores,
  };
}

export async function ensureTenant(
  sql: Sql,
  userId: string,
  inviteToken?: string | null,
  pendingCompanyName?: string | null,
): Promise<Tenant> {
  const existing = await loadTenant(sql, userId);
  if (existing) return existing;

  // Convite so pelo link (token). Casar pelo e-mail entregava o papel a
  // quem cadastrasse aquele endereco primeiro -- o cadastro nao confere
  // posse do e-mail.
  if (inviteToken) {
    const { acceptInvite } = await import("./invite-gate");
    await acceptInvite(sql, userId, inviteToken);
    const tenant = await loadTenant(sql, userId);
    if (tenant) return tenant;
  }

  // Empresa nova: no SaaS (`GC_MULTI_TENANT=1`, so Vercel) qualquer conta
  // sem convite ganha a propria empresa, mesmo com outras ja existindo --
  // e assim que um cliente novo se cadastra sozinho. Sem a flag (padrao,
  // toda instalacao on-premise), so no servidor vazio: e o dono instalando.
  // Antes da flag existir, qualquer conta sem convite ganhava empresa
  // propria no mesmo banco sempre -- virou bug numa instalacao de loja
  // unica (empresa extra por engano) e so foi fechado de vez pro caso
  // on-premise; o multi-tenant reabre exatamente essa porta, de proposito,
  // so onde a flag liga.
  const user = await loadUser(sql, userId);
  const firstName = user.name?.split(" ")[0] || "Minha";
  // Nome escolhido no cadastro (cookie, ver PENDING_COMPANY_COOKIE) tem
  // prioridade; so cai no nome inventado se o cookie nao chegou por algum
  // motivo (link direto pra /app sem passar pelo formulario, por exemplo).
  const companyName = pendingCompanyName?.trim() || `${firstName} Comércio`;
  const demo = demoSeedEnabled(dbSource, process.env.GC_DEMO_SEED);

  // Tudo numa transacao so, com lock consultivo por usuario logo no
  // inicio -- fecha duas falhas de uma vez, achadas numa auditoria de
  // isolamento (ver HANDOFF, item 122): (1) sem transacao, uma queda no
  // meio das insercoes (empresa criada, loja/membership nao) deixava uma
  // empresa orfa sem dono; (2) sem o lock, duas chamadas concorrentes pro
  // MESMO usuario sem convite (duplo clique, duas abas) passavam as duas
  // pela checagem de "servidor vazio" antes de qualquer uma commitar e
  // criavam DUAS empresas vazias pro mesmo usuario -- mesma familia de
  // corrida corrigida em `acceptInvite` (invite-gate.ts), mesma tecnica.
  const tenant = await sql.transaction(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${userId}))`;

    // Confere de novo DENTRO da transacao/lock: outra chamada concorrente
    // pode ter acabado de criar a empresa (via convite ou via este mesmo
    // caminho) enquanto esperava o lock.
    const existingLocked = await loadTenant(tx, userId);
    if (existingLocked) return existingLocked;

    const [{ n: empresas }] = await tx<{ n: number }>`select count(*)::int as n from companies`;
    if (Number(empresas) > 0 && !multiTenantEnabled(process.env.GC_MULTI_TENANT)) {
      throw new Error(NO_ACCESS_MESSAGE);
    }

    const [company] = await tx<{ id: number }>`
      insert into companies (name, trade_name, email)
      values (${companyName}, ${companyName}, ${user.email})
      returning id
    `;
    const companyId = company!.id;

    // Obrigatorio ANTES do primeiro insert em tabela com RLS (migrations
    // 0041-0047): sem isto, todo cadastro de empresa nova quebra com "new
    // row violates row-level security policy".
    await tx.query(`select set_config('app.company_id', $1, true)`, [String(companyId)]);

    // Sem demonstracao: uma loja so, sem cidade inventada -- endereco errado
    // aqui iria parar em cupom e nota. O dono completa em Configuracoes.
    const [store] = demo
      ? await tx<{ id: number }>`
          insert into stores (company_id, name, code, city, state)
          values (${companyId}, 'Loja Centro', 'LJ01', 'São Paulo', 'SP')
          returning id
        `
      : await tx<{ id: number }>`
          insert into stores (company_id, name, code)
          values (${companyId}, 'Loja principal', 'LJ01')
          returning id
        `;
    const storeId = store!.id;

    if (demo) {
      await tx`
        insert into stores (company_id, name, code, city, state)
        values (${companyId}, 'Loja Shopping', 'LJ02', 'São Paulo', 'SP')
      `;
    }

    await tx`
      insert into memberships (company_id, user_id, role, store_id)
      values (${companyId}, ${userId}, 'admin', ${storeId})
    `;

    // print_header comeca EM BRANCO, nao com o nome da empresa de novo: o
    // recibo (receipt.tsx) ja imprime `trade_name || name` como titulo;
    // duplicar aqui fazia toda loja nova imprimir o proprio nome duas vezes
    // (uma em CAIXA ALTA como titulo, outra embaixo igual) -- e, pior,
    // renomear a empresa depois em Configuracoes nao atualiza este campo
    // separado, entao o recibo passava a imprimir o nome NOVO como titulo
    // e o nome ANTIGO (inventado no cadastro) logo abaixo, como se fossem
    // duas coisas diferentes. Em branco, quem quiser uma segunda linha
    // (slogan, razao social) preenche de proposito em Configuracoes >
    // Impressao -- nunca mais um valor esquecido que ninguem escolheu.
    await tx`
      insert into company_settings (company_id, print_header, print_footer, receipt_message)
      values (
        ${companyId},
        null,
        'Obrigado pela preferência.',
        'Trocas em até 7 dias com nota fiscal.'
      )
    `;

    for (const kind of ["caixa", "banco", "pix", "cartao", "carteira"] as const) {
      const label =
        kind === "caixa"
          ? "Caixa da loja"
          : kind === "banco"
            ? "Conta corrente"
            : kind === "pix"
              ? "PIX"
              : kind === "cartao"
                ? "Maquininha"
                : "Carteira";
      await tx`
        insert into cash_accounts (company_id, store_id, name, kind, opening_balance)
        values (${companyId}, ${storeId}, ${label}, ${kind}, ${demo && kind === "caixa" ? 350 : 0})
      `;
    }

    if (demo) {
      await seedCompany(tx, {
        companyId,
        storeId,
        userId,
        companyName,
        userName: user.name,
      });
    }

    return loadTenant(tx, userId);
  });

  if (!tenant) throw new Error("Falha ao inicializar a empresa.");
  return tenant;
}
