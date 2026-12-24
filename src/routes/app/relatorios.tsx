import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { FileSpreadsheet, Printer } from "lucide-react";
import { useMemo, useState } from "react";
import { BarList, TrendChart } from "@/components/charts";
import { DataTable, EmptyState, KpiCard, PageHeader, PageSkeleton, QueryError, Td, Th } from "@/components/shared";
import { DateRangeField, Toolbar } from "@/components/toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { useSelection } from "@/hooks/use-selection";
import { pageTitle } from "@/lib/constants";
import {
  formatBRL,
  formatDate,
  formatDateTime,
  formatDayMonth,
  formatPct,
  formatQty,
  formatWeekday,
} from "@/lib/format";
import { PERIOD_OPTIONS, resolvePeriod, type PeriodKey } from "@/lib/period";
import { listSellersFn } from "@/lib/server/party";
import { reportFn, type ColKind, type ReportPack } from "@/lib/server/reports";
import { getTenantFn } from "@/lib/server/session";
import { cn, num } from "@/lib/utils";

export const Route = createFileRoute("/app/relatorios")({
  head: () => ({ meta: [{ title: pageTitle("Relatórios") }] }),
  component: RelatoriosPage,
});

const GROUPS: { label: string; items: { id: string; label: string }[] }[] = [
  {
    label: "Comercial",
    items: [
      { id: "resumo", label: "Resumo executivo" },
      { id: "vendas", label: "Vendas" },
      { id: "vendedor", label: "Por vendedor" },
      { id: "produto", label: "Mix de produtos" },
      { id: "mais", label: "Mais vendidos" },
      { id: "menos", label: "Menos vendidos" },
      { id: "abc", label: "Curva ABC" },
      { id: "categoria", label: "Por categoria" },
      { id: "cliente", label: "Por cliente" },
      { id: "pagamento", label: "Pagamentos" },
    ],
  },
  {
    label: "Resultado",
    items: [
      { id: "lucro", label: "Lucro e margem" },
      { id: "dre", label: "DRE" },
      { id: "comissao", label: "Comissões" },
      { id: "retencoes", label: "Retenções" },
    ],
  },
  {
    label: "Estoque",
    items: [
      { id: "estoque", label: "Posição" },
      { id: "minimo", label: "Abaixo do mínimo" },
      { id: "giro", label: "Giro" },
    ],
  },
  {
    label: "Financeiro",
    items: [
      { id: "receber", label: "A receber" },
      { id: "pagar", label: "A pagar" },
      { id: "aging", label: "Aging" },
    ],
  },
  {
    label: "Caixa",
    items: [{ id: "quebra", label: "Quebra por operador" }],
  },
];

const ALL_TYPES = GROUPS.flatMap((g) => g.items);
/*
  Relatorios em que somar coluna por coluna daria numero errado.

  Em "quebra", o rodape somaria "Desvio/turno" (soma de medias) e "Maior
  falta" (soma de maximos) -- dois totais que nao querem dizer nada e que
  alguem acabaria usando, porque aparecem em negrito embaixo de uma coluna
  de dinheiro. Os totais que fazem sentido ja estao nos KPIs do topo.
  Em "aging", juntaria o que a loja tem a receber com o que tem a pagar.
*/
const NO_FOOTER = new Set(["dre", "giro", "quebra", "aging"]);
const SNAPSHOT = new Set(["estoque", "minimo", "aging"]);

/*
  Relatorios que NAO olham o vendedor.

  O seletor aparecia em todos, e nestes sete nao filtrava nada: dava pra
  escolher uma vendedora no Aging, ver os mesmos numeros e ainda ler
  "Vendedor X" no cabecalho impresso. Filtro que nao filtra e pior que
  filtro nenhum -- quem le o relatorio acredita nele.

  Estoque, giro e posicao de titulos sao saldos da loja, nao de quem
  vendeu; a quebra de caixa e do OPERADOR do caixa, que e outro papel e
  outra tabela.
*/
const NO_SELLER = new Set(["estoque", "minimo", "giro", "pagar", "receber", "aging", "quebra"]);

/** Titulo do grafico: diz O QUE as barras medem, em vez de "Visao grafica". */
const CHART_TITLE: Record<string, string> = {
  resumo: "Faturamento por dia",
  vendedor: "Faturamento por vendedor",
  produto: "Os 8 produtos de maior faturamento",
  mais: "Os 8 produtos de maior faturamento",
  menos: "Os 8 produtos de menor faturamento",
  abc: "Faturamento por classe",
  categoria: "Faturamento por categoria",
  cliente: "Os 8 clientes que mais compraram",
  lucro: "Lucro por dia",
  dre: "Da receita ao resultado",
  pagamento: "Valor por forma de pagamento",
  aging: "Saldo por faixa de vencimento",
  comissao: "Comissão por vendedor",
  retencoes: "Valor por encargo",
  quebra: "Desvio por operador",
};
/** Barras por grafico; o resto fica na tabela logo abaixo. */
const MAX_BARS = 10;

function formatCell(value: string | number, kind: ColKind): string {
  if (kind === "money") return formatBRL(value);
  if (kind === "qty") return formatQty(value);
  if (kind === "pct") return formatPct(value);
  if (kind === "date") {
    const s = String(value);
    return s.includes("T") ? formatDateTime(s) : formatDate(s);
  }
  return String(value);
}

function csvCell(value: string | number, kind: ColKind): string {
  if (kind === "money" || kind === "qty" || kind === "pct") {
    return String(num(value)).replace(".", ",");
  }
  let s = kind === "date" ? formatCell(value, kind) : String(value);
  /*
    Injecao de formula (CSV injection): "Descrição" de despesa/conta, nome
    de cliente/fornecedor etc. sao texto livre digitado por alguem. Um valor
    comecando com = + - @ vira formula ao abrir no Excel/LibreOffice --
    =HYPERLINK(...) pode vazar dado pra fora, sem precisar de nenhuma falha
    no sistema, so um campo de texto normal. Prefixo "'" neutraliza sem
    mudar o que a pessoa ve na celula.
  */
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  const escaped = s.replaceAll('"', '""');
  return escaped.includes(";") || escaped.includes("\n") ? `"${escaped}"` : escaped.replaceAll(";", ",");
}

function RelatoriosPage() {
  const storeId = useSelection((s) => s.storeId);
  const sellerId = useSelection((s) => s.sellerId);
  const setSellerId = useSelection((s) => s.setSellerId);
  const [type, setType] = useState("resumo");
  const [period, setPeriod] = useState<PeriodKey>("month");
  const [from, setFrom] = useState(() => resolvePeriod("month").from);
  const [to, setTo] = useState(() => resolvePeriod("month").to);

  const range = resolvePeriod(period, from, to);
  const current = ALL_TYPES.find((t) => t.id === type);
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  const sellers = useQuery({ queryKey: ["sellers"], queryFn: () => listSellersFn() });
  const report = useQuery({
    queryKey: ["report", type, range.from, range.to, storeId, sellerId],
    queryFn: () =>
      reportFn({
        data: {
          type,
          from: range.from,
          to: range.to,
          storeId: storeId ?? undefined,
          sellerId: sellerId ?? undefined,
        },
      }),
  });

  const csv = useMemo(() => {
    if (!report.data) return "";
    const kinds = report.data.kinds;
    const lines = [report.data.columns.join(";")];
    for (const row of report.data.rows) {
      lines.push(row.map((c, i) => csvCell(c, kinds[i] ?? "text")).join(";"));
    }
    return lines.join("\n");
  }, [report.data]);

  function pickPeriod(key: PeriodKey) {
    setPeriod(key);
    if (key !== "custom") {
      const r = resolvePeriod(key);
      setFrom(r.from);
      setTo(r.to);
    }
  }

  function exportCsv() {
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `relatorio-${type}-${range.from}-${range.to}.csv`;
    a.click();
  }

  const storeName =
    tenant.data?.stores.find((s) => s.id === storeId)?.name ??
    (storeId ? "Loja" : "Todas as lojas");
  const usaVendedor = !NO_SELLER.has(type);
  // A legenda vai pro cabecalho impresso: citar um vendedor num relatorio
  // que nao filtra por vendedor assinaria um recorte que nunca existiu.
  const sellerName = !usaVendedor
    ? null
    : ((sellers.data ?? []).find((s) => s.id === sellerId)?.name ??
      (sellerId ? "Vendedor" : "Todos os vendedores"));

  return (
    <div className="report-sheet">
      <div className="no-print">
        <PageHeader
          title="Relatórios"
          description="Escolha o relatório e o período; imprima ou exporte o que está na tela."
          actions={
            <>
              <Button variant="outline" onClick={() => window.print()}>
                <Printer />
                Imprimir / PDF
              </Button>
              <Button variant="outline" onClick={exportCsv} disabled={!report.data}>
                <FileSpreadsheet />
                Excel
              </Button>
            </>
          }
        />
      </div>

      <div className="report-layout">
        {/* Indice ao lado: os 21 botoes que ficavam em cima empurravam o
            relatorio inteiro para fora da primeira tela. */}
        <nav className="report-nav no-print" aria-label="Relatórios disponíveis">
          {GROUPS.map((g) => (
            <div key={g.label} role="group" aria-label={g.label} className="mb-2.5">
              <p className="mb-0.5 px-2.5 ed-label" aria-hidden>
                {g.label}
              </p>
              {g.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="report-item"
                  aria-current={type === item.id ? "true" : undefined}
                  onClick={() => setType(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="report-body">
          <Toolbar className="no-print">
            <Select
              className="report-pick w-auto min-w-48"
              aria-label="Relatório"
              value={type}
              onChange={(e) => setType(e.target.value)}
            >
              {GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
            {/* Posicao atual (estoque, aging): periodo que nao filtra nada nao
                aparece -- mesma regra do vendedor (NO_SELLER). */}
            {SNAPSHOT.has(type) ? (
              <p className="flex h-10 items-center text-sm text-muted-foreground">
                Posição de agora: não depende de período.
              </p>
            ) : (
              <>
                <Select
                  className="w-auto min-w-40"
                  aria-label="Período"
                  value={period}
                  onChange={(e) => pickPeriod(e.target.value as PeriodKey)}
                >
                  {PERIOD_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
                <DateRangeField
                  label="Intervalo do relatório"
                  clearable={false}
                  from={range.from}
                  to={range.to}
                  onFrom={(v) => {
                    setFrom(v);
                    setPeriod("custom");
                  }}
                  onTo={(v) => {
                    setTo(v);
                    setPeriod("custom");
                  }}
                />
              </>
            )}
            {usaVendedor ? (
              <Select
                aria-label="Vendedor"
                value={sellerId ?? ""}
                onChange={(e) => setSellerId(e.target.value ? Number(e.target.value) : null)}
                className="w-auto min-w-44"
              >
                <option value="">Todos os vendedores</option>
                {(sellers.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            ) : null}
          </Toolbar>

      <div className="mb-4 hidden print:block">
        <p className="text-xs tracking-wide text-muted-foreground uppercase">Gestão Comercial</p>
        <h1 className="font-display text-2xl font-medium">{report.data?.title ?? current?.label}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {tenant.data?.companyName} · {storeName}
          {sellerName ? ` · ${sellerName}` : ""}
          <br />
          {formatDate(range.from)} a {formatDate(range.to)}
        </p>
      </div>

      {report.isPending ? (
        <PageSkeleton cards={4} />
      ) : report.error ? (
        <QueryError error={report.error} fallback="Erro ao gerar o relatório." />
      ) : report.data ? (
        <ReportBody type={type} pack={report.data} />
      ) : null}
        </div>
      </div>
    </div>
  );
}

function ReportBody({ type, pack }: { type: string; pack: ReportPack }) {
  const { columns, rows, kinds, kpis, chart, title, totals } = pack;
  const showFooter = !NO_FOOTER.has(type) && rows.length > 1;

  return (
    <div>
      <h2 className="mb-3 ed-title print:hidden">{title}</h2>

      {kpis.length > 0 ? (
        <div className="kpi-grid">
          {kpis.map((k) => (
            <KpiCard key={k.label} label={k.label} value={k.value} hint={k.hint} />
          ))}
        </div>
      ) : null}

      {chart && (chart.kind === "pair" || chart.data.length > 0) ? (
        <Card className="mt-4 print:break-inside-avoid">
          <CardHeader>
            <CardTitle>{CHART_TITLE[type] ?? title}</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <ReportChartView chart={chart} />
          </CardContent>
        </Card>
      ) : null}

      <div className="mt-4">
        {rows.length === 0 ? (
          <EmptyState title="Sem dados no período" description="Ajuste o intervalo, a loja ou o vendedor." />
        ) : (
          <DataTable
            headers={
              <tr>
                {columns.map((c, i) => (
                  <Th
                    key={c}
                    className={
                      kinds[i] === "money" || kinds[i] === "qty" || kinds[i] === "pct"
                        ? "col-num"
                        : undefined
                    }
                  >
                    {c}
                  </Th>
                ))}
              </tr>
            }
          >
            {rows.map((row, i) => (
              <tr key={i} className="border-b border-border last:border-0">
                {row.map((cell, j) => {
                  const kind = kinds[j] ?? "text";
                  const numeric = kind === "money" || kind === "qty" || kind === "pct";
                  const negative = numeric && num(cell) < 0;
                  const klass = String(cell);
                  if (type === "abc" && j === 5) {
                    return (
                      <Td key={j}>
                        <Badge
                          variant={klass === "A" ? "success" : klass === "B" ? "warning" : "muted"}
                        >
                          Classe {klass}
                        </Badge>
                      </Td>
                    );
                  }
                  return (
                    <Td
                      key={j}
                      className={cn(
                        numeric && "text-right tabular",
                        negative && "text-destructive",
                        type === "dre" && i === rows.length - 1 && "font-medium",
                      )}
                    >
                      {formatCell(cell, kind)}
                    </Td>
                  );
                })}
              </tr>
            ))}
            {showFooter ? (
              <tr className="border-t border-border bg-muted/40 font-medium">
                {columns.map((_, j) => {
                  const kind = kinds[j] ?? "text";
                  if (j === 0) return <Td key={j}>Total</Td>;
                  if ((kind === "money" || kind === "qty") && totals[j] !== null) {
                    const s = totals[j] ?? rows.reduce((a, r) => a + num(r[j]), 0);
                    return (
                      <Td key={j} className="text-right tabular">
                        {formatCell(s, kind)}
                      </Td>
                    );
                  }
                  return <Td key={j} />;
                })}
              </tr>
            ) : null}
          </DataTable>
        )}
      </div>
    </div>
  );
}

function ReportChartView({ chart }: { chart: NonNullable<ReportPack["chart"]> }) {
  if (chart.kind === "pair") {
    const scale = Math.max(...chart.groups.flatMap((g) => g.data.map((d) => d.value)));
    return (
      <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
        {chart.groups.map((g) => (
          <div key={g.label}>
            <p className="mb-2.5 ed-label">{g.label}</p>
            <BarList data={g.data} scale={scale} />
          </div>
        ))}
      </div>
    );
  }
  if (chart.kind === "area") {
    return (
      <div className="h-56 print:h-auto">
        <TrendChart
          data={chart.data.map((d) => ({
            label: formatDayMonth(d.name),
            title: formatWeekday(d.name),
            value: d.value,
            note: d.note,
          }))}
        />
      </div>
    );
  }
  return (
    <>
      <BarList data={chart.data.slice(0, MAX_BARS)} />
      {chart.data.length > MAX_BARS ? (
        <p className="mt-3 text-xs text-muted-foreground">
          As {MAX_BARS} primeiras de {chart.data.length}; todas estão na tabela.
        </p>
      ) : null}
    </>
  );
}
