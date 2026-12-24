import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard,
  MonitorSmartphone,
  ShoppingBag,
  Package,
  Warehouse,
  Truck,
  Users,
  Kanban,
  Factory,
  Wallet,
  Landmark,
  BadgePercent,
  Target,
  BarChart3,
  Settings,
  RotateCcw,
  Megaphone,
} from "lucide-react";
import type { Perm } from "./permissions";
import { foldText } from "./text.ts";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  perm: Perm;
  /** Destaque no menu: a tela de vender. */
  accent?: boolean;
  /** O que se faz na tela, para a busca (Ctrl K) achar por assunto: "sangria" leva ao Caixa. */
  keywords?: string;
};

export const NAV_ITEMS: NavItem[] = [
  { href: "/app", label: "Dashboard", icon: LayoutDashboard, perm: "dashboard.read", keywords: "painel resumo faturamento indicadores" },
  { href: "/app/pdv", label: "PDV", icon: MonitorSmartphone, perm: "pdv.sell", accent: true, keywords: "vender nova venda frente de caixa balcão cupom" },
  { href: "/app/vendas", label: "Vendas", icon: ShoppingBag, perm: "sales.read", keywords: "histórico comprovante cancelar venda nota fiscal nfc-e" },
  { href: "/app/produtos", label: "Produtos", icon: Package, perm: "products.read", keywords: "cadastro preço etiqueta grade ncm código de barras" },
  { href: "/app/estoque", label: "Estoque", icon: Warehouse, perm: "stock.read", keywords: "inventário contagem ajuste transferência saldo mínimo reposição" },
  { href: "/app/compras", label: "Compras", icon: Truck, perm: "purchases.read", keywords: "pedido de compra receber mercadoria sugestão" },
  { href: "/app/clientes", label: "Clientes", icon: Users, perm: "customers.read", keywords: "cadastro crediário limite de crédito" },
  { href: "/app/crm", label: "CRM", icon: Kanban, perm: "crm.write", keywords: "funil follow-up tarefas contato" },
  { href: "/app/fornecedores", label: "Fornecedores", icon: Factory, perm: "suppliers.read", keywords: "cadastro cnpj" },
  { href: "/app/financeiro", label: "Financeiro", icon: Wallet, perm: "finance.read", keywords: "contas a pagar contas a receber despesas fluxo cobrança cartões" },
  { href: "/app/caixa", label: "Caixa", icon: Landmark, perm: "cash.read", keywords: "abertura fechamento sangria suprimento turno conferência" },
  { href: "/app/vendedores", label: "Vendedores", icon: BadgePercent, perm: "sellers.read", keywords: "comissão comissões equipe holerite inss irrf iss" },
  { href: "/app/metas", label: "Metas", icon: Target, perm: "targets.read", keywords: "objetivo bônus" },
  { href: "/app/promocoes", label: "Promoções", icon: Megaphone, perm: "promotions.write", keywords: "desconto campanha leve pague" },
  { href: "/app/devolucoes", label: "Devoluções", icon: RotateCcw, perm: "returns.write", keywords: "troca estorno devolver" },
  { href: "/app/relatorios", label: "Relatórios", icon: BarChart3, perm: "reports.read", keywords: "dre curva abc giro aging exportar imprimir" },
  // users.read, nao settings.write: o gerente precisa chegar na aba de
  // usuarios (e na auditoria), mas as abas de empresa, lojas, impressao e
  // impostos continuam exigindo settings.write dentro da propria tela. Como
  // so admin e gerente tem users.read, o menu aparece exatamente para eles.
  { href: "/app/configuracoes", label: "Configurações", icon: Settings, perm: "users.read", keywords: "empresa lojas usuários convite permissões impressora impostos backup auditoria nfc-e" },
];

export const NAV_GROUPS: { label: string; hrefs: string[] }[] = [
  { label: "Operação", hrefs: ["/app", "/app/pdv"] },
  { label: "Comercial", hrefs: ["/app/vendas", "/app/clientes", "/app/crm", "/app/promocoes", "/app/devolucoes"] },
  { label: "Catálogo", hrefs: ["/app/produtos", "/app/estoque", "/app/compras", "/app/fornecedores"] },
  { label: "Equipe", hrefs: ["/app/vendedores", "/app/metas"] },
  { label: "Financeiro", hrefs: ["/app/financeiro", "/app/caixa", "/app/relatorios"] },
  { label: "Sistema", hrefs: ["/app/configuracoes"] },
];

/**
 * Telas que casam com o que foi digitado, sem acento nem caixa. Quem casa pelo
 * nome vem antes de quem casa pelo assunto.
 */
export function searchNav<T extends NavItem>(items: readonly T[], q: string): T[] {
  const alvo = foldText(q.trim());
  if (!alvo) return [...items];
  const nota = (i: T) => {
    const nome = foldText(i.label);
    if (nome.startsWith(alvo)) return 0;
    if (nome.includes(alvo)) return 1;
    // Assunto casa so no comeco da palavra: "ca" trazia o Dashboard por causa
    // de "indicadores".
    return ` ${foldText(i.keywords ?? "")}`.includes(` ${alvo}`) ? 2 : 3;
  };
  return items
    .map((i) => [nota(i), i] as const)
    .filter(([n]) => n < 3)
    .sort((a, b) => a[0] - b[0])
    .map(([, i]) => i);
}

/** "/app" e prefixo de todas as telas: so conta como ativa quando e exata. */
/**
 * Tela do menu que o papel nao pode abrir: o menu ja a esconde, mas a URL
 * digitada ou um favorito ainda a montavam, com um erro de permissao no meio.
 * O inicio e o PDV ficam de fora porque ja tem o proprio desvio.
 */
export function blockedNav(pathname: string, allowed: (perm: Perm) => boolean): NavItem | null {
  const item = NAV_ITEMS.find(
    (i) => i.href !== "/app" && i.href !== "/app/pdv" && isNavActive(i.href, pathname),
  );
  return item && !allowed(item.perm) ? item : null;
}

/**
 * Saida do PDV. Ele esconde o menu, e no app instalado nao existe o voltar do
 * navegador: sem isto a pessoa ficava presa na tela. Leva a ultima tela aberta
 * (`back`) ou, sem nenhuma, ao inicio do papel. O inicio do operador e o proprio
 * PDV, entao a saida dele e o Caixa, onde fecha o turno.
 */
export function pdvExit(
  lastPath: string,
  items: readonly NavItem[],
): { item: NavItem; back: boolean } | null {
  const outras = items.filter((i) => i.href !== "/app/pdv");
  const ultima = outras.find((i) => isNavActive(i.href, lastPath));
  if (ultima) return { item: ultima, back: true };
  const inicio =
    outras.find((i) => i.href === "/app") ??
    outras.find((i) => i.href === "/app/caixa") ??
    outras[0];
  return inicio ? { item: inicio, back: false } : null;
}

export function isNavActive(href: string, pathname: string): boolean {
  return href === "/app" ? pathname === "/app" : pathname.startsWith(href);
}
