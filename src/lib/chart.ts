import type { CSSProperties } from "react";

/**
 * Paleta de categoria (nome livre vira cor). A ORDEM faz parte da validacao
 * para daltonismo: nao trocar uma cor sozinha. Grafico de uma serie usa so a
 * primeira (components/charts.tsx).
 */
const CHART_PALETTE = [
  "var(--color-chart-1)",
  "var(--color-chart-2)",
  "var(--color-chart-3)",
  "var(--color-chart-4)",
  "var(--color-chart-5)",
] as const;

/**
 * Cor de um rotulo livre (nome de categoria, por ex.): hash simples do texto escolhe sempre a MESMA cor
 * pro mesmo nome, sem precisar de uma tabela nome->cor mantida a mao (a
 * lista de categorias e criada pelo proprio usuario, cresce sem aviso).
 */
export function labelColor(label: string): string {
  let hash = 0;
  for (let i = 0; i < label.length; i++) {
    hash = (hash << 5) - hash + label.charCodeAt(i);
    hash |= 0;
  }
  return CHART_PALETTE[Math.abs(hash) % CHART_PALETTE.length]!;
}

/**
 * Estilo do "retrato" sem foto (inicial do nome): fundo e um tingimento leve
 * da cor do rotulo, pra produto sem foto nao ficar todo cinza igual na
 * lista/busca do PDV. A letra leva 60% da cor sobre a cor de texto: na cor
 * cheia o contraste ficava entre 2,5 e 4,8; assim passa de 5 nas dez
 * combinacoes de cor e tema.
 */
export function labelTileStyle(label: string): CSSProperties {
  const color = labelColor(label);
  return {
    background: `color-mix(in oklab, ${color} 16%, var(--muted))`,
    color: `color-mix(in oklab, ${color} 60%, var(--foreground))`,
  };
}
