import {
  ArrowDown,
  ArrowDownRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  ChevronRight,
  Inbox,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { formatPct } from "@/lib/format";
import { pageRangeLabel, type SortDir } from "@/lib/paging";
import { SEM_PERMISSAO } from "@/lib/permissions";
import { mensagemDeErro } from "@/lib/run-action";
import { cn } from "@/lib/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Skeleton } from "./ui/card";

/**
 * Cabecalho de pagina: titulo SEMPRE na primeira linha, descricao embaixo em
 * frase normal. A descricao ja ficou acima do titulo, em maiuscula: o olho lia
 * "PAGAR, RECEBER, DESPESAS..." antes do nome da tela, e o titulo aparecia em
 * tres alturas diferentes conforme a pagina (90, 116 e 134px).
 */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      {/* basis-80 + flex-1: a descricao longa quebra em duas linhas em vez de
          empurrar o botao de acao para baixo do titulo. */}
      <div className="min-w-0 flex-1 basis-80">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
        {description ? (
          <p className="mt-0.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>select]:min-w-0 max-sm:[&>select]:flex-1 max-sm:[&>select]:basis-36">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Estado vazio: a mesma caixa que a tabela ocuparia, com o texto no centro.
 * Dentro de um cartao (`data-slot="card"`) perde a propria moldura.
 */
export function EmptyState({
  title,
  description,
  action,
  icon: Icon = Inbox,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <div className="enter-fade flex flex-col items-center justify-center rounded-xl border border-border bg-card px-6 py-14 text-center shadow-soft in-data-[slot=card]:border-0 in-data-[slot=card]:bg-transparent in-data-[slot=card]:py-10 in-data-[slot=card]:shadow-none">
      <span className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
        <Icon className="size-5" aria-hidden />
      </span>
      <p className="mt-4 text-base font-semibold text-balance">{title}</p>
      {description ? (
        <p className="mt-1 max-w-md text-sm leading-relaxed text-pretty text-muted-foreground">{description}</p>
      ) : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

/** "R$ 1.032,00" com o "R$" menor e mais claro: o olho cai direto no numero. */
export function MoneyText({ value }: { value: string }) {
  const m = /^(-?)(R\$)\s*(.+)$/.exec(value);
  if (!m) return value;
  return (
    <>
      {m[1]}
      <span className="money-unit">{m[2]}&nbsp;</span>
      {m[3]}
    </>
  );
}

const ZERO = /^-?(R\$\s*)?0(,0+)?%?$/;

/**
 * Celula da faixa de indicadores (`.kpi-grid`, em styles.css, e o cartao).
 *
 * `tone` so aparece quando ha o que fazer: aviso e perigo pintam o numero e
 * ganham icone; "R$ 0,00" nunca acende. "success" existe para quem chama dizer
 * que o numero e bom, mas nao pinta nada: com metade da faixa verde, o
 * vermelho que importa deixava de chamar atencao.
 *
 * O numero pode levar ao que ele conta: `to` abre a tela, `onClick` filtra a
 * lista de baixo (`active` = filtro ligado). A area clicavel e a celula toda.
 */
export function KpiCard({
  label,
  value,
  hint,
  trend,
  tone = "default",
  to,
  search,
  onClick,
  active,
}: {
  label: string;
  value: string;
  hint?: string;
  trend?: { value: number; label: string };
  tone?: "default" | "success" | "warning" | "danger";
  to?: string;
  search?: Record<string, unknown>;
  onClick?: () => void;
  active?: boolean;
}) {
  const alerta = (tone === "warning" || tone === "danger") && !ZERO.test(value);
  const variacao = trend ? Math.round(trend.value * 10) / 10 : 0;
  return (
    <div
      className={cn(
        "kpi-card",
        alerta && (tone === "danger" ? "kpi-card-danger" : "kpi-card-warning"),
        active && "is-active",
      )}
    >
      <p className="kpi-label">
        {to ? (
          <Link to={to} search={(search ?? {}) as never} className="kpi-link truncate" title={label}>
            {label}
          </Link>
        ) : onClick ? (
          <button type="button" onClick={onClick} aria-pressed={active ?? false} className="kpi-link truncate" title={label}>
            {label}
          </button>
        ) : (
          <span className="truncate" title={label}>
            {label}
          </span>
        )}
        {alerta ? <TriangleAlert className="size-3.5 shrink-0" aria-hidden /> : null}
        {to || onClick ? <ChevronRight className="kpi-go size-3.5 shrink-0" aria-hidden /> : null}
      </p>
      <p className="kpi-value" data-len={value.length >= 15 ? "l" : value.length >= 13 ? "m" : undefined}>
        <MoneyText value={value} />
      </p>
      {/* Sem linha reservada quando nao ha rodape: o subgrid ja alinha as
          celulas da mesma faixa. */}
      {hint || trend ? (
        <p className="kpi-foot flex flex-wrap items-center gap-x-1.5">
          {trend ? (
            <>
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 font-medium",
                  variacao > 0 && "text-success",
                  variacao < 0 && "text-destructive",
                )}
              >
                {variacao > 0 ? <ArrowUpRight className="size-3.5" aria-hidden /> : null}
                {variacao < 0 ? <ArrowDownRight className="size-3.5" aria-hidden /> : null}
                {variacao > 0 ? "+" : ""}
                {formatPct(variacao)}
              </span>
              <span>{trend.label}</span>
            </>
          ) : null}
          {hint ? <span>{hint}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Numero grande com rotulo pequeno em cima -- o terceiro jeito (depois do
 * `KpiCard` e de texto solto) que telas como caixa.tsx repetiam a mao pra
 * mostrar "Contado"/"Esperado"/etc. Nao e `KpiCard`: `Stat` nao e um
 * ladrilho de resumo da tela inteira, e um numero dentro de um bloco maior
 * (um resumo de contagem, uma comparacao lado a lado) que so empresta o
 * MESMO par rotulo+valor, em dois tamanhos (`lg` pros tres-numeros-lado-a-
 * lado, `xl` pro numero sozinho de destaque) e dois arranjos (`column`,
 * rotulo em cima; `row`, rotulo e valor na mesma linha, encostados nas
 * pontas -- o resumo "Contado na gaveta: R$ X" no rodape de um formulario).
 */
export function Stat({
  label,
  value,
  size = "lg",
  layout = "column",
  className,
}: {
  label: string;
  value: string;
  size?: "lg" | "xl";
  layout?: "column" | "row";
  className?: string;
}) {
  if (layout === "row") {
    return (
      <div className={cn("flex items-baseline justify-between", className)}>
        <span className="ed-label">{label}</span>
        <span className={cn("font-semibold tracking-tight", size === "xl" ? "text-2xl" : "text-xl")}>
          <MoneyText value={value} />
        </span>
      </div>
    );
  }
  return (
    <div className={className}>
      <p className="ed-label">{label}</p>
      <p className={cn("mt-0.5 font-semibold tracking-tight", size === "xl" ? "text-2xl" : "text-xl")}>
        <MoneyText value={value} />
      </p>
    </div>
  );
}

/**
 * Props pra espalhar num elemento que abre um detalhe ao clicar (padrão já
 * usado em clientes/fornecedores/produtos/compras/vendas numa `<tr>`, e em
 * crm.tsx num `<Card>` do quadro — sempre com `className="cursor-pointer"`
 * do lado de fora). Genérico no tipo do elemento (`HTMLElement` por padrão)
 * de propósito: a mesma falta de teclado vale pra qualquer coisa clicável,
 * não só linha de tabela.
 *
 * Sem isto, o elemento só funcionava no mouse: nenhum tinha `tabIndex`,
 * `onKeyDown` ou `role` — quem navega só pelo teclado não alcançava o
 * detalhe nenhum jeito. `role="button"` em vez de deixar a `<tr>` como
 * `row` implícito é de propósito: o elemento JÁ FUNCIONA como botão (um alvo
 * clicável, uma ação), então anunciar ele como tal é mais honesto que
 * fingir que é só uma linha de dado estática — o alternativo (manter
 * `role="row"` e só adicionar foco/tecla) deixaria quem usa leitor de tela
 * focando em algo "clicável" sem o leitor nunca avisar que dá pra ativar.
 * Mesmo botão (Enter e Espaço) que qualquer `<button>` nativo já aceita.
 */
export function clickableRow<T extends HTMLElement = HTMLElement>(onClick: () => void) {
  return {
    role: "button" as const,
    tabIndex: 0,
    onClick,
    onKeyDown: (e: KeyboardEvent<T>) => {
      // So reage quando o Enter/Espaco aconteceu na PROPRIA linha. Linha
      // com botao de acao rapida dentro (ex.: "Receber" em compras.tsx) ja
      // tem seu proprio onClick com stopPropagation — isso cobre cliques
      // de mouse, mas keydown continua borbulhando (evento diferente).
      // Sem este filtro, apertar Enter com foco no botao INTERNO disparava
      // a acao dele E a da linha, em dobro.
      if (e.target !== e.currentTarget) return;
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      onClick();
    },
  };
}

export function TableWrap({ children }: { children: ReactNode }) {
  return (
    // Altura maxima (`.table-box`) + `overflow-auto`, nao so `overflow-x-auto`: item 175
    // do HANDOFF provou (repro isolado, fora da pagina) que `overflow-x:
    // auto` sozinho sequestra o `sticky top-0` do cabecalho pros DOIS
    // eixos, nao so o horizontal -- nao tem como ter "rolagem horizontal
    // isolada" E "cabecalho grudando no scroll da PAGINA" no mesmo
    // elemento, CSS puro nao permite. Escolhido aqui: a tabela ganha
    // caixa de rolagem PROPRIA (as duas direcoes) com altura maxima, e o
    // cabecalho gruda DENTRO dela -- so entao sticky faz sentido (o
    // scroll que ele vigia e o da propria caixa, nao mais o da pagina).
    // Tabela curta nao muda nada -- a altura maxima so pesa em lista longa,
    // que e justamente onde perder o cabecalho rolando doia de verdade.
    // Dentro de cartao ou dialogo perde a sombra: a moldura ja existe.
    <div className="table-box enter-fade overflow-auto rounded-xl border border-border bg-card shadow-soft in-data-[slot=card]:rounded-lg in-data-[slot=card]:shadow-none in-[[role=dialog]]:rounded-lg in-[[role=dialog]]:shadow-none">
      {children}
    </div>
  );
}

export function DataTable({ headers, children }: { headers: ReactNode; children: ReactNode }) {
  return (
    <TableWrap>
      <table className="data-table w-full min-w-[640px] text-left text-sm print:min-w-0">
        {/*
          Sem `backdrop-blur-sm` e com fundo OPACO.

          `backdrop-filter` num `<thead>` fazia o texto do cabecalho sumir --
          reproduzido e isolado no navegador: removendo so o filtro, com o
          mesmo fundo translucido, "DESCRIÇÃO FORNECEDOR VENCIMENTO VALOR"
          volta a aparecer. `backdrop-filter` cria contexto de empilhamento e
          bloco de contencao, e aplicado em secao de tabela o Chromium perde
          a pintura do proprio conteudo.

          Isso valia para TODA tabela do sistema: as telas de lista estavam
          sem cabeçalho de coluna, que e a estrutura de leitura principal de
          um ERP.

          Opaco tambem e melhor de ler: cabecalho fixo translucido por cima
          de linhas rolando embaixo embaralha os dois.
        */}
        <thead className="sticky top-0 z-10 shadow-[inset_0_-1px_0_var(--color-border)]">{headers}</thead>
        <tbody>{children}</tbody>
      </table>
    </TableWrap>
  );
}

/**
 * O alinhamento padrao do cabecalho vive no CSS (`.data-table thead th`), nao
 * numa utilitaria aqui.
 *
 * Com `text-left` fixo neste componente, uma coluna marcada `col-num` ficava
 * com a celula a direita e o TITULO a esquerda -- pior que nao alinhar nada.
 * No Tailwind v4 a camada `utilities` vem depois de `components`, entao a
 * utilitaria vence a regra do `.data-table` por ordem de camada, mesmo tendo
 * especificidade menor. Tirando a utilitaria daqui, as duas regras passam a
 * conviver na mesma camada e a mais especifica decide.
 */
export type SortState<K extends string> = { key: K; dir: SortDir };

/**
 * Clique na MESMA coluna alterna asc/desc; clique numa coluna DIFERENTE
 * troca de coluna e começa em "asc" -- convenção comum de planilha, só
 * precisa de um lugar pra não repetir essa regra em cada tela que ordena.
 */
export function toggleSort<K extends string>(current: SortState<K>, key: K): SortState<K> {
  if (current.key !== key) return { key, dir: "asc" };
  return { key, dir: current.dir === "asc" ? "desc" : "asc" };
}

/** Respiro lateral das celulas; as pontas ganham mais, por causa do canto arredondado da caixa. */
const CELL = "px-3 first:pl-4 last:pr-4 @[80rem]/main:px-4 @[80rem]/main:first:pl-5 @[80rem]/main:last:pr-5";

/**
 * Cabeçalho de coluna. Sem `sortKey`/`sort`/`onSort` continua uma `<th>`
 * simples (maioria das colunas, ex. "Ações"); com os três, vira botão
 * clicável com seta indicando a direção -- mesmo cabeçalho, affordance a
 * mais só onde faz sentido ordenar.
 *
 * O alinhamento padrao do cabecalho vive no CSS (`.data-table thead th`), nao
 * numa utilitaria aqui.
 *
 * Com `text-left` fixo neste componente, uma coluna marcada `col-num` ficava
 * com a celula a direita e o TITULO a esquerda -- pior que nao alinhar nada.
 * No Tailwind v4 a camada `utilities` vem depois de `components`, entao a
 * utilitaria vence a regra do `.data-table` por ordem de camada, mesmo tendo
 * especificidade menor. Tirando a utilitaria daqui, as duas regras passam a
 * conviver na mesma camada e a mais especifica decide.
 */
export function Th<K extends string>({
  children,
  className,
  sortKey,
  sort,
  onSort,
}: {
  children?: ReactNode;
  className?: string;
  sortKey?: K;
  sort?: SortState<K>;
  onSort?: (key: K) => void;
}) {
  if (sortKey == null || onSort == null) {
    return <th className={cn(CELL, "ed-label py-2.5", className)}>{children}</th>;
  }
  const active = sort?.key === sortKey;
  return (
    <th
      className={cn(CELL, "ed-label py-2.5", className)}
      aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}
    >
      <button
        type="button"
        className={cn(
          "-mx-1 inline-flex items-center gap-1 rounded-xs px-1 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
          active && "text-foreground",
        )}
        onClick={() => onSort(sortKey)}
        aria-label={`Ordenar por ${typeof children === "string" ? children : "esta coluna"}`}
      >
        {children}
        {active ? (
          sort!.dir === "asc" ? (
            <ArrowUp className="size-3" />
          ) : (
            <ArrowDown className="size-3" />
          )
        ) : (
          <ArrowUpDown className="size-3 opacity-45" />
        )}
      </button>
    </th>
  );
}

export function Td({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cn(CELL, "py-2.5 align-middle", className)}>{children}</td>;
}

/** Cabecalho da coluna de botoes: sem texto na tela, com nome no leitor de tela. */
export function ThActions() {
  return (
    <Th className="w-px">
      <span className="sr-only">Ações</span>
    </Th>
  );
}

/**
 * Celula de botoes: encostada na borda direita e numa linha so. A acao
 * principal vem por ULTIMO, como no rodape dos dialogos -- assim ela cai no
 * mesmo lugar tenha a linha um botao ou tres.
 */
export function TdActions({ children }: { children?: ReactNode }) {
  return (
    <Td className="td-actions w-px">
      <div className="flex items-center justify-end gap-1 whitespace-nowrap">{children}</div>
    </Td>
  );
}

/** Consulta que falhou, com a causa em portugues e a saida: repetir so o que deu erro. */
export function QueryError({ error, fallback }: { error: unknown; fallback: string }) {
  const qc = useQueryClient();
  const [tentando, setTentando] = useState(false);
  const semPermissao = error instanceof Error && error.message === SEM_PERMISSAO;
  async function repetir() {
    setTentando(true);
    try {
      await qc.refetchQueries({ type: "active", predicate: (q) => q.state.status === "error" });
    } finally {
      setTentando(false);
    }
  }
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive"
    >
      <p>{mensagemDeErro(error, fallback)}</p>
      {semPermissao ? null : (
        <Button variant="outline" size="sm" disabled={tentando} onClick={() => void repetir()}>
          {tentando ? "Tentando…" : "Tentar de novo"}
        </Button>
      )}
    </div>
  );
}

/**
 * Rodape de listagem paginada ("101–200 de 250", Anterior/Próxima). Some
 * quando tudo cabe numa pagina. `offset` e `shown` descrevem a janela atual.
 */
export function Pager({
  page,
  pageSize,
  shown,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  shown: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (total <= pageSize) return null;
  return (
    <div className="mt-3 flex items-center justify-between gap-3 text-sm text-muted-foreground">
      <span aria-live="polite">{pageRangeLabel(page * pageSize, shown, total)}</span>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={page === 0}
          onClick={() => onPage(Math.max(0, page - 1))}
        >
          Anterior
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={(page + 1) * pageSize >= total}
          onClick={() => onPage(page + 1)}
        >
          Próxima
        </Button>
      </div>
    </div>
  );
}

/** Mesmas caixas da tela pronta (cabecalho, faixa de indicadores, tabela), para nada pular quando os dados chegam. */
export function PageSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <div aria-busy="true">
      <div className="mb-5">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="mt-1.5 h-4 w-72 max-w-full" />
      </div>
      <KpiSkeleton cards={cards} />
      <Skeleton className="mt-5 h-80 rounded-xl" />
    </div>
  );
}

/**
 * Carga de um pedaco da tela (painel, dialogo): linhas no lugar do conteudo.
 * Com uma linha de "Carregando…" o dialogo abria como uma tira e saltava para
 * o tamanho certo em seguida.
 */
export function PanelSkeleton({ rows = 5, className }: { rows?: number; className?: string }) {
  return (
    <div role="status" className={cn("space-y-2", className)}>
      <span className="sr-only">Carregando…</span>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-10 rounded-md" />
      ))}
    </div>
  );
}

export function KpiSkeleton({ cards = 4, className }: { cards?: number; className?: string }) {
  return (
    <div className={cn("kpi-grid", className)}>
      {Array.from({ length: cards }).map((_, i) => (
        <div key={i} className="kpi-card">
          <Skeleton className="my-0.5 h-3.5 w-20" />
          <Skeleton className="mt-1.5 h-6 w-28 max-w-full" />
        </div>
      ))}
    </div>
  );
}

export function ConfirmBar({
  open,
  title,
  onCancel,
  onConfirm,
  confirmLabel = "Confirmar",
  danger,
}: {
  open: boolean;
  title: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel?: string;
  danger?: boolean;
}) {
  /*
    Era um <div> portalizado na mao, sem role nem foco gerenciado: Escape
    nao fechava (todo OUTRO dialogo do app fecha), tab passava por tras
    pro conteudo da pagina, e leitor de tela nao anunciava nada abrindo --
    numa confirmacao de acao perigosa (pagar, cancelar, excluir), e
    justamente onde isso mais falta. AlertDialog do Radix (ja era
    dependencia instalada, sem uso nenhum) da foco preso, Escape e
    role="alertdialog" de graca, com o MESMO visual de antes.
  */
  return (
    <AlertDialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{title}</AlertDialogDescription>
        <div className="mt-6 flex justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button variant="outline">Cancelar</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button variant={danger ? "destructive" : "default"} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
