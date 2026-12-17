import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Bell,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUpDown,
  Menu,
  Moon,
  Search,
  Store,
  Sun,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BrandMark, BrandWordmark } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Select } from "@/components/ui/select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useSelection } from "@/hooks/use-selection";
import { useTheme } from "@/hooks/use-theme";
import { UserButton } from "@/lib/auth/gates";
import { runAction } from "@/lib/run-action";
import { ensureCsrfCookie } from "@/lib/auth/client";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import { NAV_GROUPS, NAV_ITEMS } from "@/lib/nav";
import { can, ROLE_LABELS, type Role } from "@/lib/permissions";
import { globalSearchFn, listNotificationsFn, markNotificationReadFn } from "@/lib/server/session";
import type { Tenant } from "@/lib/server/context";
import { cn } from "@/lib/utils";

export function AppShell({ tenant, children }: { tenant: Tenant; children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isPdv = pathname.startsWith("/app/pdv");
  // So o tablet fica 100% kiosk (pedido explicito: sem barra nenhuma).
  // O PDV de balcao (`/app/pdv`) continua com a barra do topo -- e dali
  // que ele troca de loja e acessa o menu do usuario; SaleBar.tsx nao
  // duplica isso de proposito, entao tirar a barra de la regrediria o
  // desktop. O tablet fica sem troca de loja/usuario pela tela por
  // enquanto -- dispositivo fixo de balcao, decisao consciente.
  const isPdvTablet = pathname.startsWith("/app/pdv-tablet");
  const items = NAV_ITEMS.filter((i) => can(tenant.role as Role, i.perm));
  const current = items.find((i) =>
    i.href === "/app" ? pathname === "/app" : pathname.startsWith(i.href),
  );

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
      <div
        className={cn(
          "app-canvas min-h-screen bg-background",
          isPdvTablet && "h-dvh min-h-0 overflow-hidden",
        )}
      >
        <aside
          className={cn(
            "no-print fixed inset-y-0 left-0 z-30 hidden flex-col bg-sidebar text-sidebar-foreground md:flex",
            collapsed ? "w-16" : "w-64",
            isPdv && "md:hidden",
          )}
        >
          <SidebarBody tenant={tenant} items={items} collapsed={collapsed} pathname={pathname} />
          <button
            type="button"
            className="flex h-12 items-center gap-2 border-t border-sidebar-foreground/10 px-3 text-xs text-sidebar-muted hover:text-sidebar-foreground"
            onClick={() => setCollapsed((v) => !v)}
            aria-label={collapsed ? "Expandir menu" : "Recolher menu"}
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
                tenant={tenant}
                items={items}
                collapsed={false}
                pathname={pathname}
                onNavigate={() => setMobileOpen(false)}
              />
            </SheetContent>
          </Sheet>
        )}

        <div
          className={cn(
            "app-frame",
            isPdvTablet && "is-headerless",
            isPdv ? "" : "md:pl-64",
            !isPdv && collapsed && "md:pl-16",
          )}
        >
          {isPdvTablet ? null : (
            <header className="app-header topbar no-print sticky top-0 z-20 h-16 border-b border-border px-4 sm:px-6">
              <div className="topbar-start">
                {isPdv ? null : (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="md:hidden"
                    onClick={() => setMobileOpen(true)}
                    aria-label="Abrir menu"
                  >
                    <Menu className="size-4" />
                  </Button>
                )}
                <BrandMark className={cn("topbar-brand size-7", !isPdv && "md:hidden")} />
                {current ? <p className="topbar-label ed-label truncate">{current.label}</p> : null}
              </div>
              {/* O PDV ja tem a propria busca de produto (maior, otimizada
                  pra leitor de codigo de barras) logo abaixo deste topbar --
                  as duas juntas pareciam dois campos de busca de produto na
                  mesma tela, com estilos diferentes. */}
              {isPdv ? null : <GlobalSearch />}
              <div className="topbar-end">
                <StorePicker tenant={tenant} />
                <NotifBell />
                <ThemeToggle />
                <UserMenu tenant={tenant} />
              </div>
            </header>
          )}
          <div
            key={pathname}
            className={cn("app-main content-pane page-pad page-enter", isPdv && "p-0")}
          >
            {children}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

function SidebarBody({
  tenant,
  items,
  collapsed,
  pathname,
  onNavigate,
}: {
  tenant: Tenant;
  items: typeof NAV_ITEMS;
  collapsed: boolean;
  pathname: string;
  onNavigate?: () => void;
}) {
  const grouped = NAV_GROUPS.map((g) => ({
    label: g.label,
    items: g.hrefs
      .map((href) => items.find((i) => i.href === href))
      .filter(Boolean) as typeof NAV_ITEMS,
  })).filter((g) => g.items.length > 0);

  return (
    <>
      <div
        className={cn("flex items-center gap-2.5 px-3 py-4", collapsed && "justify-center px-2")}
      >
        <BrandMark className="size-9" />
        {!collapsed ? (
          <div className="min-w-0">
            <BrandWordmark className="text-sm text-sidebar-foreground" />
            <p className="mt-1 truncate text-xs text-sidebar-muted">{tenant.companyName}</p>
          </div>
        ) : null}
      </div>
      <nav className="flex-1 space-y-4 overflow-y-auto px-2 pb-4">
        {grouped.map((group) => (
          <div key={group.label}>
            {!collapsed ? <p className="ed-label mb-1.5 px-2.5">{group.label}</p> : null}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const active =
                  item.href === "/app" ? pathname === "/app" : pathname.startsWith(item.href);
                const Icon = item.icon;
                const link = (
                  <Link
                    key={item.href}
                    to={item.href}
                    aria-label={item.label}
                    onClick={onNavigate}
                    className={cn(
                      "relative flex h-10 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150",
                      "focus-visible:ring-2 focus-visible:ring-sidebar-foreground/60 focus-visible:outline-none",
                      "before:absolute before:top-1/2 before:left-0 before:h-5 before:w-0.5 before:-translate-y-1/2 before:rounded-full before:bg-sidebar-foreground before:transition-opacity before:duration-150",
                      active
                        ? "bg-sidebar-accent text-sidebar-foreground before:opacity-100"
                        : "text-sidebar-muted before:opacity-0 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
                      item.accent && !active && "text-sidebar-foreground",
                      collapsed && "justify-center px-0",
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    {!collapsed ? <span className="truncate">{item.label}</span> : null}
                  </Link>
                );
                if (!collapsed) return link;
                return (
                  <Tooltip key={item.href}>
                    <TooltipTrigger asChild>{link}</TooltipTrigger>
                    <TooltipContent side="right">{item.label}</TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
    </>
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
      <div className="store-picker store-picker--fixed flex w-48 items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
        <Store className="size-3.5 shrink-0" />
        <span className="truncate">{nome}</span>
      </div>
    );
  }

  return (
    <label
      className={cn("store-picker relative flex w-48 items-center", semEscolha && "store-picker--fixed")}
    >
      <Store className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
      <Select
        className="h-10 w-full min-w-0 bg-muted pl-8 text-sm"
        value={current ?? ""}
        onChange={(e) => setStoreId(Number(e.target.value))}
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
    <Button variant="ghost" size="icon" onClick={toggle} aria-label="Alternar tema">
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

function NotifBell() {
  const [open, setOpen] = useState(false);
  // O tipo vem da propria funcao de servidor: redeclarar a forma aqui foi o
  // que deixou `dismissible` de fora quando o servidor passou a mandar.
  const [items, setItems] = useState<Awaited<ReturnType<typeof listNotificationsFn>>>([]);

  function load() {
    listNotificationsFn()
      .then(setItems)
      .catch(() => setItems([]));
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, []);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Notificações" className="relative">
          <Bell className="size-4" />
          {items.length ? (
            <span className="absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[0.6875rem] leading-none font-semibold text-primary-foreground tabular">
              {items.length > 9 ? "9+" : items.length}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 p-1">
        <div className="flex items-center justify-between px-2 py-1.5">
          <DropdownMenuLabel className="p-0">Notificações</DropdownMenuLabel>
          {/*
            "Limpar" so aparece quando ha aviso DISPENSAVEL.

            Os derivados (estoque baixo, cobranca, tarefas) sao estado, nao
            evento: somem quando o problema acaba, e nao ha o que marcar
            como lido. Antes o botao aparecia sempre que houvesse qualquer
            item -- a pessoa clicava, nada mudava, e a conclusao razoavel
            era que o sistema estava quebrado.
          */}
          {items.some((n) => n.dismissible) ? (
            <button
              type="button"
              className="text-xs font-medium text-primary"
              onClick={async () => {
                await runAction(() => markNotificationReadFn({ data: {} }), {
                  erro: "Não foi possível limpar as notificações.",
                });
                load();
              }}
            >
              Limpar
            </button>
          ) : null}
        </div>
        {items.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-muted-foreground">Tudo em dia.</p>
        ) : (
          items.map((n) => (
            <DropdownMenuItem key={n.id} asChild>
              <Link
                to={n.href}
                className="flex flex-col items-start gap-0.5"
                onClick={() => {
                  const id = Number(n.id);
                  if (Number.isFinite(id) && id > 0) {
                    // `.then` sem `.catch` era rejeicao nao tratada no
                    // console; marcar como lida falhando nao deve atrapalhar
                    // a navegacao, entao aqui o erro so e engolido de
                    // proposito -- e o unico lugar em que isso e aceitavel.
                    void markNotificationReadFn({ data: { id } })
                      .then(load)
                      .catch(() => undefined);
                  }
                  setOpen(false);
                }}
              >
                <span className="text-sm font-medium">{n.title}</span>
                <span className="text-xs text-muted-foreground">{n.body}</span>
              </Link>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function GlobalSearch() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<
    { type: string; id: number; title: string; subtitle: string; href: string }[]
  >([]);

  // O atalho aceita Ctrl E Cmd (ver onKey abaixo), mas a DICA precisa mostrar
  // a tecla que existe no teclado de quem esta olhando -- os terminais de loja
  // sao Windows, e "⌘" nem existe la. Comeca em "Ctrl K" (igual no SSR e no
  // primeiro render do cliente, senao da hydration mismatch) e so vira "⌘K"
  // depois de montar, se for mesmo um Mac.
  const [shortcutHint, setShortcutHint] = useState("Ctrl K");
  useEffect(() => {
    if (/mac|iphone|ipad|ipod/i.test(`${navigator.platform} ${navigator.userAgent}`)) {
      setShortcutHint("⌘K");
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
        document.getElementById("global-search")?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /*
    Sem isto, uma resposta mais LENTA de um termo mais VELHO podia chegar
    DEPOIS de uma mais rapida de um termo mais novo e sobrescrever o
    resultado certo na tela -- digitar rapido ("cal" -> "calça") sem
    nenhum aviso de que o resultado nao bate mais com o campo. O debounce
    (setTimeout) ja evita disparo por tecla; isto aqui cobre a corrida
    ENTRE requisicoes ja disparadas.
  */
  const buscaAtual = useRef(0);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      const minha = ++buscaAtual.current;
      if (q.trim().length < 2) {
        setHits([]);
        return;
      }
      globalSearchFn({ data: { q } })
        .then((r) => {
          if (buscaAtual.current === minha) setHits(r);
        })
        .catch(() => {
          if (buscaAtual.current === minha) setHits([]);
        });
    }, 180);
    return () => clearTimeout(t);
  }, [q, open]);

  const box = useMemo(
    () => (
      <div className="topbar-search group relative min-w-0 w-full max-w-xl">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground group-focus-within:text-primary" />
        <Input
          id="global-search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 180)}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.blur();
          }}
          placeholder="Buscar produto, cliente ou venda…"
          aria-label="Buscar produto, cliente ou venda"
          className="h-10 bg-muted pl-9 pr-14"
        />
        <Kbd className="topbar-kbd absolute top-1/2 right-2 -translate-y-1/2">{shortcutHint}</Kbd>
        {open && hits.length > 0 ? (
          <Card className="absolute top-11 z-40 w-full overflow-hidden p-1 shadow-pop">
            {hits.map((h) => (
              <button
                key={`${h.type}-${h.id}`}
                type="button"
                className="flex w-full flex-col rounded-md px-3 py-2 text-left hover:bg-muted"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const [path, qs] = h.href.split("?");
                  const id = new URLSearchParams(qs ?? "").get("id");
                  void navigate({
                    to: path,
                    search: id ? { id: Number(id) } : {},
                  } as never);
                  setOpen(false);
                  // No celular a busca fica aberta enquanto tem foco; sem soltar
                  // o foco ela continuaria cobrindo a barra depois de navegar.
                  document.getElementById("global-search")?.blur();
                }}
              >
                <span className="text-sm">{h.title}</span>
                <span className="text-xs text-muted-foreground">
                  {h.type} · {h.subtitle}
                </span>
              </button>
            ))}
          </Card>
        ) : null}
      </div>
    ),
    [hits, navigate, open, q, shortcutHint],
  );

  return box;
}
