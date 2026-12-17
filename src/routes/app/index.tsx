import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { KpiCard, PageHeader, PageSkeleton, QueryError } from "@/components/shared";
import { ShiftDashboard } from "@/components/shift-dashboard";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { useSelection } from "@/hooks/use-selection";
import { chartTooltip } from "@/lib/chart";
import { formatBRL, formatPct, formatQty } from "@/lib/format";
import { pageTitle } from "@/lib/constants";
import { PERIOD_OPTIONS, type PeriodKey } from "@/lib/period";
import { can } from "@/lib/permissions";
import { NAV_ITEMS } from "@/lib/nav";
import { dashboardFn, myShiftFn } from "@/lib/server/insight";
import { listSellersFn } from "@/lib/server/party";
import { getTenantFn } from "@/lib/server/session";

export const Route = createFileRoute("/app/")({
  head: () => ({ meta: [{ title: pageTitle("Dashboard") }] }),
  component: DashboardPage,
});

function DashboardPage() {
  const chartGradientId = useId();
  const storeId = useSelection((s) => s.storeId);
  const sellerId = useSelection((s) => s.sellerId);
  const setSellerId = useSelection((s) => s.setSellerId);
  const [period, setPeriod] = useState<PeriodKey>("month");
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  const role = tenant.data?.role;
  const lojaInteira = !!role && can(role, "dashboard.store");
  const sellers = useQuery({
    queryKey: ["sellers"],
    queryFn: () => listSellersFn(),
    enabled: lojaInteira,
  });
  const soTurno = !!role && can(role, "dashboard.read") && !lojaInteira;
  const activeStore = storeId ?? tenant.data?.defaultStoreId ?? 0;
  const dash = useQuery({
    queryKey: ["dashboard", period, storeId, sellerId],
    queryFn: () =>
      dashboardFn({
        data: { period, storeId: storeId ?? undefined, sellerId: sellerId ?? undefined },
      }),
    enabled: lojaInteira,
  });
  const shift = useQuery({
    queryKey: ["my-shift", activeStore],
    queryFn: () => myShiftFn({ data: { storeId: activeStore } }),
    enabled: soTurno && activeStore > 0,
  });

  const chart = useMemo(
    () =>
      (dash.data?.series ?? []).map((s) => ({
        ...s,
        label: s.date.slice(8, 10) + "/" + s.date.slice(5, 7),
      })),
    [dash.data],
  );
  const monthly = useMemo(
    () =>
      (dash.data?.monthly ?? []).map((m) => ({
        ...m,
        label: m.month.slice(5),
      })),
    [dash.data],
  );

  if (tenant.data && !can(tenant.data.role, "dashboard.read")) {
    // Papel sem acesso ao painel (ex.: pdv) — manda pra primeira tela que
    // ele realmente pode ver, em vez de cair num erro de permissão no
    // primeiro login.
    const firstAllowed = NAV_ITEMS.find((i) => i.href !== "/app" && can(tenant.data!.role, i.perm));
    return <Navigate to={firstAllowed?.href ?? "/login"} />;
  }
  if (soTurno) {
    if (shift.error) return <QueryError error={shift.error} fallback="Erro ao carregar o seu turno." />;
    if (!shift.data) return <PageSkeleton cards={3} />;
    return (
      <ShiftDashboard shift={shift.data} companyName={tenant.data?.companyName ?? "Sua loja"} />
    );
  }
  if (tenant.error) return <QueryError error={tenant.error} fallback="Erro ao carregar o painel." />;
  if (!tenant.data || dash.isPending) return <PageSkeleton cards={8} />;
  if (dash.error) {
    return <QueryError error={dash.error} fallback="Erro ao carregar o painel." />;
  }
  const d = dash.data!;

  return (
    <div>
      <PageHeader
        title="Dashboard"
        description={`${tenant.data?.companyName ?? "Sua loja"}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Select
              className="w-auto min-w-40"
              value={period}
              onChange={(e) => setPeriod(e.target.value as PeriodKey)}
            >
              {PERIOD_OPTIONS.filter((o) => o.value !== "custom").map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
            <Select
              className="w-auto min-w-48"
              value={sellerId ?? ""}
              onChange={(e) => setSellerId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">Todos os vendedores</option>
              {(sellers.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
        }
      />

      <div className="dash-stage">
      <div className="dash-kpis kpi-grid">
        <KpiCard label="Faturamento hoje" value={formatBRL(d.todayRevenue)} hint={`${d.todaySales} venda(s)`} />
        <KpiCard label="Faturamento do mês" value={formatBRL(d.monthRevenue)} />
        <KpiCard
          label="Faturamento do período"
          value={formatBRL(d.revenue)}
          trend={{ value: d.trend.revenue, label: "vs período anterior" }}
        />
        <KpiCard
          label="Ticket médio"
          value={formatBRL(d.ticket)}
          hint={`${d.salesCount} vendas`}
          trend={{ value: d.trend.ticket, label: "vs anterior" }}
        />
        {/* Lucro/contas a pagar-receber/saldo sao dado de dono/gerente, nao
            de quem opera o balcao -- "vendedor" tem dashboard.store
            (faturamento/ranking do dia) mas nao finance.read. O servidor
            ja zera esses campos pra quem nao pode ver (insight.ts); aqui
            o card some de vez, em vez de mostrar "R$ 0,00" como se o lucro
            fosse zero de verdade. */}
        {d.canSeeFinance ? (
          <>
            <KpiCard
              label="Lucro estimado"
              value={formatBRL(d.profit)}
              tone={d.profit > 0 ? "success" : d.profit < 0 ? "danger" : "default"}
              trend={{ value: d.trend.profit, label: "vs anterior" }}
            />
            <KpiCard label="Contas a receber" value={formatBRL(d.receivables)} />
            <KpiCard
              label="Contas a pagar"
              value={formatBRL(d.payables)}
              tone={d.payables > 0 ? "warning" : "default"}
            />
            <KpiCard
              label="Saldo financeiro"
              value={formatBRL(d.balance)}
              tone={d.balance > 0 ? "success" : d.balance < 0 ? "danger" : "default"}
            />
          </>
        ) : null}
      </div>

      <Card className="dash-chart dash-fill">
          <CardHeader>
            <CardTitle>Vendas do período</CardTitle>
          </CardHeader>
          <CardContent className="h-full min-h-0">
            {/* `chart` vem de `d.series`, que o servidor agora preenche com
                zero em todo dia sem venda do período (insight.ts) -- sempre
                tem pelo menos 1 entrada, nunca mais fica vazio. */}
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart}>
                <defs>
                  <linearGradient id={chartGradientId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--color-chart-1)" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="var(--color-chart-1)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                <XAxis dataKey="label" tick={{ fontSize: 12 }} stroke="var(--color-muted-foreground)" />
                <YAxis
                  tick={{ fontSize: 12 }}
                  stroke="var(--color-muted-foreground)"
                  tickFormatter={(v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v))}
                />
                <Tooltip {...chartTooltip} formatter={(v: number) => formatBRL(v)} />
                <Area
                  type="monotone"
                  dataKey="total"
                  stroke="var(--color-chart-1)"
                  fill={`url(#${chartGradientId})`}
                  dot={{ r: 3, strokeWidth: 0, fill: "var(--color-chart-1)" }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card className="dash-metas dash-fill">
          <CardHeader>
            <CardTitle>Metas</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 overflow-y-auto">
            {d.targets.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma meta no período.</p>
            ) : (
              d.targets.map((t) => (
                <div key={t.id}>
                  {/* gap-3 junto com o truncate: sem folga, o nome cortado
                      encosta no percentual, porque o truncate faz o texto
                      ocupar toda a largura livre. */}
                  <div className="flex justify-between gap-3 text-sm">
                    <span className="truncate">{t.name}</span>
                    <span className="shrink-0 whitespace-nowrap tabular">{formatPct(t.progress)}</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${Math.min(100, t.progress)}%` }}
                    />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatBRL(t.realized)} de {formatBRL(t.amount)}
                    {t.bonusHint ? ` · ${t.bonusHint}` : ""}
                  </p>
                </div>
              ))
            )}
            {tenant.data && can(tenant.data.role, "targets.read") ? (
              <Link to="/app/metas" className="text-xs text-primary hover:underline">
                Gerenciar metas
              </Link>
            ) : null}
          </CardContent>
        </Card>

        {/* Folha inteira some pra quem nao tem finance.read -- comissao
            pendente da EQUIPE, retencao e encargos sao agregados da folha,
            nao o desempenho individual de quem ta vendo a tela. */}
        {d.canSeeFinance ? (
          <Card className="dash-folha dash-list">
            <CardHeader>
              <CardTitle>Folha e retenções</CardTitle>
            </CardHeader>
            <CardContent className="space-y-block text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Comissões a pagar</span>
                {/* shrink-0 + nowrap em todo valor destas listas: sem isso o
                    numero encolhe junto com o rotulo e quebra no meio ("4 /"
                    em cima do "8"). Quem deve absorver a falta de espaco e o
                    texto, que corta com reticencias; o valor precisa continuar
                    legivel de uma olhada. */}
                <span className="shrink-0 whitespace-nowrap tabular font-medium">
                  {formatBRL(d.pendingCommissionNet)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Retido no mês</span>
                <span className="shrink-0 whitespace-nowrap tabular">{formatBRL(d.monthTaxWithheld)}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Encargos (INSS/FGTS)</span>
                <span className="shrink-0 whitespace-nowrap tabular">{formatBRL(d.monthEmployerCharges)}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Folha paga no mês</span>
                <span className="shrink-0 whitespace-nowrap tabular">{formatBRL(d.monthCommissionNet)}</span>
              </div>
              <div className="flex flex-wrap gap-3">
                <Link to="/app/vendedores" className="text-xs text-primary hover:underline">
                  Guia de retenções
                </Link>
                <Link
                  to="/app/configuracoes"
                  search={{ tab: "impostos" } as never}
                  className="text-xs text-primary hover:underline"
                >
                  Alíquota de ISS
                </Link>
              </div>
            </CardContent>
          </Card>
        ) : null}
        <Card className="dash-products dash-list">
          <CardHeader>
            <CardTitle>Produtos mais vendidos</CardTitle>
          </CardHeader>
          <CardContent className="space-y-block">
            {d.topProducts.length === 0 ? (
              <p className="text-sm text-muted-foreground">Ainda não há vendas neste período.</p>
            ) : (
              d.topProducts.map((p) => (
                <div key={p.name} className="flex items-center justify-between gap-3 text-sm">
                  <span className="truncate">{p.name}</span>
                  <span className="shrink-0 whitespace-nowrap tabular text-muted-foreground">
                    {formatQty(p.qty)} · {formatBRL(p.total)}
                  </span>
                </div>
              ))
            )}
          </CardContent>
        </Card>
        <Card className="dash-sellers dash-list">
          <CardHeader>
            <CardTitle>Vendedores</CardTitle>
          </CardHeader>
          <CardContent className="space-y-block">
            {d.topSellers.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma venda por vendedor neste período.</p>
            ) : (
              d.topSellers.map((p) => (
                <div key={p.name} className="flex items-center justify-between gap-3 text-sm">
                  <span className="truncate">{p.name}</span>
                  <span className="shrink-0 whitespace-nowrap tabular">{formatBRL(p.total)}</span>
                </div>
              ))
            )}
          </CardContent>
        </Card>
        <Card className="dash-stock dash-list">
          <CardHeader>
            <CardTitle>Estoque baixo</CardTitle>
          </CardHeader>
          <CardContent className="space-y-block">
            {d.lowStock.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum alerta no momento.</p>
            ) : (
              d.lowStock.map((p) => (
                <div key={p.name + p.store} className="flex items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate">{p.name}</p>
                    <p className="text-xs text-muted-foreground">{p.store}</p>
                  </div>
                  <Badge variant="warning" className="shrink-0 whitespace-nowrap">
                    {formatQty(p.quantity)} / {formatQty(p.minStock)}
                  </Badge>
                </div>
              ))
            )}
          </CardContent>
        </Card>

      <Card className="dash-monthly dash-fill">
        <CardHeader>
          <CardTitle>Evolução mensal</CardTitle>
        </CardHeader>
        <CardContent className="min-h-0 h-full">
          {monthly.length === 0 ? (
            <div className="flex h-full items-center justify-center">
              <p className="text-sm text-muted-foreground">Ainda não há vendas nos últimos meses.</p>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthly}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                <XAxis dataKey="label" tick={{ fontSize: 12 }} stroke="var(--color-muted-foreground)" />
                <YAxis
                  tick={{ fontSize: 12 }}
                  stroke="var(--color-muted-foreground)"
                  tickFormatter={(v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v))}
                />
                <Tooltip {...chartTooltip} formatter={(v: number) => formatBRL(v)} />
                {/* maxBarSize: sem teto, 1 unico mes de historico (loja nova)
                    virava uma barra ocupando ~90% da largura do grafico. */}
                <Bar dataKey="total" fill="var(--color-chart-1)" radius={[6, 6, 0, 0]} maxBarSize={56} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>
      </div>
    </div>
  );
}
