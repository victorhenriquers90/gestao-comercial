import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { can } from "@/lib/permissions";
import { getTenantFn } from "@/lib/server/session";

/**
 * O menu esconde o PDV de quem nao tem `pdv.sell`, mas a rota abria por URL
 * (favorito, historico, PWA). O `/app` so renderiza as telas depois de
 * carregar o tenant, entao aqui o papel ja esta no cache -- o gate barra
 * antes de montar o PDV, sem disparar as consultas dele.
 */
export function PdvAccessGate({ children }: { children: ReactNode }) {
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  if (!tenant.data || can(tenant.data.role, "pdv.sell")) return children;

  return (
    <div className="grid min-h-[60dvh] place-items-center p-6 text-center">
      <div className="max-w-sm space-y-4">
        <ShieldAlert className="mx-auto size-8 text-warning" />
        <div className="space-y-1">
          <h1 className="text-lg font-semibold">Sem acesso ao PDV</h1>
          <p className="text-sm text-muted-foreground">
            Seu perfil não tem permissão para registrar vendas. Peça a um administrador, se precisar.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link to="/app">Voltar ao início</Link>
        </Button>
      </div>
    </div>
  );
}
