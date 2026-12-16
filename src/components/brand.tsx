import { BRAND_NAME, BRAND_SEGMENT } from "@/lib/constants";
import { cn } from "@/lib/utils";

/**
 * Marca da Lavim Soft (a fita em "L"). E uma imagem com fundo transparente,
 * entao serve igual sobre a barra lateral escura, o painel do login e o
 * fundo claro do topbar -- nao ha variante clara/escura. O tamanho vem do
 * `className` (caixa quadrada, `size-*`); a imagem se ajusta dentro dela
 * mantendo a proporcao (a marca e ~1,2x mais larga que alta).
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <img
      src="/brand/lavim-mark.webp"
      alt=""
      width={336}
      height={276}
      decoding="async"
      draggable={false}
      aria-hidden
      className={cn("size-8 shrink-0 object-contain select-none", className)}
    />
  );
}

/**
 * Nome da marca em TEXTO (nao imagem): fica nitido em qualquer tela e acompanha
 * a cor do contexto (`text-*` no pai). Tipografia e a da prancha de identidade
 * (Inter, caixa-alta, peso forte). O tamanho vem de `text-*` no `className`; o
 * segmento ("Engenharia de Sistemas") se dimensiona em `em` a partir dele.
 */
export function BrandWordmark({
  className,
  segment = false,
}: {
  className?: string;
  segment?: boolean;
}) {
  return (
    <span className={cn("inline-flex flex-col font-brand leading-none", className)}>
      <span className="font-extrabold tracking-[-0.02em] uppercase">{BRAND_NAME}</span>
      {segment ? (
        <span className="mt-[0.36em] text-[0.41em] font-medium tracking-[0.045em] whitespace-nowrap uppercase opacity-90">
          {BRAND_SEGMENT}
        </span>
      ) : null}
    </span>
  );
}
