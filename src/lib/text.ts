/** Sem acento e em minúscula, para comparar o que a pessoa digita: "promocao" acha "Promoções". */
export function foldText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

/**
 * Onde `term` aparece em `text`, ignorando acento e caixa; `null` se não aparece.
 * Devolve índices do texto ORIGINAL, para destacar o trecho na tela.
 */
export function foldedMatch(text: string, term: string): [start: number, end: number] | null {
  const alvo = foldText(term.trim());
  if (!alvo) return null;
  // Um caractere por vez: a letra acentuada pode ter tamanho diferente depois
  // de normalizada, e o índice precisa ser o do texto original.
  let dobrado = "";
  const origem: number[] = [];
  Array.from(text).reduce((pos, ch) => {
    for (const c of foldText(ch)) {
      dobrado += c;
      origem.push(pos);
    }
    return pos + ch.length;
  }, 0);
  const i = dobrado.indexOf(alvo);
  if (i < 0) return null;
  const fim = i + alvo.length;
  return [origem[i]!, fim < origem.length ? origem[fim]! : text.length];
}
