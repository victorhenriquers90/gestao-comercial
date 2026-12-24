import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { BarList, ColumnChart, TrendChart } from "@/components/charts";
import { GatedLink } from "@/components/no-access";
import { KpiCard, PageHeader, PageSkeleton, QueryError } from "@/components/shared";
import { ShiftDashboard } from "@/components/shift-dashboard";
import { TargetMeter } from "@/components/target-meter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { useSelection } from "@/hooks/use-selection";
import {
  formatBRL,
  formatDate,
  formatDayMonth,
  formatMonth,
  formatPct,
  formatQty,
  formatWeekday,
  plural,
  splitItemName,
} from "@/lib/format";
import { pageTitle } from "@/lib/constants";
import { PERIOD_OPTIONS, periodPace, type PeriodKey } from "@/lib/period";
import { can } from "@/lib/permissions";
import { NAV_ITEMS } from "@/lib/nav";
import { dashboardFn, myShiftFn } from "@/lib/server/insight";
import { listSellersFn } from "@/lib/server/party";
import { getTenantFn } from "@/lib/server/session";

type DashboardTarget = Awaited<ReturnType<typeof dashboardFn>>["targets"][number];

export const Route = createFileRoute("/app/")({
  head: () => ({ meta: [{ title: pageTitle("Dashboard") }] }),
  component: DashboardPage,
});

/** Link discreto no canto do cartao, para a tela que tem o resto da lista. */
function CardLink({ to, search, children }: { to: string; search?: Record<string, string>; children: ReactNode }) {
  return (
    <Link to={to} search={(search ?? {}) as never} className="shrink-0 text-xs font-medium text-primary hover:underline">
      {children}
    </Link>
  );
}

/** Metas da loja e dos vendedores: o ritmo aparece uma vez so quando o periodo e o mesmo. */
function TargetList({ targets }: { targets: DashboardTarget[] }) {
  const [primeira] = targets;
  const ritmo =
    primeira && targets.every((t) => t.start === primeira.start && t.end === primeira.end)
      ? periodPace(primeira.start, primeira.end)
      : null;
  return (
    <>
      {ritmo ? (
        <p className="tabular text-xs text-muted-foreground">
          {ritmo.daysLeft === 0
            ? "Último dia do período."
            : `${plural(ritmo.daysLeft, "dia restante", "dias restantes")}. O risco marca o esperado até hoje: ${formatPct(ritmo.elapsedPct)}.`}
        </p>
      ) : null}
      {targets.map((t) => {
        const falta = `Faltam ${formatBRL(Math.max(0, t.amount - t.realized))}`;
        return (
          <div key={t.id}>
            {/* gap-3 junto com o truncate: sem folga, o nome cortado encosta no
                percentual, porque o truncate ocupa toda a largura livre. */}
            <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate font-medium" title={t.name}>
                {t.name}
              </span>
              <span className="tabular shrink-0 font-semibold whitespace-nowrap">{formatPct(t.progress)}</span>
            </div>
            <TargetMeter {...t} note={t.bonusHint || (ritmo && t.realized < t.amount ? falta : undefined)} />
          </div>
        );
      })}
    </>
  );
}

const HEADER = "flex-row items-baseline justify-between gap-3";
const VAZIO = "text-sm text-muted-foreground";

function DashboardPage() {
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
  const ve = (perm: Parameters<typeof can>[1]) => can(tenant.data.role, perm);
  const umDia = d.range.from === d.range.to;
  const intervalo = (de: string, ate: string) => (de === ate ? formatDate(de) : `${formatDate(de)} a ${formatDate(ate)}`);

  return (
    <div>
      <PageHeader
        title="Dashboard"
        description={`${intervalo(d.range.from, d.range.to)}, comparado com ${intervalo(d.range.prevFrom, d.range.prevTo)}`}
        actions={
          <>
            <Select
              className="w-auto min-w-40"
              aria-label="Período"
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
              aria-label="Vendedor"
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
          </>
        }
      />

      <div className="dash-stage">
        {/* Sempre 4 ou 8 numeros, sem repetir nenhum: com "Mes atual" (o
            padrao da tela) "Faturamento do mes" e "do periodo" eram o mesmo
            valor lado a lado. O lugar vago vira a quantidade de vendas. */}
        <div className="dash-kpis kpi-grid">
          <KpiCard
            label={
              period === "month" ? "Faturamento do mês" : period === "today" ? "Faturamento hoje" : "Faturamento do período"
            }
            value={formatBRL(d.revenue)}
            trend={{ value: d.trend.revenue, label: "vs anterior" }}
          />
          {period !== "today" ? (
            <KpiCard
              label="Faturamento hoje"
              value={formatBRL(d.todayRevenue)}
              hint={plural(d.todaySales, "venda", "vendas")}
            />
          ) : null}
          {period !== "month" ? <KpiCard label="Faturamento do mês" value={formatBRL(d.monthRevenue)} /> : null}
          {period === "today" || period === "month" ? (
            <KpiCard
              label="Vendas"
              value={formatQty(d.salesCount)}
              trend={{ value: d.trend.sales, label: "vs anterior" }}
            />
          ) : null}
          <KpiCard
            label="Ticket médio"
            value={formatBRL(d.ticket)}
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
                tone={d.profit < 0 ? "danger" : "default"}
                trend={{ value: d.trend.profit, label: "vs anterior" }}
              />
              <KpiCard
                label="Contas a receber"
                value={formatBRL(d.receivables)}
                to="/app/financeiro"
                search={{ tab: "receber" }}
              />
              {/* Ter conta a pagar nao e problema: so o saldo negativo avisa. */}
              <KpiCard label="Contas a pagar" value={formatBRL(d.payables)} to="/app/financeiro" />
              <KpiCard
                label="Saldo financeiro"
                value={formatBRL(d.balance)}
                hint="a receber menos a pagar"
                tone={d.balance < 0 ? "danger" : "default"}
              />
            </>
          ) : null}
        </div>

        <Card className="dash-chart dash-fill">
          <CardHeader>
            <CardTitle>{umDia ? "Vendas do dia" : "Vendas por dia"}</CardTitle>
          </CardHeader>
          <CardContent className="h-full min-h-0 pt-2">
            {/* `d.series` ja vem com zero em todo dia sem venda (insight.ts). */}
            <TrendChart
              data={d.series.map((s) => ({
                label: formatDayMonth(s.date),
                title: formatWeekday(s.date),
                value: s.total,
                note: plural(s.n, "venda", "vendas"),
              }))}
            />
          </CardContent>
        </Card>
        <Card className="dash-metas dash-fill">
          <CardHeader className={HEADER}>
            <CardTitle>Metas</CardTitle>
            {ve("targets.read") ? <CardLink to="/app/metas">Ver metas</CardLink> : null}
          </CardHeader>
          <CardContent className="scroll-hint space-y-4 overflow-y-auto pt-3">
            {d.targets.length === 0 ? (
              <p className={VAZIO}>Nenhuma meta no período.</p>
            ) : (
              <TargetList targets={d.targets} />
            )}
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
            <CardContent className="space-y-block pt-4 text-sm">
              {/* shrink-0 + nowrap em todo valor: sem isso o numero encolhe
                  junto com o rotulo e quebra no meio. Quem absorve a falta de
                  espaco e o texto, que corta com reticencias. */}
              {(
                [
                  ["Comissões a pagar", d.pendingCommissionNet],
                  ["Retido no mês", d.monthTaxWithheld],
                  ["Encargos (INSS/FGTS)", d.monthEmployerCharges],
                  ["Folha paga no mês", d.monthCommissionNet],
                ] as const
              ).map(([rotulo, valor]) => (
                <div key={rotulo} className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-muted-foreground" title={rotulo}>
                    {rotulo}
                  </span>
                  <span className="tabular shrink-0 font-medium whitespace-nowrap">{formatBRL(valor)}</span>
                </div>
              ))}
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <CardLink to="/app/vendedores">Guia de retenções</CardLink>
                <GatedLink
                  to="/app/configuracoes"
                  search={{ tab: "impostos" }}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Alíquota de ISS
                </GatedLink>
              </div>
            </CardContent>
          </Card>
        ) : null}
        <Card className="dash-products dash-list">
          <CardHeader>
            <CardTitle>Produtos mais vendidos</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            {d.topProducts.length === 0 ? (
              <p className={VAZIO}>Ainda não há vendas neste período.</p>
            ) : (
              <BarList
                compact
                data={d.topProducts.map((p) => {
                  const { name, variant } = splitItemName(p.name);
                  return { name, value: p.total, detail: [variant, `${formatQty(p.qty)} un.`].filter(Boolean).join(" · ") };
                })}
              />
            )}
          </CardContent>
        </Card>
        <Card className="dash-sellers dash-list">
          <CardHeader>
            <CardTitle>Vendedores</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            {d.topSellers.length === 0 ? (
              <p className={VAZIO}>Nenhuma venda por vendedor neste período.</p>
            ) : (
              <BarList compact data={d.topSellers.map((p) => ({ name: p.name, value: p.total }))} />
            )}
          </CardContent>
        </Card>
        <Card className="dash-stock dash-list">
          <CardHeader className={HEADER}>
            <CardTitle>Estoque baixo</CardTitle>
            {ve("stock.read") && d.lowStockCount > 0 ? (
              <CardLink to="/app/estoque" search={{ filtro: "baixo" }}>
                {d.lowStockCount > d.lowStock.length ? `Ver os ${formatQty(d.lowStockCount)}` : "Ver no estoque"}
              </CardLink>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-block pt-4">
            {d.lowStock.length === 0 ? (
              <p className={VAZIO}>Nenhum alerta no momento.</p>
            ) : (
              d.lowStock.map((p) => {
                const { name, variant } = splitItemName(p.name);
                // Com uma loja so (ou uma escolhida no topo) o nome dela se
                // repetia em todas as linhas.
                const loja = storeId == null && tenant.data.stores.length > 1 && p.store !== "—" ? p.store : "";
                return (
                  <div key={p.name + p.store} className="text-sm">
                    <p className="flex items-baseline justify-between gap-3">
                      <span className="truncate" title={p.name}>
                        {name}
                      </span>
                      <span className="tabular shrink-0 font-semibold text-warning">{formatQty(p.quantity)}</span>
                    </p>
                    <p className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                      <span className="truncate">{[variant, loja].filter(Boolean).join(" · ")}</span>
                      <span className="tabular shrink-0">mín. {formatQty(p.minStock)}</span>
                    </p>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card className="dash-monthly dash-fill">
          <CardHeader>
            <CardTitle>Evolução mensal</CardTitle>
          </CardHeader>
          <CardContent className="h-full min-h-0 pt-2">
            {d.monthly.length === 0 ? (
              <p className={VAZIO}>Ainda não há vendas nos últimos meses.</p>
            ) : (
              <ColumnChart data={d.monthly.map((m) => ({ label: formatMonth(m.month), value: m.total }))} />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
