/** Um elemento e a posicao dele entre os irmaos. */
type Step = { el: HTMLElement; index: number };

/** De onde uma janela foi aberta. */
export type FocusOrigin = {
  /** Do elemento que tinha o foco ate a tela, ou a janela, em que ele estava. */
  path: Step[];
  /** A janela que ja estava aberta: por baixo desta, ou fechando para dar lugar a ela. */
  previous?: FocusOrigin;
};

const REGION = 'main, [role="dialog"], [role="alertdialog"]';
const ITEM = 'tr, li, [data-slot="card"]';

/** Le o foco de agora. Precisa rodar antes de a janela nova puxar o foco para ela. */
export function focusOrigin(previous?: FocusOrigin): FocusOrigin {
  const focused = document.activeElement as HTMLElement | null;
  const path: Step[] = [];
  if (focused && focused !== document.body) {
    // Fora da tela (barra do topo, menu) so serve o proprio botao: o vizinho
    // dele e a busca geral, que abre a lista ao receber foco.
    const region = focused.closest<HTMLElement>(REGION) ?? focused;
    for (let el: HTMLElement | null = focused; el; el = el === region ? null : el.parentElement) {
      path.push({ el, index: el.parentElement ? [...el.parentElement.children].indexOf(el) : 0 });
    }
  }
  return { path, previous };
}

/**
 * Devolve o foco a quem abriu a janela que acabou de fechar.
 *
 * O Radix so faz isso com `DialogTrigger`, e aqui as janelas abrem por estado
 * (`<Dialog open={...}>`): o foco caia no <body>, e quem usa o teclado
 * recomecava do topo da pagina a cada janela fechada.
 */
export function returnFocus(origin: FocusOrigin): void {
  // Alguem ja escolheu outro lugar: a busca do PDV, a janela seguinte.
  if (document.activeElement !== document.body) return;
  focusBack(origin);
  // Quem grava e fecha ainda espera a lista atualizar, e ela pode tirar da tela
  // quem acabou de receber o foco. Vale ate a pessoa mexer em alguma coisa.
  const lost = new MutationObserver(() => {
    if (document.activeElement === document.body) focusBack(origin);
  });
  lost.observe(document.body, { childList: true, subtree: true });
  const moved = new AbortController();
  moved.signal.addEventListener("abort", () => lost.disconnect());
  for (const event of ["keydown", "pointerdown"]) {
    document.addEventListener(event, () => moved.abort(), { capture: true, signal: moved.signal });
  }
}

function focusBack(origin: FocusOrigin): void {
  for (let o: FocusOrigin | undefined = origin; o; o = o.previous) {
    if (focusPath(o.path)) return;
  }
  focus(document.getElementById("conteudo"));
}

function focusPath(path: Step[]): boolean {
  const alive = path.findIndex((s) => s.el.isConnected);
  if (alive < 0) return false;
  let target = path[alive]!.el;
  // Quem abriu sumiu (comissao paga sai da lista): desce pelas mesmas posicoes
  // ate o que ficou no lugar, o mesmo botao da linha seguinte.
  for (const { index } of path.slice(0, alive).reverse()) {
    const child = target.children[Math.min(index, target.children.length - 1)];
    if (!child) break;
    target = child as HTMLElement;
  }
  // Nao sobrou botao (conta cancelada), ou ele esta desativado enquanto grava:
  // sobe ate a linha ou o cartao, e o proximo Tab segue dali.
  const region = path.at(-1)!.el;
  for (let el: HTMLElement | null = target; el; el = el === region ? null : el.parentElement) {
    if (el.tabIndex < 0 && el.matches(ITEM)) el.tabIndex = -1;
    if (focus(el)) return true;
  }
  return false;
}

/** `false` quando o elemento nao aceita foco: escondido, desativado, ou so texto. */
function focus(el: HTMLElement | null): boolean {
  el?.focus({ preventScroll: true });
  return el != null && document.activeElement === el;
}
