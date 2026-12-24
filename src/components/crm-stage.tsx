import { CRM_STAGE_LABELS, isCrmStage, type CrmStage } from "@/lib/constants";
import { cn } from "@/lib/utils";

/**
 * Cor da etapa: progressao do funil, nao decoracao. Fria no inicio, esquenta
 * conforme avanca, verde quando fecha, vermelha quando perde.
 */
const CRM_STAGE_ACCENT: Record<CrmStage, string> = {
  novo: "var(--info)",
  interessado: "var(--color-chart-2)",
  orcamento: "var(--color-chart-3)",
  negociacao: "var(--warning)",
  venda: "var(--success)",
  perdido: "var(--destructive)",
};

/** Ponto + nome da etapa, igual no quadro do CRM e na lista de clientes. */
export function CrmStageLabel({ stage, className }: { stage: string; className?: string }) {
  const known = isCrmStage(stage);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2", className)}>
      <span
        className="size-2 shrink-0 rounded-full"
        style={{ background: known ? CRM_STAGE_ACCENT[stage] : "var(--muted-foreground)" }}
        aria-hidden
      />
      <span className="truncate">{known ? CRM_STAGE_LABELS[stage] : stage}</span>
    </span>
  );
}
