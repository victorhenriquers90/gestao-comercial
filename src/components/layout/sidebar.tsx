import { Link } from "@tanstack/react-router";
import { useEffect, useRef, type CSSProperties } from "react";
import { BrandMark, BrandWordmark } from "@/components/brand";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isNavActive, NAV_GROUPS, type NavItem } from "@/lib/nav";
import { cn } from "@/lib/utils";

/**
 * Marca + menu. A altura de cada item sai do CSS (`.nav-list`): o que sobra da
 * janela dividido pela quantidade de telas que o papel enxerga, para o menu
 * inteiro caber sem rolar mesmo no monitor de 768px do caixa.
 */
export function SidebarBody({
  companyName,
  items,
  collapsed = false,
  touch = false,
  pathname,
  onNavigate,
}: {
  companyName: string;
  items: NavItem[];
  collapsed?: boolean;
  /** Gaveta do celular: itens de 44px, com rolagem. */
  touch?: boolean;
  pathname: string;
  onNavigate?: () => void;
}) {
  const groups = NAV_GROUPS.map((g) => ({
    label: g.label,
    items: g.hrefs.map((href) => items.find((i) => i.href === href)).filter((i): i is NavItem => Boolean(i)),
  })).filter((g) => g.items.length > 0);

  // Em janela muito baixa (ou na gaveta) a lista ainda rola: a tela atual
  // precisa estar a vista ao abrir.
  const atual = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    atual.current?.scrollIntoView({ block: "nearest" });
  }, [pathname]);

  return (
    <>
      <div className={cn("nav-brand", collapsed && "justify-center px-0")}>
        <BrandMark className="size-8" />
        {collapsed ? null : (
          <div className="min-w-0">
            <BrandWordmark className="text-[0.8125rem] text-sidebar-foreground" />
            <p className="truncate text-xs leading-tight text-sidebar-muted" title={companyName}>
              {companyName}
            </p>
          </div>
        )}
      </div>
      <nav
        aria-label="Menu principal"
        className={cn("nav-list", collapsed && "is-min", touch && "is-touch")}
        style={
          {
            "--nav-items": groups.reduce((n, g) => n + g.items.length, 0),
            "--nav-groups": groups.length,
          } as CSSProperties
        }
      >
        {groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label} className="nav-group">
            <p className="nav-group-label" aria-hidden>
              {collapsed ? null : group.label}
            </p>
            {group.items.map((item) => {
              const active = isNavActive(item.href, pathname);
              const Icon = item.icon;
              const link = (
                <Link
                  key={item.href}
                  ref={active ? atual : undefined}
                  to={item.href}
                  // Sem `exact`, "/app" casa com toda tela do sistema e o leitor
                  // de tela anunciava o Dashboard como pagina atual em todas.
                  activeOptions={{ exact: item.href === "/app" }}
                  aria-label={item.label}
                  onClick={onNavigate}
                  className={cn("nav-item", active && "is-active", item.accent && "is-accent")}
                >
                  <Icon className="size-4 shrink-0" aria-hidden />
                  {collapsed ? null : <span className="truncate">{item.label}</span>}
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
        ))}
      </nav>
    </>
  );
}
