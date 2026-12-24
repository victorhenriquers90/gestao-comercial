import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  CornerDownLeft,
  Factory,
  Package,
  Search,
  SearchX,
  ShoppingBag,
  TriangleAlert,
  Truck,
  User,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { useDebounced } from "@/hooks/use-debounced";
import { formatDoc } from "@/lib/format";
import { searchNav, type NavItem } from "@/lib/nav";
import { globalSearchFn } from "@/lib/server/session";
import { foldedMatch } from "@/lib/text";
import { cn } from "@/lib/utils";

const GRUPOS: Record<string, { label: string; icon: LucideIcon }> = {
  produto: { label: "Produtos", icon: Package },
  cliente: { label: "Clientes", icon: User },
  fornecedor: { label: "Fornecedores", icon: Factory },
  venda: { label: "Vendas", icon: ShoppingBag },
  compra: { label: "Compras", icon: Truck },
};

type Entrada = {
  key: string;
  grupo: string;
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  href: string;
  /** Registro vindo do servidor (a tela do menu nao depende da resposta). */
  remoto: boolean;
};

function Destaque({ texto, termo }: { texto: string; termo: string }) {
  const m = foldedMatch(texto, termo);
  if (!m) return texto;
  return (
    <>
      {texto.slice(0, m[0])}
      <mark className="bg-transparent font-semibold text-primary">{texto.slice(m[0], m[1])}</mark>
      {texto.slice(m[1])}
    </>
  );
}

/**
 * Busca do topo (Ctrl K): telas do sistema e registros, tudo pelo teclado.
 * Setas escolhem, Enter abre, Esc fecha. Vazia, serve de atalho para as telas
 * que o papel enxerga.
 */
export function GlobalSearch({ items }: { items: NavItem[] }) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const digitado = q.trim();
  const termo = useDebounced(digitado, 180);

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
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const buscavel = digitado.length >= 2;
  // A chave leva o termo: resposta lenta de um termo antigo nunca aparece no
  // lugar da nova (a corrida que o contador manual daqui resolvia antes).
  const busca = useQuery({
    queryKey: ["global-search", termo],
    queryFn: () => globalSearchFn({ data: { q: termo } }),
    enabled: open && termo.length >= 2,
    placeholderData: keepPreviousData,
  });
  const atualizando = buscavel && (busca.isFetching || termo !== digitado);

  const entradas = useMemo<Entrada[]>(() => {
    const telas = searchNav(items, digitado).map((i) => ({
      key: i.href,
      grupo: digitado ? "Telas" : "Ir para",
      icon: i.icon,
      title: i.label,
      href: i.href,
      remoto: false,
    }));
    if (!buscavel) return telas;
    const registros = (busca.data ?? []).map((h) => ({
      key: `${h.type}-${h.id}`,
      grupo: GRUPOS[h.type]?.label ?? h.type,
      icon: GRUPOS[h.type]?.icon ?? Search,
      title: h.title,
      // O servidor repete o tipo quando nao tem o que dizer; o grupo ja diz.
      subtitle: h.type === "cliente" ? formatDoc(h.subtitle.replace(/^Cliente$/, "")).replace("—", "") : h.type === "fornecedor" ? "" : h.subtitle,
      href: h.href,
      remoto: true,
    }));
    return [...telas.slice(0, 4), ...registros];
  }, [items, digitado, buscavel, busca.data]);

  useEffect(() => {
    setActive(0);
  }, [digitado]);

  const indice = Math.min(active, entradas.length - 1);
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${indice}`)?.scrollIntoView({ block: "nearest" });
  }, [open, indice, listId]);

  function fechar() {
    setOpen(false);
    setQ("");
    // No celular a busca fica aberta enquanto tem foco; sem soltar o foco ela
    // continuaria cobrindo a barra depois de navegar.
    inputRef.current?.blur();
  }

  function abrir(e: Entrada) {
    const [path, qs] = e.href.split("?");
    const id = new URLSearchParams(qs ?? "").get("id");
    void navigate({ to: path, search: id ? { id: Number(id) } : {} } as never);
    fechar();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!entradas.length) return;
      e.preventDefault();
      setOpen(true);
      const passo = e.key === "ArrowDown" ? 1 : -1;
      setActive((indice + passo + entradas.length) % entradas.length);
    } else if (e.key === "Enter") {
      const alvo = entradas[indice];
      // Registro ainda do termo anterior: nao abre a ficha errada.
      if (alvo && !(alvo.remoto && atualizando)) abrir(alvo);
    } else if (e.key === "Escape") {
      fechar();
    }
  }

  const semResposta = buscavel && entradas.length === 0;

  return (
    <div className="topbar-search group relative w-full max-w-xl min-w-0">
      <Search
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground group-focus-within:text-primary"
        aria-hidden
      />
      <Input
        ref={inputRef}
        id="global-search"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && entradas.length ? `${listId}-${indice}` : undefined}
        autoComplete="off"
        spellCheck={false}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        placeholder="Buscar tela, produto, cliente ou venda…"
        aria-label="Buscar tela, produto, cliente ou venda"
        className="border-border bg-background pr-16 pl-9 focus-visible:bg-card"
      />
      {atualizando && open ? (
        <span className="absolute top-1/2 right-3 -translate-y-1/2">
          <Spinner className="size-4" />
        </span>
      ) : (
        <Kbd className="topbar-kbd absolute top-1/2 right-2 -translate-y-1/2">{shortcutHint}</Kbd>
      )}
      {open ? (
        <div
          // Clicar no painel nao tira o foco do campo (o `onBlur` fecharia a
          // lista antes do clique chegar no item).
          onMouseDown={(e) => e.preventDefault()}
          className="topbar-results absolute top-[calc(100%+0.375rem)] z-40 w-full overflow-hidden rounded-xl border border-border bg-popover shadow-pop"
        >
          {busca.isError && buscavel ? (
            <p className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm text-destructive" role="alert">
              <TriangleAlert className="size-4 shrink-0" aria-hidden />
              Não foi possível buscar os registros agora.
            </p>
          ) : null}
          {semResposta ? (
            <div className="flex flex-col items-center px-6 py-9 text-center" role="status">
              {atualizando ? (
                <p className="text-sm text-muted-foreground">Buscando…</p>
              ) : (
                <>
                  <SearchX className="size-5 text-muted-foreground" aria-hidden />
                  <p className="mt-3 text-sm font-medium">Nada encontrado para “{digitado}”</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Tente o código de barras, o CPF ou parte do nome.
                  </p>
                </>
              )}
            </div>
          ) : (
            <ul
              id={listId}
              role="listbox"
              aria-label="Resultados da busca"
              className="max-h-[min(26rem,60dvh)] overflow-y-auto p-1.5"
            >
              {entradas.map((e, i) => (
                <Fragment key={e.key}>
                  {e.grupo !== entradas[i - 1]?.grupo ? (
                    <li role="presentation" className={cn("ed-label px-2.5 pb-1", i ? "pt-2.5" : "pt-1")}>
                      {e.grupo}
                    </li>
                  ) : null}
                  <li
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === indice}
                    onMouseMove={() => setActive(i)}
                    onClick={() => abrir(e)}
                    className={cn(
                      "flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 text-sm",
                      i === indice && "bg-accent text-accent-foreground",
                      e.remoto && atualizando && "opacity-60",
                    )}
                  >
                    <e.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">
                      <Destaque texto={e.title} termo={digitado} />
                    </span>
                    {e.subtitle ? (
                      <span className="tabular shrink-0 text-xs text-muted-foreground">{e.subtitle}</span>
                    ) : null}
                    <CornerDownLeft
                      className={cn("size-3.5 shrink-0 text-muted-foreground", i !== indice && "invisible")}
                      aria-hidden
                    />
                  </li>
                </Fragment>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
