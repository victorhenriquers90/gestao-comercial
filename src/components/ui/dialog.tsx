import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import * as React from "react";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

function Content(props: React.ComponentProps<typeof DialogPrimitive.Content>) {
  return <DialogPrimitive.Content onCloseAutoFocus={useReturnFocus()} {...props} />;
}

export function DialogContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      {/* Veu sempre escuro: `bg-foreground/40` virava um veu CLARO no tema
          escuro (foreground e claro la), lavando a tela inteira de cinza. */}
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/45 dark:bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
      <Content
        className={cn(
          // [container-type:inline-size]: sem isto, um `@container` sem
          // nome (ver styles.css, .field-grid-2/3) usado dentro de um
          // diálogo não encontra NENHUM ancestral com container query --
          // o Dialog é Portal do Radix pro document.body, fora de
          // `.content-pane` (que só cobre a página por trás dele).
          // Uma altura so para todos: a tela inteira menos 1rem de cada lado.
          // Cada tela decidia a sua (85/88/90vh), e num notebook de 768px
          // "Nova meta" rolava por 11px com espaco sobrando em volta.
          // scroll-pb: o campo focado pelo Tab nao para embaixo do rodape fixo.
          "fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-1.5rem)] scroll-pb-24 max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border bg-card p-6 shadow-pop outline-none [container-type:inline-size] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95",
          className,
        )}
        {...props}
      >
        {children}
        {/* rounded-full, nao rounded-md: todo OUTRO botao so-icone do app
            (button.tsx, variante "icon") e circular -- este X era o unico
            quadrado com canto arredondado, mesmo visual mas linguagem
            diferente. */}
        <DialogPrimitive.Close className="absolute top-3 right-3 flex size-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <X className="size-4" />
          <span className="sr-only">Fechar</span>
        </DialogPrimitive.Close>
      </Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("mb-5 grid gap-1 pr-10", className)} {...props} />;
}

export function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn("font-display text-xl font-semibold tracking-tight", className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn("text-sm leading-relaxed text-muted-foreground", className)}
      {...props}
    />
  );
}

/**
 * Rodape preso na borda de baixo do dialogo: em cadastro longo o "Salvar" so
 * aparecia depois de rolar tudo. O degrade acima dele cai no espaco vazio (e
 * nao se ve) quando o dialogo cabe inteiro; com conteudo por baixo, esmaece.
 * -bottom-6, e nao 0: `sticky` conta a partir do padding do dialogo.
 */
export function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "sticky -bottom-6 z-10 -mx-6 mt-6 -mb-6 flex flex-wrap justify-end gap-2 bg-card px-6 pt-1 pb-6",
        "before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-linear-to-t before:from-card before:to-transparent",
        className,
      )}
      {...props}
    />
  );
}
