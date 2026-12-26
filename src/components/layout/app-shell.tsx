import { Link, useLocation } from "@tanstack/react-router";
import { ArrowLeft, ChevronsLeft, ChevronsRight, ChevronsUpDown, Menu, Moon, Store, Sun } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { BrandMark } from "@/components/brand";
import { NoAccess } from "@/components/no-access";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { Select } from "@/components/ui/select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSelection } from "@/hooks/use-selection";
import { useSidebar } from "@/hooks/use-sidebar";
import { useTheme } from "@/hooks/use-theme";
import { UserButton } from "@/lib/auth/gates";
import { ensureCsrfCookie } from "@/lib/auth/client";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import { blockedNav, isNavActive, NAV_ITEMS, pdvExit, type NavItem } from "@/lib/nav";
import { can, ROLE_LABELS, type Role } from "@/lib/permissions";
import type { Tenant } from "@/lib/server/context";
import { cn } from "@/lib/utils";
import { GlobalSearch } from "./global-search";
import { NotifBell } from "./notif-bell";
import { SidebarBody } from "./sidebar";

export function AppShell({ tenant, children }: { tenant: Tenant; children: ReactNode }) {
  const { collapsed, toggle: toggleSidebar } = useSidebar();
  const [mobileOpen, setMobileOpen] = useState(false);
  const loc = useLocation();
  const { pathname } = loc;
  const isPdv = pathname.startsWith("/app/pdv");
  // Ultima tela fora do PDV: e para onde o Voltar de la leva.
  const [ultima, setUltima] = useState(loc);
  if (!isPdv && ultima !== loc) setUltima(loc);
  // So o tablet fica 100% kiosk (pedido explicito: sem barra nenhuma).
  // O PDV de balcao (`/app/pdv`) continua com a barra do topo -- e dali
  // que ele troca de loja e acessa o menu do usuario; SaleBar.tsx nao
  // duplica isso de proposito, entao tirar a barra de la regrediria o
  // desktop. O tablet fica sem troca de loja/usuario pela tela por
  // enquanto -- dispositivo fixo de balcao, decisao consciente.
  const isPdvTablet = pathname.startsWith("/app/pdv-tablet");
  const items = NAV_ITEMS.filter((i) => can(tenant.role as Role, i.perm));
  const current = items.find((i) => isNavActive(i.href, pathname));
  const blocked = blockedNav(pathname, (perm) => can(tenant.role as Role, perm));

  useEffect(() => {
    ensureCsrfCookie();
  }, []);

  const storeId = useSelection((s) => s.storeId);
  const setStoreId = useSelection((s) => s.setStoreId);
  // `useSelection` persiste a loja escolhida no localStorage -- sobrevive a
  // troca de CONTA inteira no mesmo navegador (saiu, outra pessoa ou agora
  // com o SaaS multi-tenant outra EMPRESA entrou), nao so de pagina. Sem
  // corrigir aqui, no topo, antes de qualquer tela filha montar, cada tela
  // que le `storeId` direto do `useSelection` (PDV, Dashboard, Estoque,
  // Vendas, Financeiro, Compras, Relatorios, Vendedores, Caixa -- quase
  // tudo) mandava pro servidor um storeId de OUTRA empresa e tomava "Loja
  // inválida para esta empresa" na cara, sem se recuperar sozinha. Achado
  // testando o cadastro multi-tenant pela primeira vez: a PRIMEIRA tela que
  // uma empresa nova via, no mesmo navegador que tinha acabado de sair de
  // outra conta, era esse erro. Fica centralizado aqui (em vez de só no
  // `StorePicker`, que nem renderiza no PDV/PDV tablet -- cabeçalho
  // escondido de propósito) pra cobrir toda tela de uma vez.
  useEffect(() => {
    const restrito = tenant.role !== "admin" && tenant.homeStoreId != null;
    if (restrito) {
      if (storeId !== tenant.homeStoreId) setStoreId(tenant.homeStoreId);
      return;
    }
    const valido = storeId != null && tenant.stores.some((s) => s.id === storeId);
    if (!valido && tenant.defaultStoreId) setStoreId(tenant.defaultStoreId);
  }, [tenant.role, tenant.homeStoreId, tenant.defaultStoreId, tenant.stores, storeId, setStoreId]);

  return (
    <TooltipProvider delayDuration={200}>
      {/* print:min-h-0: a altura minima da tela virava uma folha em branco. */}
      <div className={cn("min-h-screen bg-background print:min-h-0", isPdvTablet && "h-dvh min-h-0 overflow-hidden")}>
        <a
          href="#conteudo"
          className="no-print sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
          onClick={(e) => {
            // Foco direto, sem mexer na URL (o hash e do roteador).
            e.preventDefault();
            document.getElementById("conteudo")?.focus();
          }}
        >
          Pular para o conteúdo
        </a>
        <aside
          className={cn(
            "app-sidebar no-print fixed inset-y-0 left-0 z-30 hidden flex-col bg-sidebar text-sidebar-foreground md:flex",
            isPdv && "md:hidden",
          )}
        >
          <SidebarBody companyName={tenant.companyName} items={items} collapsed={collapsed} pathname={pathname} />
          <button
            type="button"
            className="nav-toggle"
            onClick={toggleSidebar}
            aria-label={collapsed ? "Expandir menu" : "Recolher menu"}
            title={collapsed ? "Expandir menu" : undefined}
          >
            {collapsed ? (
              <ChevronsRight className="mx-auto size-4" />
            ) : (
              <>
                <ChevronsLeft className="size-4" />
                Recolher
              </>
            )}
          </button>
        </aside>

        {isPdv ? null : (
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetContent side="left" className="p-0">
              <SidebarBody
                companyName={tenant.companyName}
                items={items}
                touch
                pathname={pathname}
                onNavigate={() => setMobileOpen(false)}
              />
            </SheetContent>
          </Sheet>
        )}

        <div className={cn("app-frame", isPdvTablet && "is-headerless", !isPdv && "has-sidebar")}>
          {isPdvTablet ? null : (
            <header className="app-header topbar no-print sticky top-0 z-20">
              {/* Com o menu ao lado o nome da tela ja esta no menu e no titulo;
                  repetido aqui, ele ainda empurrava a busca para um lugar
                  diferente em cada pagina. Fica so onde nao ha menu. */}
              <div className={cn("topbar-start", !isPdv && "md:hidden")}>
                {isPdv ? (
                  <PdvExit last={ultima} items={items} />
                ) : (
                  <Button variant="ghost" size="icon" onClick={() => setMobileOpen(true)} aria-label="Abrir menu">
                    <Menu className="size-4" />
                  </Button>
                )}
                <BrandMark className="topbar-brand size-7" />
                {current ? <p className="topbar-label truncate text-sm font-medium">{current.label}</p> : null}
              </div>
              {/* O PDV ja tem a propria busca de produto (maior, otimizada
                  pra leitor de codigo de barras) logo abaixo deste topbar --
                  as duas juntas pareciam dois campos de busca de produto na
                  mesma tela, com estilos diferentes. */}
              {isPdv ? null : <GlobalSearch items={items} />}
              <div className="topbar-end">
                <StorePicker tenant={tenant} />
                <NotifBell />
                <ThemeToggle />
                <UserMenu tenant={tenant} />
              </div>
            </header>
          )}
          <main
            key={pathname}
            id="conteudo"
            tabIndex={-1}
            className={cn("app-main content-pane page-pad page-enter outline-none", isPdv && "p-0")}
          >
            {blocked ? (
              <NoAccess
                title={`Sem acesso a ${blocked.label}`}
                description="Seu perfil não inclui esta tela. Se precisar dela, peça a um administrador."
              />
            ) : (
              children
            )}
          </main>
        </div>
      </div>
    </TooltipProvider>
  );
}

/** Venda em andamento nao se perde aqui: quem pergunta antes de sair e a tela do PDV (`LeaveSaleDialog`). */
function PdvExit({ last, items }: { last: { pathname: string; search: object }; items: NavItem[] }) {
  const exit = pdvExit(last.pathname, items);
  if (!exit) return null;
  const { item, back } = exit;
  const label = `${back ? "Voltar" : "Ir"} para ${item.label}`;
  return (
    <Button asChild variant="outline" className="topbar-back mr-2 gap-1.5 pr-3.5 pl-2.5">
      <Link
        to={item.href}
        // Volta na mesma aba. Sem o `id`, que reabriria a ficha aberta pela busca.
        search={(back ? { ...last.search, id: undefined } : {}) as never}
        activeOptions={{ exact: true }}
        aria-label={label}
        title={label}
      >
        <ArrowLeft aria-hidden />
        {back ? "Voltar" : item.label}
      </Link>
    </Button>
  );
}

function StorePicker({ tenant }: { tenant: Tenant }) {
  const storeId = useSelection((s) => s.storeId);
  const setStoreId = useSelection((s) => s.setStoreId);
  // Mesma regra do assertStore (servidor): admin sempre ve o seletor
  // inteiro; quem tem loja fixa no cadastro (homeStoreId != null) e nao e
  // admin so tem a propria. A correcao do valor persistido (localStorage
  // de outra conta/empresa) agora mora em `AppShell`, que roda pra toda
  // tela, nao so esta -- `current` aqui fica so como fallback de EXIBICAO
  // pro instante antes daquele efeito rodar.
  const restrito = tenant.role !== "admin" && tenant.homeStoreId != null;
  const current = restrito
    ? tenant.homeStoreId!
    : storeId && tenant.stores.some((s) => s.id === storeId)
      ? storeId
      : tenant.defaultStoreId;

  // Sem o que escolher (loja fixa, ou empresa de uma loja so), o seletor
  // vira so informacao -- no celular nao vale 40px da barra do topo.
  const semEscolha = tenant.stores.length <= 1;

  if (restrito) {
    const nome = tenant.stores.find((s) => s.id === tenant.homeStoreId)?.name ?? "Loja";
    return (
      <div className="store-picker store-picker--fixed flex h-10 w-48 items-center gap-2 rounded-md border border-border bg-background px-3 text-sm">
        <Store className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate" title={nome}>{nome}</span>
      </div>
    );
  }

  return (
    <label
      className={cn("store-picker relative flex w-48 items-center", semEscolha && "store-picker--fixed")}
    >
      <Store className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
      <Select
        className="w-full min-w-0 border-border bg-background pl-9"
        value={current ?? ""}
        onChange={(e) => setStoreId(Number(e.target.value))}
        // Com a lista fechada, letra nao troca a loja: seria o leitor de etiquetas com
        // o foco esquecido aqui, e no PDV a troca cancela a venda em andamento.
        onKeyDown={(e) => {
          if (/^\S$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) e.preventDefault();
        }}
        aria-label="Loja"
      >
        {tenant.stores.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
    </label>
  );
}

function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={toggle}
      aria-label="Alternar tema"
      title={theme === "dark" ? "Usar tema claro" : "Usar tema escuro"}
    >
      {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </Button>
  );
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

function UserMenu({ tenant }: { tenant: Tenant }) {
  const user = useCurrentUser();
  const name = user?.displayName ?? tenant.userName;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="topbar-user h-10 gap-2 px-2" aria-label={`Conta de ${name}`}>
          <span className="grid size-8 place-items-center rounded-full bg-primary/15 text-xs font-medium text-primary">
            {initials(name)}
          </span>
          <span className="user-meta max-w-40 text-left text-xs">
            <span className="block truncate font-medium text-foreground">{name}</span>
            <span className="text-muted-foreground">{ROLE_LABELS[tenant.role]}</span>
          </span>
          <ChevronsUpDown className="topbar-user-chevron size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{tenant.companyName}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <div className="px-1 py-1">
          <UserButton />
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
