import * as React from "react";
import { cn } from "@/lib/utils";

// aria-invalid:, nao uma prop custom "invalid": quem chama ja passa
// aria-invalid={bool} pelo valor semantico certo (leitor de tela anuncia
// campo invalido) -- a variante do Tailwind v4 le esse MESMO atributo pra
// estilizar, entao a borda vermelha nunca descasa do que o leitor de tela
// diz.
export function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      className={cn(
        "flex h-10 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground transition-colors placeholder:text-muted-foreground hover:border-foreground/45 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60 aria-invalid:border-destructive aria-invalid:focus-visible:border-destructive aria-invalid:focus-visible:ring-destructive/40",
        className,
      )}
      {...props}
    />
  );
}

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(
        "flex min-h-24 w-full rounded-md border border-input bg-card px-3 py-2 text-sm text-foreground transition-colors placeholder:text-muted-foreground hover:border-foreground/45 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60 aria-invalid:border-destructive aria-invalid:focus-visible:border-destructive aria-invalid:focus-visible:ring-destructive/40",
        className,
      )}
      {...props}
    />
  );
}

export function Label({ className, ...props }: React.ComponentProps<"label">) {
  return (
    <label
      className={cn("text-sm font-medium text-foreground", className)}
      {...props}
    />
  );
}

/**
 * O elemento raiz e um <label> de proposito: antes era uma <div> com um
 * <Label> solto dentro, sem `htmlFor` e sem envolver o campo -- ou seja, o
 * rotulo aparecia na tela mas nao estava associado a nada. Leitor de tela
 * anunciava o campo sem nome, e clicar no texto do rotulo nao focava o
 * campo (num balcao com touch, isso e area de toque desperdicada).
 * Envolver da a associacao implicita, sem precisar gerar id.
 */
export function Field({
  label,
  children,
  className,
  error,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
  /** Mensagem de erro inline, embaixo do campo -- o campo em si deve
   * levar `aria-invalid` junto (ver Input/Textarea acima) pra borda e
   * leitor de tela concordarem com o que aparece aqui. */
  error?: string;
}) {
  return (
    // content-start: ao lado de um campo com texto de apoio, a linha da grade
    // fica mais alta e a sobra ia para o rotulo, empurrando o campo 23px.
    <label className={cn("grid content-start gap-1.5", className)}>
      <span className="text-xs font-medium text-foreground">{label}</span>
      {children}
      {error ? <span className="text-xs text-destructive">{error}</span> : null}
    </label>
  );
}
