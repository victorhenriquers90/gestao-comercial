import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CrmStageLabel } from "@/components/crm-stage";
import { CustomerPanel } from "@/components/customer-panel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NativeCheckbox, Select } from "@/components/ui/select";
import { clickableRow, EmptyState, KpiCard, PageHeader, PageSkeleton, QueryError } from "@/components/shared";
import { CRM_STAGE_LABELS, CRM_STAGES, pageTitle } from "@/lib/constants";
import { mensagemDeErro, runAction } from "@/lib/run-action";
import { formatBRL, formatDate, formatPhone, plural } from "@/lib/format";
import { crmBoardFn, listCrmTasksFn, moveCrmFn, toggleCrmTaskFn } from "@/lib/server/party";

const FUNNEL_STAGES = CRM_STAGES.filter((s) => s !== "venda" && s !== "perdido");

export const Route = createFileRoute("/app/crm")({
  head: () => ({ meta: [{ title: pageTitle("CRM") }] }),
  component: CrmPage,
});

function CrmPage() {
  const qc = useQueryClient();
  const [detailId, setDetailId] = useState<number | null>(null);
  // Contagens e valores vem do servidor sobre TODOS os clientes; so os cartoes
  // de cada coluna sao limitados (CRM_BOARD_CARDS).
  const list = useQuery({
    queryKey: ["customers", "board"],
    queryFn: () => crmBoardFn(),
  });
  const tasks = useQuery({
    queryKey: ["crm-tasks"],
    queryFn: () => listCrmTasksFn({ data: { openOnly: true } }),
  });

  if (list.isPending) return <PageSkeleton />;
  if (list.error) return <QueryError error={list.error} fallback="Erro ao carregar o CRM." />;

  const { stages, openTasks, overdueTasks } = list.data;
  const pipelineCount = FUNNEL_STAGES.reduce((a, s) => a + stages[s].count, 0);
  const pipelineValue = FUNNEL_STAGES.reduce((a, s) => a + stages[s].totalBought, 0);
  // Soma TODAS as colunas (inclusive venda/perdido), nao so o funil: o
  // quadro so faz sentido ter zero cartoes se a empresa nao tem cliente
  // NENHUM ainda -- com 1 cliente so em "venda", o funil fica 0 mas o CRM
  // nao esta vazio de verdade.
  const totalCustomers = CRM_STAGES.reduce((a, s) => a + stages[s].count, 0);

  return (
    <div>
      <PageHeader
        title="CRM comercial"
        description="Funil, follow-ups e ficha completa do cliente."
      />
      <div className="mb-5 kpi-grid">
        <KpiCard label="No funil" value={String(pipelineCount)} />
        <KpiCard label="Valor no funil" value={formatBRL(pipelineValue)} />
        <KpiCard label="Tarefas abertas" value={String(openTasks)} />
        <KpiCard
          label="Atrasadas"
          value={String(overdueTasks)}
          tone={overdueTasks ? "warning" : "default"}
        />
      </div>

      {(tasks.data ?? []).length ? (
        <Card className="enter-fade mb-5 p-5">
          <p className="mb-3 ed-title">Agenda de follow-ups</p>
          <ul className="space-y-2">
            {(tasks.data ?? []).slice(0, 8).map((t) => {
              const late = Boolean(t.dueAt && new Date(t.dueAt).getTime() < Date.now());
              return (
                <li key={t.id} className="flex items-center gap-2 text-sm">
                  <NativeCheckbox
                    checked={false}
                    onChange={async () => {
                      // toggleCrmTaskFn passou a exigir crm.write: sem o
                      // runAction, quem nao tem a permissao clicava e nao
                      // acontecia NADA -- nem a marcacao, nem uma mensagem.
                      const ok = await runAction(
                        () => toggleCrmTaskFn({ data: { id: t.id, done: true } }),
                        { erro: "Não foi possível concluir a tarefa." },
                      );
                      if (!ok) return;
                      void qc.invalidateQueries({ queryKey: ["crm-tasks"] });
                      void qc.invalidateQueries({ queryKey: ["customers"] });
                    }}
                  />
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left hover:underline"
                    onClick={() => setDetailId(t.customerId)}
                  >
                    <span className={late ? "text-destructive" : ""}>{t.title}</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      {t.customerName}
                      {t.dueAt ? ` · ${formatDate(t.dueAt)}` : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {openTasks > 8 ? (
            <p className="mt-3 text-xs text-muted-foreground">
              Mostrando as 8 mais próximas de {openTasks} tarefas abertas.
            </p>
          ) : null}
        </Card>
      ) : null}

      {totalCustomers === 0 ? (
        <EmptyState
          icon={Users}
          title="Nenhum cliente no funil"
          description="Cadastre o primeiro cliente para começar a organizar o funil de vendas, follow-ups e tarefas."
          action={
            <Button asChild>
              <Link to="/app/clientes">Cadastrar primeiro cliente</Link>
            </Button>
          }
        />
      ) : (
      <div className="board-grid">
        {CRM_STAGES.map((stage) => {
          const col = stages[stage];
          return (
            <div
              key={stage}
              className="board-col rounded-xl bg-foreground/5 p-1.5"
            >
              <p className="flex items-center gap-2 px-2 pt-1.5 text-sm font-semibold">
                <CrmStageLabel stage={stage} />
                <span className="tabular ml-auto font-medium text-muted-foreground">{col.count}</span>
              </p>
              <p className="tabular px-2 pb-2 text-xs text-muted-foreground">{formatBRL(col.totalBought)}</p>
              <div className="board-cards">
                {col.cards.map((c) => (
                  <Card
                    key={c.id}
                    className="cursor-pointer rounded-lg p-3 hover:border-foreground/25"
                    {...clickableRow<HTMLDivElement>(() => setDetailId(c.id))}
                  >
                    <p className="text-sm font-medium">{c.name}</p>
                    <p className="text-xs text-muted-foreground">{c.phone ? formatPhone(c.phone) : (c.city ?? "Sem telefone")}</p>
                    <p className="mt-1 text-xs tabular">{formatBRL(c.total_bought)}</p>
                    {c.open_balance > 0 ? (
                      <p className="text-xs text-warning">Em aberto {formatBRL(c.open_balance)}</p>
                    ) : null}
                    {c.open_tasks > 0 ? (
                      <p className="text-xs text-primary">
                        {plural(c.open_tasks, "tarefa", "tarefas")}
                        {c.next_due ? ` · ${formatDate(c.next_due)}` : ""}
                      </p>
                    ) : null}
                    <Select
                      className="mt-2.5 h-8 border-border px-2.5 text-xs"
                      aria-label={`Etapa de ${c.name}`}
                      value={c.crm_stage}
                      onClick={(e) => e.stopPropagation()}
                      onChange={async (e) => {
                        try {
                          await moveCrmFn({ data: { customerId: c.id, stage: e.target.value } });
                          void qc.invalidateQueries({ queryKey: ["customers"] });
                        } catch (err) {
                          toast.error(mensagemDeErro(err));
                        }
                      }}
                    >
                      {CRM_STAGES.map((s) => (
                        <option key={s} value={s}>
                          {CRM_STAGE_LABELS[s]}
                        </option>
                      ))}
                    </Select>
                  </Card>
                ))}
                {col.count > col.cards.length ? (
                  <p className="px-2 pb-1 text-xs text-muted-foreground">
                    Mostrando {col.cards.length} de {col.count}.{" "}
                    <Link to="/app/clientes" search={{ etapa: stage }} className="text-primary underline">
                      Ver todos em Clientes
                    </Link>
                  </p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      )}

      <CustomerPanel
        customerId={detailId}
        open={detailId != null}
        onOpenChange={(o) => {
          if (!o) setDetailId(null);
        }}
      />
    </div>
  );
}
