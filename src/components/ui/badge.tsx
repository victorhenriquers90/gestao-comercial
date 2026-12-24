import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/*
  `success` e o estado normal ("Finalizada", "Ativo", "Pago") e se repete em
  quase toda linha: ponto verde + texto comum, sem pilula. Pilula colorida fica
  para o que foge do normal, que assim salta aos olhos na coluna.
*/
const badgeVariants = cva(
  "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
  {
    variants: {
      variant: {
        default: "bg-primary/10 text-primary",
        muted: "bg-muted text-muted-foreground",
        success:
          "px-0 py-0 text-foreground before:mr-1.5 before:size-2 before:shrink-0 before:rounded-full before:bg-success before:content-['']",
        warning: "bg-warning/12 text-warning",
        danger: "bg-destructive/12 text-destructive",
        info: "bg-info/12 text-info",
        outline: "border border-border text-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function Badge({
  className,
  variant,
  ...props
}: ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export function statusBadgeVariant(status: string): VariantProps<typeof badgeVariants>["variant"] {
  const s = status.toLowerCase();
  if (["pago", "recebido", "finalizada", "ativa", "open", "venda", "autorizado"].includes(s)) return "success";
  if (["pendente", "parcial", "orcamento", "pedido", "enviado", "processando_autorizacao"].includes(s)) return "warning";
  if (["cancelado", "cancelada", "vencido", "perdido", "erro", "erro_autorizacao"].includes(s)) return "danger";
  return "muted";
}
