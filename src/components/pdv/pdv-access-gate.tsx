import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { NoAccess } from "@/components/no-access";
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
    <NoAccess
      title="Sem acesso ao PDV"
      description="Seu perfil não tem permissão para registrar vendas. Peça a um administrador, se precisar."
    />
  );
}
