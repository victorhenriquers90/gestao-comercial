import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { beforeEach, describe, it } from "node:test";
import { focusOrigin, returnFocus } from "./return-focus.ts";

/** O minimo de um elemento que o modulo usa. `kind` faz as vezes dos seletores. */
class El {
  parentElement: El | null = null;
  children: El[] = [];
  disabled = false;
  name: string;
  kind: string;
  tabindex: number | null;
  constructor(name: string, kind = "", tabindex: number | null = null, children: El[] = []) {
    this.name = name;
    this.kind = kind;
    this.tabindex = tabindex;
    for (const c of children) this.add(c);
  }
  add(el: El) {
    el.parentElement = this;
    this.children.push(el);
  }
  /** Como no navegador: quem sai da tela com o foco dentro deixa o foco no body. */
  remove() {
    this.parentElement!.children = this.parentElement!.children.filter((c) => c !== this);
    this.parentElement = null;
    if (!page.activeElement.isConnected) page.activeElement = page.body;
  }
  get isConnected(): boolean {
    return this === page.body || (this.parentElement?.isConnected ?? false);
  }
  get tabIndex() {
    return this.tabindex ?? -1;
  }
  set tabIndex(v: number) {
    this.tabindex = v;
  }
  matches(selector: string): boolean {
    return this.kind !== "" && selector.includes(this.kind);
  }
  closest(selector: string): El | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  focus() {
    if (this.isConnected && !this.disabled && this.tabindex !== null) page.activeElement = this;
  }
}

const button = (name: string) => new El(name, "", 0);
const row = (n: number, ...actions: string[]) =>
  new El(`linha ${n}`, "tr", null, [new El("nome"), new El("acoes", "", null, actions.map((a) => button(`${a} ${n}`)))]);
const dialog = (name: string, ...children: El[]) => new El(name, '[role="dialog"]', -1, children);

let page: {
  body: El;
  activeElement: El;
  getElementById: () => El;
  addEventListener: EventTarget["addEventListener"];
};
let main: El, header: El, list: El;
let observers: Set<() => void>;
/** Quem usa o sistema: teclas e cliques. */
let user: EventTarget;

/** A lista atualizou: o navegador avisa depois da troca inteira. */
const updated = () => [...observers].forEach((run) => run());
const focused = () => page.activeElement.name;
/** Abre a partir de quem tem o foco; devolve o que a tela faz ao fechar. */
function open(win: El, previous?: ReturnType<typeof focusOrigin>) {
  const origin = focusOrigin(previous);
  page.body.add(win);
  win.focus();
  return { origin, close: () => (win.remove(), returnFocus(origin)) };
}
const find = (name: string, from = page.body): El =>
  from.children.map((c) => (c.name === name ? c : find(name, c))).find(Boolean) as El;

beforeEach(() => {
  list = new El("lista", "", null, [row(1, "Editar", "Pagar"), row(2, "Editar", "Pagar"), row(3, "Editar", "Pagar")]);
  main = new El("tela", "main", -1, [button("Novo"), new El("aba", "", 0, [list])]);
  header = new El("topo", "", null, [button("Menu"), button("Busca geral")]);
  const body = new El("body", "", null, [header, main]);
  observers = new Set();
  user = new EventTarget();
  page = {
    body,
    activeElement: body,
    getElementById: () => main,
    addEventListener: user.addEventListener.bind(user),
  };
  globalThis.document = page as never;
  globalThis.MutationObserver = class {
    run: () => void;
    constructor(run: () => void) {
      this.run = run;
    }
    observe() {
      observers.add(this.run);
    }
    disconnect() {
      observers.delete(this.run);
    }
  } as never;
});

describe("foco ao fechar uma janela", () => {
  it("volta para quem abriu", () => {
    find("Novo").focus();
    open(dialog("janela")).close();
    assert.equal(focused(), "Novo");
  });

  it("nao mexe quando a tela ja escolheu o destino (a busca do PDV)", () => {
    find("Novo").focus();
    const win = open(dialog("janela"));
    find("Editar 1").focus();
    win.close();
    assert.equal(focused(), "Editar 1");
  });

  it("aberta pela busca geral, sem ninguem com o foco: vai para a tela", () => {
    open(dialog("janela")).close();
    assert.equal(focused(), "tela");
  });

  it("botao do topo que sumiu nao cai no vizinho dele", () => {
    find("Menu").focus();
    const win = open(dialog("janela"));
    find("Menu").remove();
    win.close();
    assert.equal(focused(), "tela");
  });

  it("botao do topo que ficou desativado: vai para a tela", () => {
    find("Menu").focus();
    const win = open(dialog("janela"));
    find("Menu").disabled = true;
    win.close();
    assert.equal(focused(), "tela");
  });
});

describe("foco quando quem abriu saiu da lista", () => {
  it("vai para o mesmo botao da linha que ficou no lugar", () => {
    find("Pagar 2").focus();
    const win = open(dialog("janela"));
    find("linha 2").remove();
    win.close();
    assert.equal(focused(), "Pagar 3");
  });

  it("era a ultima linha: vai para a nova ultima", () => {
    find("Pagar 3").focus();
    const win = open(dialog("janela"));
    find("linha 3").remove();
    win.close();
    assert.equal(focused(), "Pagar 2");
  });

  it("so o botao sumiu: fica na mesma linha", () => {
    find("Pagar 2").focus();
    const win = open(dialog("janela"));
    find("Pagar 2").remove();
    win.close();
    assert.equal(focused(), "Editar 2");
  });

  it("a linha ficou sem botao nenhum: fica nela, e nao volta ao comeco da aba", () => {
    find("Pagar 2").focus();
    const win = open(dialog("janela"));
    find("Pagar 2").remove();
    find("Editar 2").remove();
    win.close();
    assert.equal(focused(), "linha 2");
  });

  it("botao desativado enquanto grava: fica na linha", () => {
    find("Pagar 2").focus();
    const win = open(dialog("janela"));
    find("Pagar 2").disabled = true;
    win.close();
    assert.equal(focused(), "linha 2");
  });

  it("linha que ja abria com Enter continua no caminho do Tab", () => {
    find("linha 2").tabindex = 0;
    find("Pagar 2").focus();
    const win = open(dialog("janela"));
    find("Pagar 2").disabled = true;
    win.close();
    assert.equal(focused(), "linha 2");
    assert.equal(find("linha 2").tabindex, 0);
  });

  it("a lista ficou vazia: vai para a aba em volta", () => {
    find("Pagar 2").focus();
    const win = open(dialog("janela"));
    list.remove();
    find("aba").add(new El("Nenhuma comissao"));
    win.close();
    assert.equal(focused(), "aba");
  });

  it("a lista atualiza depois de fechar: procura de novo, ate a pessoa mexer", () => {
    find("Pagar 1").focus();
    open(dialog("janela")).close();
    assert.equal(focused(), "Pagar 1");
    find("linha 1").remove();
    updated();
    assert.equal(focused(), "Pagar 2");

    user.dispatchEvent(new Event("pointerdown"));
    find("linha 2").remove();
    updated();
    assert.equal(focused(), "body");
    assert.equal(getEventListeners(user, "keydown").length, 0);
  });
});

describe("foco com mais de uma janela", () => {
  it("confirmacao sobre uma ficha: o botao sumiu, mas fica na ficha", () => {
    find("Novo").focus();
    const ficha = open(dialog("ficha", button("Cancelar venda")));
    find("Cancelar venda").focus();
    const confirma = open(dialog("confirma"), ficha.origin);
    find("Cancelar venda").remove();
    confirma.close();
    assert.equal(focused(), "ficha");
    ficha.close();
    assert.equal(focused(), "Novo");
  });

  it("uma janela que deu lugar a outra: volta a quem abriu a primeira", () => {
    find("Pagar 2").focus();
    const ficha = open(dialog("ficha", button("Editar pedido")));
    find("Editar pedido").focus();
    const edicao = open(dialog("edicao"), ficha.origin);
    ficha.close();
    assert.equal(focused(), "edicao");
    edicao.close();
    assert.equal(focused(), "Pagar 2");
  });

  it("a primeira ja tinha saido da tela quando a segunda abriu", () => {
    find("Pagar 2").focus();
    const pagamento = open(dialog("pagamento"));
    find("pagamento").remove();
    const recibo = open(dialog("recibo"), pagamento.origin);
    find("linha 2").remove();
    recibo.close();
    assert.equal(focused(), "Pagar 3");
  });
});
