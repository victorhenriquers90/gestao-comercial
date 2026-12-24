import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useDebounced } from "@/hooks/use-debounced";
import { cn } from "@/lib/utils";

export type PickerRow = { title: string; subtitle?: string; aside?: string };

export type SearchPickerProps<T extends { id: number }, V extends { id: number; name: string }> = {
  value: V | null;
  /** `auto`: escolhido por `autoPick`, sem clique nem Enter. */
  onChange: (v: V | null, auto?: boolean) => void;
  /** Prefixo da chave do react-query (o termo digitado é acrescentado). Comece pela chave que a tela invalida. */
  queryKey: readonly unknown[];
  search: (term: string, limit: number) => Promise<{ items: T[]; total: number }>;
  toValue: (item: T) => V;
  describe: (item: T) => PickerRow;
  placeholder: string;
  ariaLabel: string;
  /** Texto do botão que desfaz a escolha, ex.: "Trocar produto". */
  changeLabel: string;
  listLabel: string;
  emptyText: string;
  noMatchText: (term: string) => string;
  /** Escolhe sozinho quando o resultado chega (codigo de barras bipado). */
  autoPick?: (items: T[], term: string) => T | undefined;
  disabled?: boolean;
};

const PAGE = 8;

/**
 * Escolha de UM registro por busca digitada.
 *
 * Substitui o <select> com todos os registros: as listagens cortavam em 200 (em
 * ordem alfabética) sem avisar, então num cadastro maior o item simplesmente
 * não existia para a tela; e um <select> de centenas de linhas não é navegável
 * de qualquer forma. Aqui o servidor busca e devolve poucos resultados — o
 * cadastro pode crescer.
 *
 * A lista de resultados fica no fluxo da página (não flutuante): dentro de um
 * diálogo com rolagem, um painel absoluto seria cortado na borda.
 */
export function SearchPicker<T extends { id: number }, V extends { id: number; name: string }>({
  value,
  onChange,
  queryKey,
  search,
  toValue,
  describe,
  placeholder,
  ariaLabel,
  changeLabel,
  listLabel,
  emptyText,
  noMatchText,
  autoPick,
  disabled,
}: SearchPickerProps<T, V>) {
  const [q, setQ] = useState("");
  const [aberto, setAberto] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const trocarRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const focarTrocar = useRef(false);
  const fechar = useRef<ReturnType<typeof setTimeout>>(undefined);
  const termo = useDebounced(q.trim(), 200);

  const result = useQuery({
    queryKey: [...queryKey, termo],
    queryFn: () => search(termo, PAGE),
    enabled: aberto && !value,
    placeholderData: keepPreviousData,
  });
  const items = result.data?.items ?? [];
  const total = result.data?.total ?? 0;
  // Enquanto o termo digitado ainda não virou consulta (debounce) ou a
  // consulta nova não voltou, o que está na tela é do termo anterior.
  const atualizando = result.isFetching || q.trim() !== termo;

  useEffect(() => {
    setActive(0);
  }, [termo]);

  useEffect(() => {
    if (!value && refocus.current) {
      refocus.current = false;
      inputRef.current?.focus();
      setAberto(true);
    }
    // O campo some quando a escolha vira etiqueta. Sem passar o foco adiante,
    // o Tab recomecava do primeiro campo do dialogo.
    if (value && focarTrocar.current) trocarRef.current?.focus();
    focarTrocar.current = false;
  }, [value]);

  useEffect(() => () => clearTimeout(fechar.current), []);

  function escolher(item: T, auto = false) {
    focarTrocar.current = true;
    onChange(toValue(item), auto);
    setQ("");
    setAberto(false);
  }

  // Leitor de codigo digita e manda Enter antes de a resposta chegar.
  const bipado = aberto && !atualizando && termo ? autoPick?.(items, termo) : undefined;
  useEffect(() => {
    if (bipado) escolher(bipado, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bipado]);

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // Lista fechada (Tab ate o campo, ou Esc): a tecla abre em vez de escolher
    // as cegas um item que nao esta na tela.
    if (!aberto && (e.key === "ArrowDown" || e.key === "Enter")) {
      e.preventDefault();
      setAberto(true);
    } else if (e.key === "ArrowDown" && items.length) {
      e.preventDefault();
      setActive((i) => (i + 1) % items.length);
    } else if (e.key === "ArrowUp" && items.length) {
      e.preventDefault();
      setActive((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === "Enter") {
      // Nunca deixa o Enter enviar/fechar o formulário em volta.
      e.preventDefault();
      const hit = items[active];
      if (hit && !atualizando) escolher(hit);
    }
  }

  // O Radix Dialog escuta Escape na captura do `document`, antes de qualquer
  // handler do React: um stopPropagation no onKeyDown chega tarde e o Escape
  // que só devia fechar a lista fechava o diálogo inteiro (e perdia o
  // formulário). A captura em `window` roda antes da do `document`.
  const escapavel = !value && !disabled && (aberto || q !== "");
  useEffect(() => {
    if (!escapavel) return;
    function onEscape(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape" || document.activeElement !== inputRef.current) return;
      e.stopPropagation();
      setQ("");
      setAberto(false);
    }
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [escapavel]);

  if (value) {
    return (
      <div className="flex h-10 items-center gap-2 rounded-md border border-input bg-muted/60 pr-2 pl-3 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium" title={value.name}>
          {value.name}
        </span>
        <button
          ref={trocarRef}
          type="button"
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
          aria-label={`${changeLabel} (${value.name})`}
          title={changeLabel}
          disabled={disabled}
          onClick={() => {
            refocus.current = true;
            onChange(null);
          }}
        >
          <X className="size-4" />
        </button>
      </div>
    );
  }

  const mostrarPainel = aberto && !disabled;
  const activeItem = items[active];

  return (
    <div>
      <div className="relative">
        <Input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={mostrarPainel}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={mostrarPainel && activeItem ? `${listId}-${active}` : undefined}
          aria-label={ariaLabel}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={q}
          placeholder={placeholder}
          onChange={(e) => {
            setQ(e.target.value);
            setAberto(true);
          }}
          // Abre no clique e na digitacao, nao no foco: passar pelo campo com
          // Tab, ou so abrir o dialogo, empurrava o formulario para baixo.
          onClick={() => setAberto(true)}
          onFocus={() => {
            clearTimeout(fechar.current);
            focarTrocar.current = false;
          }}
          onBlur={() => {
            // Um instante depois, nunca durante o blur: a lista saindo da tela
            // com o foco "no ar" fazia o Radix puxa-lo de volta pro dialogo, e
            // o Tab nunca chegava ao campo seguinte. A espera tambem segura o
            // layout ate o fim do clique num botao abaixo da lista.
            clearTimeout(fechar.current);
            fechar.current = setTimeout(() => setAberto(false), 160);
          }}
          onKeyDown={onKeyDown}
        />
        {mostrarPainel && atualizando ? (
          <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2">
            <Spinner className="size-4" />
          </span>
        ) : null}
      </div>
      {mostrarPainel ? (
        <div
          className="mt-1 overflow-hidden rounded-lg border border-border bg-card"
          role="presentation"
          onMouseDown={(e) => e.preventDefault()}
          // O campo costuma vir dentro de um <label>: sem isto, o clique na
          // opcao repercutia no campo e reabria a lista recem-fechada.
          onClick={(e) => e.preventDefault()}
        >
          {result.isError ? (
            <p className="flex items-center gap-2 px-3 py-2.5 text-sm text-destructive" role="alert">
              <TriangleAlert className="size-4 shrink-0" />
              Não foi possível buscar agora. Tente de novo.
            </p>
          ) : result.isPending ? (
            <p className="px-3 py-2.5 text-sm text-muted-foreground" role="status">
              Buscando…
            </p>
          ) : items.length === 0 ? (
            <p className="px-3 py-2.5 text-sm text-muted-foreground" role="status">
              {termo ? noMatchText(termo) : emptyText}
            </p>
          ) : (
            <>
              <ul
                id={listId}
                role="listbox"
                aria-label={listLabel}
                className={cn("max-h-56 overflow-y-auto", atualizando && "opacity-60")}
              >
                {items.map((item, i) => {
                  const row = describe(item);
                  return (
                    <li
                      key={item.id}
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={i === active}
                      className={cn(
                        "flex cursor-pointer items-center gap-3 px-3 py-2 text-sm",
                        i === active ? "bg-muted" : "hover:bg-muted/60",
                      )}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => escolher(item)}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{row.title}</span>
                        {row.subtitle ? (
                          <span className="block truncate text-xs text-muted-foreground">{row.subtitle}</span>
                        ) : null}
                      </span>
                      {row.aside ? (
                        <span className="tabular shrink-0 text-xs text-muted-foreground">{row.aside}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {total > items.length ? (
                <p className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
                  Mostrando {items.length} de {total} — digite para refinar.
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
