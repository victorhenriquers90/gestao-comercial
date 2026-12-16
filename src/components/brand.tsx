import { BRAND_NAME, BRAND_SEGMENT } from "@/lib/constants";
import { cn } from "@/lib/utils";

/**
 * Marca da Lavim Soft (a fita em "L"), recortada da logo oficial. E uma imagem
 * com fundo transparente, entao serve igual sobre a barra lateral escura, o
 * painel do login e o fundo claro do topbar -- nao ha variante clara/escura.
 * O tamanho vem do `className` (caixa quadrada, `size-*`); a imagem se ajusta
 * dentro dela mantendo a proporcao (a marca e ~1,25x mais larga que alta).
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <img
      src="/brand/lavim-mark.webp"
      alt=""
      width={240}
      height={194}
      decoding="async"
      draggable={false}
      aria-hidden
      className={cn("size-8 shrink-0 object-contain select-none", className)}
    />
  );
}

/**
 * Logo oficial completa (marca + "LAVIM SOFT" + "Engenharia de Sistemas"), com
 * o espacamento exato da identidade: o slogan fica colado ao nome. E imagem,
 * nao texto, justamente para nao reinventar essas proporcoes.
 *
 * `tone` e a cor do TEXTO, escolhida pelo fundo onde a logo vai:
 * - "light": texto branco, para fundo escuro (foto do login, barra escura);
 * - "dark": texto azul-marinho, para fundo claro (cartao do login no celular).
 * A altura vem do `className` (`h-*`); a largura acompanha (proporcao 4,34:1).
 */
export function BrandLockup({
  tone,
  className,
}: {
  tone: "light" | "dark";
  className?: string;
}) {
  return (
    <img
      src={`/brand/lavim-lockup-${tone}.webp`}
      alt={`${BRAND_NAME} — ${BRAND_SEGMENT}`}
      width={790}
      height={182}
      decoding="async"
      draggable={false}
      // `self-start`: em uma coluna flex (o painel do login) o navegador estica
      // imagem de largura `auto` na largura toda e distorce a logo.
      className={cn("h-14 w-auto max-w-full self-start select-none", className)}
    />
  );
}

/**
 * Nome da marca em TEXTO (nao imagem), para espacos pequenos como a barra
 * lateral: fica nitido em qualquer tela e acompanha a cor do contexto
 * (`text-*` no pai). Tipografia da identidade (Inter, caixa-alta, peso forte).
 * Onde cabe o slogan, use `BrandLockup`.
 */
export function BrandWordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex flex-col font-brand leading-none", className)}>
      <span className="font-extrabold tracking-[-0.02em] uppercase">{BRAND_NAME}</span>
    </span>
  );
}
