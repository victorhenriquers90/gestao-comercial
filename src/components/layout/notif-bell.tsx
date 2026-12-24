import { Link } from "@tanstack/react-router";
import {
  Bell,
  BellOff,
  CalendarClock,
  FileWarning,
  Kanban,
  Package,
  ShoppingBag,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { runAction } from "@/lib/run-action";
import { listNotificationsFn, markNotificationReadFn } from "@/lib/server/session";
import { cn } from "@/lib/utils";

type Tone = "danger" | "warning" | "neutral";

/**
 * Icone e peso de cada aviso. Perigo = dinheiro ja em risco (vencido, caixa que
 * nao bate, nota divergente); atencao = ainda da para agir a tempo. A chave e o
 * `id` dos avisos calculados em `listNotificationsFn`; os gravados caem no `kind`.
 */
const ESTILO: Record<string, { icon: LucideIcon; tone: Tone }> = {
  ap: { icon: Wallet, tone: "danger" },
  "cob-vencido": { icon: Wallet, tone: "danger" },
  "caixa-dif": { icon: Wallet, tone: "danger" },
  "fiscal-pend": { icon: FileWarning, tone: "danger" },
  "caixa-aberto": { icon: CalendarClock, tone: "warning" },
  "cob-hoje": { icon: CalendarClock, tone: "warning" },
  low: { icon: Package, tone: "warning" },
  crm: { icon: Kanban, tone: "neutral" },
  venda: { icon: ShoppingBag, tone: "neutral" },
};

const TONE_CLASS: Record<Tone, string> = {
  danger: "bg-destructive/12 text-destructive",
  warning: "bg-warning/14 text-warning",
  neutral: "bg-muted text-muted-foreground",
};

const ORDEM: Tone[] = ["danger", "warning", "neutral"];

const estilo = (n: { id: string; kind: string }) => ESTILO[n.id] ?? ESTILO[n.kind] ?? { icon: Bell, tone: "neutral" as const };

export function NotifBell() {
  const [open, setOpen] = useState(false);
  // O tipo vem da propria funcao de servidor: redeclarar a forma aqui foi o
  // que deixou `dismissible` de fora quando o servidor passou a mandar.
  const [items, setItems] = useState<Awaited<ReturnType<typeof listNotificationsFn>>>([]);

  function load() {
    listNotificationsFn()
      // O que ja custa dinheiro vem primeiro (a ordenacao e estavel).
      .then((r) => setItems([...r].sort((a, b) => ORDEM.indexOf(estilo(a).tone) - ORDEM.indexOf(estilo(b).tone))))
      .catch(() => setItems([]));
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, []);

  const critico = items.some((n) => estilo(n).tone === "danger");

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={items.length ? `Avisos: ${items.length}` : "Avisos: nenhum"}
          title="Avisos"
          className="relative"
        >
          <Bell className="size-4" />
          {items.length ? (
            <span
              className={cn(
                "absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full px-1 text-[0.6875rem] leading-none font-semibold ring-2 ring-card tabular",
                critico
                  ? "bg-destructive text-destructive-foreground"
                  : "bg-primary text-primary-foreground",
              )}
            >
              {items.length > 9 ? "9+" : items.length}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[min(23rem,calc(100vw-1.5rem))] rounded-xl p-0">
        <div className="flex h-11 items-center justify-between border-b border-border pr-2 pl-4">
          <p className="text-sm font-semibold">Avisos</p>
          {/*
            "Limpar" so aparece quando ha aviso DISPENSAVEL.

            Os derivados (estoque baixo, cobranca, tarefas) sao estado, nao
            evento: somem quando o problema acaba, e nao ha o que marcar
            como lido. Antes o botao aparecia sempre que houvesse qualquer
            item -- a pessoa clicava, nada mudava, e a conclusao razoavel
            era que o sistema estava quebrado.
          */}
          {items.some((n) => n.dismissible) ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                await runAction(() => markNotificationReadFn({ data: {} }), {
                  erro: "Não foi possível limpar as notificações.",
                });
                load();
              }}
            >
              Marcar como lidos
            </Button>
          ) : null}
        </div>
        {items.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-10 text-center">
            <BellOff className="size-5 text-muted-foreground" aria-hidden />
            <p className="mt-3 text-sm font-medium">Tudo em dia</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Contas, cobranças e estoque baixo aparecem aqui.
            </p>
          </div>
        ) : (
          <div className="max-h-[min(28rem,70dvh)] overflow-y-auto p-1">
            {items.map((n) => {
              const { icon: Icon, tone } = estilo(n);
              return (
                <DropdownMenuItem key={n.id} asChild>
                  <Link
                    to={n.href}
                    className="items-start gap-3 px-3 py-2.5"
                    onClick={() => {
                      const id = Number(n.id);
                      if (Number.isFinite(id) && id > 0) {
                        // `.then` sem `.catch` era rejeicao nao tratada no
                        // console; marcar como lida falhando nao deve atrapalhar
                        // a navegacao, entao aqui o erro so e engolido de
                        // proposito -- e o unico lugar em que isso e aceitavel.
                        void markNotificationReadFn({ data: { id } })
                          .then(load)
                          .catch(() => undefined);
                      }
                      setOpen(false);
                    }}
                  >
                    <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", TONE_CLASS[tone])}>
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{n.title}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{n.body}</span>
                    </span>
                  </Link>
                </DropdownMenuItem>
              );
            })}
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
