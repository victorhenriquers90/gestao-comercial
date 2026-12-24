import { Search, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Linha acima de uma lista: busca e recortes a esquerda, acao a direita. */
export function Toolbar({
  children,
  actions,
  className,
}: {
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mb-4 flex flex-wrap items-center gap-2 max-sm:[&>select]:min-w-0 max-sm:[&>select]:flex-1 max-sm:[&>select]:basis-36",
        className,
      )}
    >
      {children}
      {actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Campo de busca de lista: lupa para ser achado de relance e um X que limpa. */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Nome completo para leitor de tela ("Buscar cliente por nome..."). */
  label: string;
  placeholder: string;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className={cn("relative w-full min-w-0 sm:w-80", className)}>
      <Search
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        ref={ref}
        type="search"
        className="pr-9 pl-9 [&::-webkit-search-cancel-button]:hidden"
        placeholder={placeholder}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value ? (
        <button
          type="button"
          aria-label="Limpar busca"
          onClick={() => {
            onChange("");
            ref.current?.focus();
          }}
          className="absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Periodo "de / ate" num campo so. Eram dois campos de data identicos, lado a
 * lado, sem nada dizendo qual era o comeco e qual era o fim.
 */
export function DateRangeField({
  from,
  to,
  onFrom,
  onTo,
  label,
  clearable = true,
}: {
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  label: string;
  clearable?: boolean;
}) {
  const campo = "h-full min-w-0 bg-transparent tabular outline-none";
  return (
    <div
      role="group"
      aria-label={label}
      className="flex h-10 max-w-full items-center gap-2 rounded-md border border-input bg-card pr-2 pl-3 text-sm transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30 hover:border-foreground/45"
    >
      <label className="flex h-full min-w-0 items-center gap-2">
        <span className="text-muted-foreground">De</span>
        <input type="date" className={campo} value={from} max={to || undefined} onChange={(e) => onFrom(e.target.value)} />
      </label>
      <label className="flex h-full min-w-0 items-center gap-2">
        <span className="text-muted-foreground">até</span>
        <input type="date" className={campo} value={to} min={from || undefined} onChange={(e) => onTo(e.target.value)} />
      </label>
      {clearable && (from || to) ? (
        <button
          type="button"
          aria-label="Limpar período"
          onClick={() => {
            onFrom("");
            onTo("");
          }}
          className="grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
