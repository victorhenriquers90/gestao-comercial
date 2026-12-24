import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatBRL } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Graficos do sistema (Dashboard e Relatorios), todos com as mesmas regras:
 * uma serie = uma cor; grade em fio solido e so na horizontal; o valor que
 * importa escrito no proprio grafico, para nao depender do mouse; texto sempre
 * na cor de texto, nunca na cor da serie.
 */
export type ChartPoint = {
  /** Rotulo curto do eixo. */
  label: string;
  value: number;
  /** Nome completo na dica ("seg., 14/12/2026"). */
  title?: string;
  /** Segunda linha da dica ("3 vendas"). */
  note?: string;
};

const SERIE = "var(--color-chart-1)";
const compacto = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const tick = { fontSize: 12, fill: "var(--color-muted-foreground)" };
const rotulo = { fontSize: 12, fontWeight: 600, fill: "var(--color-foreground)" };

/** Eixos sao funcao, nao componente: o Recharts so reconhece os filhos diretos. */
function eixos() {
  return [
    <CartesianGrid key="grade" vertical={false} stroke="var(--color-border)" />,
    <XAxis
      key="x"
      dataKey="label"
      tick={tick}
      tickLine={false}
      tickMargin={8}
      axisLine={{ stroke: "var(--color-border)" }}
      interval="preserveStartEnd"
      minTickGap={24}
    />,
    <YAxis
      key="y"
      tick={tick}
      tickLine={false}
      axisLine={false}
      width={52}
      tickFormatter={(v: number) => compacto.format(v)}
    />,
  ];
}

function Dica({ active, payload }: { active?: boolean; payload?: { payload: ChartPoint }[] }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-popover-foreground shadow-pop">
      <p className="tabular text-sm font-semibold">{formatBRL(p.value)}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {p.title ?? p.label}
        {p.note ? ` · ${p.note}` : ""}
      </p>
    </div>
  );
}

const MARGEM = { top: 24, right: 12, bottom: 0, left: 0 };

/** Evolucao no tempo, com o pico marcado e escrito. */
export function TrendChart({ data }: { data: ChartPoint[] }) {
  const pico = data.reduce((m, p, i) => (p.value > data[m]!.value ? i : m), 0);
  const topo = data[pico];
  // O texto do pico encosta na borda quando ele cai no comeco ou no fim.
  const posicao = data.length < 2 ? 0.5 : pico / (data.length - 1);
  const ancora = posicao < 0.1 ? "start" : posicao > 0.9 ? "end" : "middle";
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={MARGEM}>
        {eixos()}
        <Tooltip content={<Dica />} cursor={{ stroke: "var(--color-muted-foreground)" }} />
        <Area
          type="monotone"
          dataKey="value"
          stroke={SERIE}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill={SERIE}
          fillOpacity={0.1}
          dot={false}
          activeDot={{ r: 5, stroke: "var(--color-card)", strokeWidth: 2 }}
          isAnimationActive={false}
        />
        {topo && topo.value > 0 ? (
          <ReferenceDot
            x={topo.label}
            y={topo.value}
            r={4}
            fill={SERIE}
            stroke="var(--color-card)"
            strokeWidth={2}
            label={({ viewBox }: { viewBox: { x: number; y: number; width: number } }) => (
              <text x={viewBox.x + viewBox.width / 2} y={viewBox.y - 7} textAnchor={ancora} {...rotulo}>
                {formatBRL(topo.value)}
              </text>
            )}
          />
        ) : null}
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Uma coluna por mes; escreve o maior e o mes atual. */
export function ColumnChart({ data }: { data: ChartPoint[] }) {
  const maior = data.reduce((m, p, i) => (p.value > data[m]!.value ? i : m), 0);
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={MARGEM}>
        {eixos()}
        <Tooltip content={<Dica />} cursor={{ fill: "var(--color-foreground)", fillOpacity: 0.05 }} />
        <Bar dataKey="value" fill={SERIE} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false}>
          <LabelList
            dataKey="value"
            content={({ x, y, width, value, index }) =>
              (index === maior || index === data.length - 1) && Number(value) > 0 ? (
                <text x={Number(x) + Number(width) / 2} y={Number(y) - 7} textAnchor="middle" {...rotulo}>
                  {formatBRL(Number(value))}
                </text>
              ) : null
            }
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export type BarItem = {
  name: string;
  value: number;
  /** Complemento ao lado do valor ("12 un."). */
  note?: string;
  /** Segunda linha, so no modo compacto ("Preta · P · 12 un."). */
  detail?: string;
};

/**
 * Barras deitadas com nome e valor escritos: comparar categorias sem eixo, sem
 * legenda e sem passar o mouse. Uma cor so -- a cor ja mudou a cada barra, e
 * sugeria uma diferenca que nao existia. Valor negativo sai para o outro lado
 * do zero.
 *
 * `compact` empilha a barra embaixo do nome, para os cartoes do Dashboard.
 */
export function BarList({
  data,
  format = formatBRL,
  compact = false,
  scale = 0,
}: {
  data: BarItem[];
  format?: (value: number) => string;
  compact?: boolean;
  /** Maior valor da escala, quando duas listas lado a lado precisam se comparar. */
  scale?: number;
}) {
  const min = Math.min(0, ...data.map((d) => d.value));
  const max = Math.max(0, scale, ...data.map((d) => d.value));
  const total = max - min || 1;
  return (
    <ul
      className={
        compact
          ? "grid grid-cols-[minmax(0,1fr)] gap-3.5"
          : "grid grid-cols-[minmax(0,auto)_minmax(3rem,1fr)_auto] gap-x-4 gap-y-2.5"
      }
    >
      {data.map((d, i) => {
        const barra = (
          <span className={cn("relative block", compact ? "mt-1.5 h-1.5" : "h-3.5")} aria-hidden>
            {min < 0 ? (
              <span className="absolute -inset-y-1 w-px bg-border" style={{ left: `${(-min / total) * 100}%` }} />
            ) : null}
            <span
              className={cn(
                "absolute inset-y-0 [print-color-adjust:exact]",
                d.value < 0 ? "rounded-l-[4px] bg-destructive" : "rounded-r-[4px] bg-chart-1",
              )}
              style={{
                left: `${((Math.min(d.value, 0) - min) / total) * 100}%`,
                width: `${(Math.abs(d.value) / total) * 100}%`,
              }}
            />
          </span>
        );
        const valor = (
          <span className="tabular text-right whitespace-nowrap">
            {d.note ? <span className="mr-2 text-xs text-muted-foreground">{d.note}</span> : null}
            <span className={cn("font-medium", d.value < 0 && "text-destructive")}>{format(d.value)}</span>
          </span>
        );
        return compact ? (
          <li key={`${i}-${d.name}`} className="text-sm">
            <span className="flex items-baseline justify-between gap-3">
              <span className="truncate" title={d.name}>
                {d.name}
              </span>
              {valor}
            </span>
            {d.detail ? (
              <span className="tabular block truncate text-xs text-muted-foreground" title={d.detail}>
                {d.detail}
              </span>
            ) : null}
            {barra}
          </li>
        ) : (
          <li key={`${i}-${d.name}`} className="col-span-3 grid grid-cols-subgrid items-center text-sm">
            <span className="max-w-64 truncate" title={d.name}>
              {d.name}
            </span>
            {barra}
            {valor}
          </li>
        );
      })}
    </ul>
  );
}
