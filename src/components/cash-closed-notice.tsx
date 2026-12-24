import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { useSelection } from "@/hooks/use-selection";
import { formatBRL } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Cancelamento ou devolucao que tira dinheiro da gaveta, com o caixa da loja
 * fechado. Entra no LUGAR do formulario: pedir o motivo pra recusar depois e
 * fazer a pessoa escrever a toa. Quem barra e o servidor (caixaDoEstorno).
 */
export function CashClosedNotice({
  acao,
  amount,
  storeId,
  storeName,
  className,
}: {
  /** Sujeito da frase: "Esta devolução", "Cancelar esta venda". */
  acao: string;
  amount: number;
  storeId: number;
  storeName: string;
  className?: string;
}) {
  const setStoreId = useSelection((s) => s.setStoreId);
  return (
    <Panel tone="warning" role="status" className={cn("no-print text-sm", className)}>
      <p className="font-medium">Caixa fechado · {storeName}</p>
      <p className="mt-1 text-muted-foreground">
        {acao} tira {formatBRL(amount)} da gaveta. Abra o caixa antes, para a saída entrar na
        conferência.
      </p>
      <Button asChild size="sm" variant="outline" className="mt-3">
        {/* A venda pode ser de outra loja que nao a escolhida no topo. */}
        <Link to="/app/caixa" onClick={() => setStoreId(storeId)}>
          Ir para o caixa
        </Link>
      </Button>
    </Panel>
  );
}
