import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBRL } from "@/lib/format";

type Props = {
  open: boolean;
  lines: number;
  total: number;
  /** Guardando, ou finalizando a venda com a pergunta na tela. */
  busy: boolean;
  onStay: () => void;
  onDiscard: () => void;
  onHold: () => void;
};

/**
 * Saida do PDV com itens no cupom. Continuar vem primeiro porque recebe o foco:
 * o Enter que o leitor de codigo manda nao pode guardar nem descartar a venda.
 */
export function LeaveSaleDialog(p: Props) {
  return (
    <Dialog
      open={p.open}
      onOpenChange={(v) => {
        if (!v && !p.busy) p.onStay();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sair com a venda em andamento?</DialogTitle>
          <DialogDescription>
            O cupom tem {p.lines} {p.lines === 1 ? "item" : "itens"}, {formatBRL(p.total)}. Se
            guardar, você retoma a venda depois em Recuperar.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-col-reverse sm:flex-row">
          <Button variant="outline" onClick={p.onStay} disabled={p.busy}>
            Continuar a venda
          </Button>
          <Button
            variant="ghost"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={p.onDiscard}
            disabled={p.busy}
          >
            Descartar e sair
          </Button>
          <Button onClick={p.onHold} disabled={p.busy}>
            {p.busy ? "Aguarde…" : "Guardar e sair"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
