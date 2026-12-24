/**
 * Roda os handlers REAIS de `src/lib/server/*.ts` contra as migrations REAIS,
 * num PGlite descartavel, com um papel comum (nao superusuario).
 *
 * Existe porque os dois pontos cegos do projeto moravam exatamente aqui:
 *
 * 1. RLS. O PGlite do `vite dev` conecta como superusuario, e superusuario
 *    ignora policy. Uma consulta fora do escopo da empresa funciona no
 *    desenvolvimento e volta VAZIA em producao (papel `app_rw`), sem erro.
 * 2. Fuso. A Neon roda em UTC; a maquina de quem desenvolve, em Brasilia.
 *
 * Aqui o banco imita producao nos dois: papel sem posse das tabelas e sessao
 * em UTC. So o que nao e regra de negocio e trocado: `createServerFn` (vira
 * uma funcao que valida e chama o handler) e o cookie da requisicao.
 *
 * Uso: `const h = await createHarness()` ANTES de importar qualquer modulo de
 * servidor (os ganchos de import sao instalados aqui), depois
 * `const { checkoutFn } = await h.load("commerce")`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Run, RunTransaction, Sql } from "../../db.ts";

const SRC = new URL("../../../", import.meta.url);
const MIGRATIONS = new URL("../../../../migrations/", import.meta.url);

const START_STUB = `
export function createServerFn() {
  let validate = (d) => d;
  const b = {
    middleware: () => b,
    validator: (v) => ((validate = v), b),
    handler: (h) => async (userId, data) => h({ context: { userId }, data: validate(data) }),
  };
  return b;
}
export function createMiddleware() {
  const b = { client: () => b, server: () => b, middleware: () => b };
  return b;
}
`;
const START_SERVER_STUB = `
export const getCookie = () => undefined;
export const deleteCookie = () => undefined;
export const setCookie = () => undefined;
export const getRequest = () => undefined;
`;
const js = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;

let hooked = false;
function installHooks() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@tanstack/react-start") return { url: js(START_STUB), shortCircuit: true };
      if (specifier === "@tanstack/react-start/server") {
        return { url: js(START_SERVER_STUB), shortCircuit: true };
      }
      const base = specifier.startsWith("@/")
        ? new URL(specifier.slice(2), SRC)
        : /^\.\.?\//.test(specifier) && context.parentURL?.startsWith("file:")
          ? new URL(specifier, context.parentURL)
          : null;
      if (!base) return next(specifier, context);
      if (!existsSync(fileURLToPath(base))) {
        if (existsSync(fileURLToPath(`${base.href}.ts`))) return next(`${base.href}.ts`, context);
        // .tsx so chega aqui por `import { type X }` de componente: nada roda.
        if (existsSync(fileURLToPath(`${base.href}.tsx`))) {
          return { url: js("export {}"), shortCircuit: true };
        }
      }
      return next(base.href, context);
    },
  });
}

function wrap(pg: PGlite): Sql {
  function build(run: Run, transaction: RunTransaction): Sql {
    const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      let text = strings[0]!;
      for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
      return run(text, values);
    }) as unknown as Sql;
    sql.query = (text: string, params: unknown[] = []) => run(text, params);
    sql.transaction = transaction;
    return sql;
  }
  return build(
    async (text, params) => (await pg.query(text, params)).rows as never[],
    (fn) =>
      pg.transaction(async (t) => {
        const tx: Sql = build(
          async (text, params) => (await t.query(text, params)).rows as never[],
          (inner) => inner(tx),
        );
        return fn(tx);
      }) as ReturnType<typeof fn>,
  );
}

/** Handler ja sem transporte: `(userId, data)`. */
export type ServerCall = (userId: string, data?: unknown) => Promise<any>;

export type Harness = {
  /** Consulta como DONO (ignora RLS): preparar e conferir dados. */
  admin: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
  /** O `Sql` cru que o app recebe de `getSql()`: papel comum, sem empresa no escopo. */
  appSql: Sql;
  load: (module: string) => Promise<Record<string, ServerCall>>;
  addUser: (id: string, name?: string) => Promise<string>;
  addMember: (
    companyId: number,
    id: string,
    role: string,
    storeId?: number | null,
  ) => Promise<string>;
  close: () => Promise<void>;
};

export async function createHarness(): Promise<Harness> {
  process.env.TZ = "America/Sao_Paulo"; // igual a server/middleware/timezone.ts
  process.env.GC_MULTI_TENANT = "1";
  process.env.DATABASE_URL = "postgres://unused-in-tests/db";
  installHooks();

  const pg = new PGlite({
    parsers: { 20: Number, 1082: (v: string) => v, 1186: (v: string) => v },
  });
  const files = readdirSync(MIGRATIONS)
    .filter((n) => n.endsWith(".sql"))
    .sort();
  // O aplicador (db.ts, scripts/migrate.mjs) cria esta tabela antes da primeira.
  await pg.exec(
    "create table _migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  for (const f of files) await pg.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  await pg.exec(`
    create role app_rw;
    grant usage on schema public to app_rw;
    grant select, insert, update, delete on all tables in schema public to app_rw;
    grant usage, select on all sequences in schema public to app_rw;
    set timezone to 'UTC';
    set role app_rw;
  `);

  const appSql = wrap(pg);
  // Mesmo slot que `createNeonSql` memoiza: o `getSql()` de producao devolve isto.
  (globalThis as { __pgSqlPromise__?: Promise<Sql> }).__pgSqlPromise__ = Promise.resolve(appSql);

  const admin: Harness["admin"] = async (text, params = []) => {
    await pg.exec("reset role");
    try {
      return (await pg.query(text, params)).rows as never[];
    } finally {
      await pg.exec("set role app_rw");
    }
  };
  const addUser: Harness["addUser"] = async (id, name = id) => {
    await admin(
      `insert into "user" (id, name, email, "emailVerified") values ($1, $2, $3, true)`,
      [id, name, `${id}@teste.local`],
    );
    return id;
  };
  return {
    admin,
    appSql,
    load: (module) => import(new URL(`lib/server/${module}.ts`, SRC).href),
    addUser,
    addMember: async (companyId, id, role, storeId = null) => {
      await addUser(id);
      await admin(
        "insert into memberships (company_id, user_id, role, store_id) values ($1, $2, $3, $4)",
        [companyId, id, role, storeId],
      );
      return id;
    },
    close: () => pg.close(),
  };
}
