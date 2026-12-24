import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { blockedNav } from "@/lib/nav";
import { can } from "@/lib/permissions";
import { getTenantFn } from "@/lib/server/session";

/** Tela que o papel nao abre, com saida. Antes a pessoa via a tela montada e um erro vermelho no meio. */
export function NoAccess({ title, description }: { title: string; description: string }) {
  return (
    <div className="grid min-h-[60dvh] place-items-center p-6 text-center">
      <div className="max-w-sm space-y-4">
        <ShieldAlert className="mx-auto size-8 text-warning" />
        <div className="space-y-1">
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        <Button asChild variant="outline">
          <Link to="/app">Voltar ao início</Link>
        </Button>
      </div>
    </div>
  );
}

/** Link para uma tela do menu; vira texto para quem nao pode abri-la. */
export function GatedLink({
  to,
  search,
  className,
  children,
}: {
  to: string;
  search?: Record<string, string>;
  className?: string;
  children: ReactNode;
}) {
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  const role = tenant.data?.role;
  if (!role || blockedNav(to, (perm) => can(role, perm))) return <span>{children}</span>;
  return (
    <Link to={to} search={(search ?? {}) as never} className={className}>
      {children}
    </Link>
  );
}
