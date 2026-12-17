import { Link } from "@tanstack/react-router";
import { Wallet } from "lucide-react";
import { EmptyState, KpiCard, PageHeader } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatBRL, formatQty, formatTime } from "@/lib/format";
import type { myShiftFn } from "@/lib/server/insight";

type Shift = Awaited<ReturnType<typeof myShiftFn>>;

/** Painel de quem so le o proprio turno (caixa): nada da loja inteira aqui. */
export function ShiftDashboard({ shift, companyName }: { shift: Shift; companyName: string }) {
  return (
    <div>
      <PageHeader
        title="Dashboard"
        description={companyName}
        subtitle={
          shift.open
            ? `Seu turno, aberto desde as ${formatTime(shift.openedAt)}.`
            : "Seu turno aparece aqui quando o caixa estiver aberto."
        }
      />

      {shift.open ? (
        <>
          <div className="kpi-grid">
            <KpiCard
              label="Faturamento do turno"
              value={formatBRL(shift.revenue)}
              hint={`Aberto desde ${formatTime(shift.openedAt)}`}
            />
            <KpiCard label="Vendas" value={String(shift.salesCount)} hint="registradas por você" />
            <KpiCard label="Ticket médio" value={formatBRL(shift.ticket)} />
          </div>

          <Card className="mt-6">
            <CardHeader>
              <CardTitle>Produtos mais vendidos no turno</CardTitle>
            </CardHeader>
            <CardContent className="space-y-block">
              {shift.topProducts.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Você ainda não registrou vendas neste turno.
                </p>
              ) : (
                shift.topProducts.map((p) => (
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
        </>
      ) : (
        <EmptyState
          icon={Wallet}
          title="Nenhum turno aberto"
          description="Abra o caixa da loja para começar a vender. O painel passa a mostrar só as vendas que você registrar no turno."
          action={
            <Button asChild>
              <Link to="/app/caixa">Ir para o caixa</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}
