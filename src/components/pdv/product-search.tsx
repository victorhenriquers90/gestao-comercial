import { PackageSearch, Search, TriangleAlert } from "lucide-react";
import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { toast } from "sonner";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { openWindow, useScanner } from "@/hooks/use-scanner";
import { labelTileStyle } from "@/lib/chart";
import { formatBRL } from "@/lib/format";
import { SEM_PERMISSAO } from "@/lib/permissions";
import { scannedProduct } from "@/lib/scanner";
import { searchPosFn } from "@/lib/server/catalog";
import { cn } from "@/lib/utils";
import type { Hit } from "./sale-model";

type Status = "idle" | "loading" | "done" | "error";

type Props = {
  storeId: number;
  onPick: (hit: Hit) => void;
  /**
   * Teclas com o campo VAZIO vao pro cupom (setas, +, -, Delete). Com texto,
   * o campo e da busca -- SKU tem hifen ("CAM-001-PRE-P"), entao "-" nunca
   * pode ser atalho enquanto se digita.
   */
  onEmptyKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  /** Bipou com o foco em outro lugar: ele vem pra busca. No tablet nao: abriria o teclado da tela. */
  focusOnScan?: boolean;
  disabled?: boolean;
};

/**
 * Busca de produto do PDV: o campo mais usado da tela.
 *
 * Resultados num painel suspenso sobre o cupom, nao numa coluna fixa: a
 * lista de resultados e transitoria (vive enquanto se digita), e antes ela
 * ocupava 70% da tela enquanto a VENDA -- o que o operador precisa ver a
 * tarde inteira -- ficava espremida num canto com um item visivel.
 */
export const ProductSearch = forwardRef<HTMLInputElement, Props>(function ProductSearch(
  { storeId, onPick, onEmptyKeyDown, focusOnScan, disabled },
  ref,
) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [active, setActive] = useState(0);
  const [aberto, setAberto] = useState(false);
  const [semPermissao, setSemPermissao] = useState(false);
  /** Codigo bipado que ainda espera a resposta do servidor. */
  const [lendo, setLendo] = useState<string | null>(null);
  const listId = useId();
  const seq = useRef(0);
  const listRef = useRef<HTMLUListElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inputRef.current!, []);
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;

  /*
    Leitor de codigo de barras: o produto entra esteja o foco onde estiver. Cada
    codigo e procurado por conta propria, na ordem em que chegou, sem passar pelo
    campo -- la o segundo bipe emendava no primeiro, se a resposta demorasse ou se
    o codigo nao fosse cadastrado, e nenhum dos dois entrava.
  */
  const fila = useRef(Promise.resolve());
  useScanner((codigo) => {
    if (openWindow()) {
      toast.warning("O produto não entrou na venda. Feche o que está aberto e leia o código de novo.", {
        id: "bipe-recusado",
      });
      return;
    }
    // Tirar o foco do campo confirma o que a pessoa escreveu nele (a quantidade).
    if (focusOnScan) inputRef.current?.focus();
    else if (document.activeElement !== inputRef.current) document.getElementById("conteudo")?.focus();
    setQ("");
    fila.current = fila.current.then(() => procurar(codigo));
  });

  async function procurar(codigo: string) {
    setLendo(codigo);
    let hit: Hit | undefined;
    try {
      hit = scannedProduct(await searchPosFn({ data: { q: codigo, storeId } }), codigo);
    } catch {
      // Sem conexao ou sem permissao: a busca, logo abaixo, tenta de novo e explica.
    }
    setLendo(null);
    if (hit) {
      onPickRef.current(hit);
    } else if (!inputRef.current?.value) {
      setQ(codigo);
      setAberto(true);
    } else {
      toast.error(`O código ${codigo} não entrou na venda. Leia de novo.`);
    }
  }

  // Com o foco em outro lugar, a lista que o bipe abriu nao recebe o blur que a fecha.
  useEffect(() => {
    if (!aberto) return;
    const fora = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setAberto(false);
    };
    document.addEventListener("pointerdown", fora);
    return () => document.removeEventListener("pointerdown", fora);
  }, [aberto]);

  useEffect(() => {
    const termo = q.trim();
    if (!termo || !storeId) {
      seq.current++;
      setHits([]);
      setStatus("idle");
      return;
    }
    const minha = ++seq.current;
    setStatus("loading");
    const t = setTimeout(async () => {
      try {
        const rows = await searchPosFn({ data: { q: termo, storeId } });
        // Resposta velha (o operador ja digitou outra coisa) nao pinta a
        // lista de agora -- antes a ultima a CHEGAR ganhava, nao a ultima
        // digitada.
        if (minha !== seq.current) return;
        // Leitor de codigo de barras: um resultado exato entra direto.
        if (rows.length === 1 && /^\d{8,}$/.test(termo)) {
          onPickRef.current(rows[0]!);
          setQ("");
          setHits([]);
          setStatus("idle");
          return;
        }
        setHits(rows);
        setActive(0);
        setStatus("done");
      } catch (e) {
        if (minha !== seq.current) return;
        setHits([]);
        setSemPermissao(e instanceof Error && e.message === SEM_PERMISSAO);
        setStatus("error");
      }
    }, 120);
    return () => clearTimeout(t);
  }, [q, storeId]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function escolher(hit: Hit) {
    onPick(hit);
    setQ("");
    setHits([]);
    setStatus("idle");
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!q) {
      onEmptyKeyDown?.(e);
      return;
    }
    if (e.key === "ArrowDown" && hits.length) {
      e.preventDefault();
      setAberto(true);
      setActive((i) => (i + 1) % hits.length);
    } else if (e.key === "ArrowUp" && hits.length) {
      e.preventDefault();
      setActive((i) => (i - 1 + hits.length) % hits.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = hits[active];
      if (hit && status === "done") escolher(hit);
    } else if (e.key === "Escape") {
      // Esc aqui limpa a busca e para: sem isto ele subia pro atalho global
      // e fechava junto qualquer outra coisa aberta.
      e.stopPropagation();
      setQ("");
    }
  }

  const termo = q.trim();
  const mostrarPainel = aberto && termo.length > 0 && status !== "idle";

  return (
    <div ref={rootRef} className="pdv-search">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={mostrarPainel}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={mostrarPainel && hits[active] ? `${listId}-${active}` : undefined}
          aria-label="Buscar produto por nome, código ou código de barras"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={q}
          placeholder={lendo ? `Buscando ${lendo}…` : "Código de barras, SKU ou nome do produto"}
          className="pdv-search-input"
          onChange={(e) => {
            setQ(e.target.value);
            setAberto(true);
          }}
          onFocus={() => setAberto(true)}
          onBlur={() => setAberto(false)}
          onKeyDown={onKeyDown}
        />
        <span className="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-2">
          {status === "loading" || lendo ? <Spinner className="size-4" /> : null}
          <Kbd>F2</Kbd>
        </span>
      </div>

      {mostrarPainel ? (
        <div className="pdv-search-panel" role="presentation" onMouseDown={(e) => e.preventDefault()}>
          {status === "error" ? (
            <p className="flex items-center gap-2 px-4 py-3 text-sm text-destructive" role="alert">
              <TriangleAlert className="size-4 shrink-0" />
              {semPermissao
                ? "Seu perfil não tem permissão para buscar produtos."
                : "Não foi possível buscar agora. Verifique a conexão e tente de novo."}
            </p>
          ) : status === "done" && hits.length === 0 ? (
            <div className="flex items-center gap-3 px-4 py-3 text-sm" role="status">
              <PackageSearch className="size-5 shrink-0 text-warning" />
              <div>
                <p className="font-medium">Nenhum produto encontrado para “{termo}”</p>
                <p className="text-xs text-muted-foreground">Confira o código ou busque pelo nome.</p>
              </div>
            </div>
          ) : status === "loading" && hits.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground" role="status">
              Buscando…
            </p>
          ) : (
            <>
              <ul ref={listRef} id={listId} role="listbox" aria-label="Produtos encontrados" className="pdv-search-list">
                {hits.map((h, i) => (
                  <li
                    key={h.variantId}
                    id={`${listId}-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={i === active}
                    className={cn("pdv-search-option", i === active && "is-active")}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => escolher(h)}
                  >
                    <span
                      className="tile-photo size-9 shrink-0"
                      style={h.imageUrl ? undefined : labelTileStyle(h.label)}
                    >
                      {h.imageUrl ? (
                        <img src={h.imageUrl} alt="" />
                      ) : (
                        <span className="tile-photo-fallback text-sm" style={{ color: "inherit" }}>
                          {h.label.slice(0, 1)}
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{h.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {h.sku ?? "sem SKU"}
                        {" · "}
                        <span className={cn(h.stock <= 0 && "font-medium text-warning")}>
                          {h.stock <= 0 ? "sem estoque" : `estoque ${h.stock}`}
                        </span>
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-sm font-semibold tabular">{formatBRL(h.price)}</span>
                      {h.listPrice > h.price ? (
                        <span className="block text-xs text-muted-foreground tabular line-through">
                          {formatBRL(h.listPrice)}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="pdv-search-hint">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> navegar <Kbd>Enter</Kbd> adicionar <Kbd>Esc</Kbd> limpar
              </p>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
});
