# Regras do produto (Gestão Comercial)

Aplica-se a qualquer IA neste repo. O `AGENTS.md` da raiz é o contrato do
sandbox Grok — **este arquivo** é o contrato do produto.

- UI em **pt-BR**. Desktop-first. Loja (PDV + estoque + financeiro).
- Multi-tenant: toda query de negócio filtra `company_id`.
- Server fn: `authMiddleware` + `requireTenant` + `assertCan`.
- CPF/CNPJ: `src/lib/document.ts`. EAN: `src/lib/check-digit.ts`.
- Sem login social. CSRF em mutações. Sanitizar entrada na borda.
- Fontes: Outfit + Syne + IBM Plex Mono. Título de bloco `ed-title`, rótulo `ed-label`.
- Erro na tela: `mensagemDeErro` (`src/lib/run-action.ts`), nunca `e.message` cru.
- Login: tela dividida (foto `/public/login-store.webp` à esquerda, formulário à direita); abaixo de `lg` só o formulário.
- Migrations só para frente (`migrations/0021_*.sql` em diante).
- Detalhes e mapa: [HANDOFF.md](HANDOFF.md).
