# Guia P3 — Segurança de acesso ao banco (auditoria de DBA, itens 184/187)

Dois upgrades estruturais recomendados pela auditoria. **Os dois já
foram executados e estão em produção**: o P3a (ver HANDOFF.md, item 204,
para o relato completo incluindo um desvio de projeto Neon e um
incidente breve de senha) e o P3b (ver HANDOFF.md, itens 205-217, e o
plano `stateless-chasing-stallman.md` para o relato completo do rollout
e do teste de carga).

Os passos abaixo ficam registrados como referência/histórico de como o
P3a foi feito (role chamada `app_rw`, não `app_runtime` como o rascunho
original previa — motivo explicado no Passo 1).

---

## P3a — Role só-DML para o runtime (app deixa de rodar como dona do banco)

**Problema**: hoje o app em produção conecta como `neondb_owner`
(CREATEDB, CREATEROLE, BYPASSRLS). A auditoria não achou injeção de SQL,
mas se um dia houver uma — ou um pacote npm comprometido — o invasor tem
controle TOTAL do banco, incluindo `DROP TABLE`. Com uma role que só faz
SELECT/INSERT/UPDATE/DELETE, o pior caso encolhe muito.

**O código já está pronto**: `scripts/migrate.mjs` agora usa
`MIGRATE_DATABASE_URL` se ela existir, senão `DATABASE_URL` — ou seja,
nada muda até você criar as variáveis; quando criar, as migrations
continuam com a role dona e o app passa pra role limitada.

### Passo 1 — Criar a role no Neon (você)

**Use o SQL Editor, não o botão "New Role" do console.** O botão do
console cria a role com `CREATEDB`/`CREATEROLE`/`BYPASSRLS` por padrão —
o oposto do que o P3a quer — e, pior, `neondb_owner` não ganha ADMIN
OPTION automático sobre uma role criada pelo console, então depois não
dá pra `ALTER ROLE`/`DROP ROLE` nela (erro `permission denied`,
SQLSTATE 42501). Uma role criada via SQL direto por `neondb_owner` não
tem esse problema.

No SQL Editor do Neon, conectado como `neondb_owner`, banco `neondb`:

```sql
create role app_rw with login password 'ESCOLHA-UMA-SENHA-FORTE-AQUI';
```

> **Cuidado com a senha**: ela vai virar parte de uma connection string
> (`postgresql://app_rw:SENHA@host/...`). Evite os caracteres
> `@ # : / ? %` — eles têm significado especial numa URI e quebram o
> parsing (foi exatamente o que aconteceu na execução real: uma senha
> com `@` e `#` derrubou o login em produção por alguns minutos até a
> troca — ver HANDOFF item 204). Prefira só letras e números.

Essa role não vai aparecer no seletor de "Connect" da UI da Neon (que só
lista roles criadas pelo próprio botão do console) — monte a connection
string manualmente, copiando a de `neondb_owner` e trocando usuário e
senha.

### Passo 2 — Conceder DML (você, no SQL Editor do Neon, conectado como `neondb_owner` no banco `neondb`)

```sql
grant connect on database neondb to app_rw;
grant usage on schema public to app_rw;
grant select, insert, update, delete on all tables in schema public to app_rw;
grant usage, select on all sequences in schema public to app_rw;

-- Tabelas FUTURAS (migrations rodam como neondb_owner): sem estas duas
-- linhas, cada migration nova criaria tabela/sequence que o runtime não
-- enxerga e o app quebraria depois do deploy seguinte.
alter default privileges for role neondb_owner in schema public
  grant select, insert, update, delete on tables to app_rw;
alter default privileges for role neondb_owner in schema public
  grant usage, select on sequences to app_rw;
```

Conferência rápida (ainda no SQL Editor):

```sql
select rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
from pg_roles where rolname = 'app_rw';
-- esperado: tudo false
```

### Passo 3 — Trocar as variáveis no Vercel (você)

Projeto gestao-comercial → **Settings → Environment Variables**
(Production), marcando as duas como **Sensitive**, como a atual:

| Variável | Valor |
|---|---|
| `MIGRATE_DATABASE_URL` | a string ATUAL (de `neondb_owner`) — copie antes de mexer |
| `DATABASE_URL` | a string nova da role `app_rw` (passo 1) |

> **Ordem importa**: crie `MIGRATE_DATABASE_URL` primeiro. Como a atual é
> Sensitive (ilegível depois de salva), se você sobrescrever
> `DATABASE_URL` antes de copiar o valor, a string da dona se perde — aí
> seria pegá-la de novo no painel do Neon.

### Passo 4 — Redeploy e verificação

Qualquer push (ou "Redeploy" no painel) aplica. Verificar:

1. O log de build mostra `[migrate] up to date.` (ou `applied …`) — prova
   que a rota de migration (role dona) funciona.
2. O app abre e opera normalmente (PDV, vendas, caixa) — prova que a role
   `app_rw` cobre o dia a dia.
3. Se algo falhar com "permission denied", é um GRANT faltando — reverter
   é só apontar `DATABASE_URL` de volta pra string da dona.
4. Se o build passar mas o login/sessão falhar com "password
   authentication failed" (SQLSTATE 28P01), build verde não significa
   runtime são: a causa mais provável é a senha da connection string ter
   caracteres especiais (`@ # :` etc.) quebrando o parsing — ver aviso no
   Passo 1.

**Aproveite e confira o P4 no mesmo passo**: o host da string deve conter
`-pooler` (endpoint com pooling do Neon). Sem isso, picos de instâncias
serverless do Vercel podem esgotar as conexões diretas.

---

## P3b — RLS (Row-Level Security) como cinto de segurança multi-tenant

**Status: executado e em produção.** Ver HANDOFF.md itens 205-217 pro
relato completo (plumbing, os 7 lotes de rollout, o incidente do lote 1
e a lição do `nullif`, e o teste de carga da Fase 3). Resumo:

**Problema que motivou**: o isolamento entre empresas era 100%
aplicação (todo `where company_id = $1` escrito à mão; a auditoria
mediu zero vazamento na época). O risco era o futuro: um único `where`
esquecido numa query nova vazaria dado de um cliente pra outro, em
silêncio. RLS faz o PRÓPRIO banco recusar linhas de outra empresa,
mesmo que a query esqueça o filtro.

**O que foi feito**:

1. `getTenantSql` (`src/lib/db.ts`) embrulha o `Sql` já devolvido por
   `requireTenant`: toda query passa a rodar dentro de uma transação que
   abre com `set_config('app.company_id', $1, true)` — zero mudança nos
   ~190 call-sites, porque todos já usavam a variável `sql` que
   `requireTenant` devolve.
2. Policy em todas as 38 tabelas de negócio com `company_id` (as 40 do
   schema menos `memberships` e `pending_invites`, que resolvem o tenant
   por outro caminho — ver HANDOFF item 206):
   ```sql
   alter table <tabela> enable row level security;
   create policy tenant_isolation on <tabela>
     using (company_id = nullif(current_setting('app.company_id', true), '')::int)
     with check (company_id = nullif(current_setting('app.company_id', true), '')::int);
   ```
   O `nullif(..., '')` (em vez do cast direto) é a lição do lote 1: uma
   GUC vazia sob concorrência real vira erro 500 sem ele, e nega a
   leitura com segurança com ele — ver HANDOFF itens 207-210 pro
   incidente completo.
3. Rollout em 7 lotes incrementais (referência → catálogo → CRM →
   compras → financeiro → comissão/metas/ops → vendas, a mais quente,
   por último), cada um verificado em produção antes do próximo.
4. Teste de carga real (Fase 3): branch Neon descartável + deployment de
   Preview do Vercel, harness em Node (`loadtest/`), rampa até 30 VUs
   simultâneos — 7.740 requisições, 0 erros, p99 318ms. RLS não mede
   overhead perceptível (as tabelas já tinham índice em `company_id`).

**Dependência que já estava resolvida**: só vale com o P3a feito antes —
`neondb_owner` tem BYPASSRLS, política nenhuma se aplica a ela. O app em
produção já roda com `app_rw` (só-DML, sem BYPASSRLS) desde o P3a, então
RLS teve efeito real desde o primeiro lote.
