import assert from "node:assert/strict";
import { test } from "node:test";
import { ScanReader, scanListener, scannedProduct } from "./scanner.ts";

const EAN = "7891000000069";
const CAMPO = true;
const FORA = false;

/** Teclado de teste: digita no ritmo pedido e guarda o que o leitor reconheceu. */
function teclado() {
  const leitor = new ScanReader();
  let agora = 5000;
  const lidos: string[] = [];
  const tecla = (key: string, pausa: number, campo: boolean, extra: Partial<KeyboardEvent> = {}) => {
    agora += pausa;
    const codigo = leitor.read(
      { key, timeStamp: agora, repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra },
      campo,
    );
    if (codigo != null) lidos.push(codigo);
    return codigo;
  };
  const digita = (texto: string, ritmo: number, campo: boolean) => {
    for (const c of texto) tecla(c, ritmo, campo);
  };
  return { leitor, lidos, tecla, digita };
}

test("fora de campo: codigo seguido de Enter e do leitor, rapido ou lento", () => {
  for (const ritmo of [1, 16, 60, 250]) {
    const t = teclado();
    t.digita(EAN, ritmo, FORA);
    assert.equal(t.tecla("Enter", ritmo, FORA), EAN, `${ritmo} ms entre teclas`);
  }
});

test("fora de campo: quem usa o teclado continua apertando o botao com Enter", () => {
  const t = teclado();
  assert.equal(t.tecla("Enter", 1000, FORA), null);
  assert.equal(t.tecla("Enter", 90, FORA), null, "dois seguidos: soma dois");
  t.tecla("Tab", 200, FORA);
  assert.equal(t.tecla("Enter", 200, FORA), null);
  t.digita("  ", 200, FORA);
  assert.equal(t.tecla("Enter", 100, FORA), null, "Espaco aperta o botao, nao e codigo");
  t.tecla("5", 200, FORA);
  assert.equal(t.tecla("Enter", 100, FORA), null, "uma tecla solta nao e codigo");
  t.digita("78", 200, FORA);
  assert.equal(t.tecla("Enter", 400, FORA), null, "parou antes do Enter");
});

test("num campo: so o ritmo do leitor conta", () => {
  const leitor = teclado();
  leitor.digita(EAN, 60, CAMPO);
  assert.equal(leitor.tecla("Enter", 60, CAMPO), EAN);

  const pessoa = teclado();
  pessoa.digita("1234,56", 110, CAMPO);
  assert.equal(pessoa.tecla("Enter", 110, CAMPO), null, "valor digitado no pagamento");
  pessoa.digita("camiseta", 50, CAMPO);
  assert.equal(pessoa.tecla("Enter", 200, CAMPO), null, "Enter depois de olhar a tela");
  pessoa.digita("1500", 50, CAMPO);
  assert.equal(pessoa.tecla("Enter", 50, CAMPO), null, "curto demais para afirmar");
});

test("num campo: codigo curto, so no ritmo que mao nenhuma alcanca", () => {
  for (const ritmo of [1, 16, 32]) {
    const t = teclado();
    t.digita("1001", ritmo, CAMPO);
    assert.equal(t.tecla("Enter", ritmo, CAMPO), "1001", `${ritmo} ms entre teclas`);
  }
  const t = teclado();
  t.digita("12", 30, CAMPO);
  assert.equal(t.tecla("Enter", 30, CAMPO), null, "quantidade 12, numa batida so");
  t.digita("15", 20, CAMPO);
  t.digita("00", 60, CAMPO);
  assert.equal(t.tecla("Enter", 20, CAMPO), null, "uma pausa de gente ja decide");
  t.digita("1500", 60, CAMPO);
  t.tecla("Enter", 60, CAMPO);
  t.digita("1001", 5, CAMPO);
  assert.equal(t.tecla("Enter", 5, CAMPO), "1001", "a pausa de antes nao conta no codigo seguinte");
});

test("num campo: o que a pessoa escreveu antes nao entra no codigo", () => {
  const t = teclado();
  t.tecla("3", 900, CAMPO);
  t.tecla(EAN[0]!, 400, CAMPO);
  t.digita(EAN.slice(1), 10, CAMPO);
  assert.equal(t.tecla("Enter", 10, CAMPO), EAN);
});

test("cada leitura comeca do zero", () => {
  const t = teclado();
  t.digita("7891000000045", 8, CAMPO);
  t.tecla("Enter", 8, CAMPO);
  t.digita(EAN, 8, CAMPO);
  t.tecla("Enter", 8, CAMPO);
  assert.equal(t.tecla("Enter", 8, CAMPO), null, "Enter dobrado nao repete o codigo");
  assert.deepEqual(t.lidos, ["7891000000045", EAN]);
});

test("etiqueta com SKU: maiuscula vem com Shift", () => {
  const t = teclado();
  for (const c of "BOL-030") {
    if (/[A-Z]/.test(c)) t.tecla("Shift", 4, FORA);
    t.tecla(c, 4, FORA);
  }
  assert.equal(t.tecla("Enter", 4, FORA), "BOL-030");
});

test("tecla segurada, atalho e tecla de navegacao interrompem", () => {
  const segurada = teclado();
  for (let i = 0; i < 10; i++) segurada.tecla("7", 33, CAMPO, { repeat: i > 0 });
  assert.equal(segurada.tecla("Enter", 33, CAMPO), null);

  for (const extra of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    const atalho = teclado();
    atalho.digita("789100", 5, CAMPO);
    atalho.tecla("v", 5, CAMPO, extra);
    assert.equal(atalho.tecla("Enter", 5, CAMPO), null);
  }

  const seta = teclado();
  seta.digita("789100", 5, CAMPO);
  seta.tecla("ArrowDown", 5, CAMPO);
  assert.equal(seta.tecla("Enter", 5, CAMPO), null);
});

test("code: o que ja chegou, para saber onde o codigo comeca", () => {
  const t = teclado();
  t.tecla("7", 1000, CAMPO);
  assert.equal(t.leitor.code, "7");
  t.tecla("8", 5, CAMPO);
  assert.equal(t.leitor.code, "78");
  t.tecla("9", 500, CAMPO);
  assert.equal(t.leitor.code, "9", "depois da pausa, outro codigo");
  t.tecla("Tab", 5, CAMPO);
  assert.equal(t.leitor.code, "");
});

const produto = (id: number, barcode: string | null, sku: string | null) => ({ id, barcode, sku });

test("scannedProduct: codigo de barras ou SKU, exatos", () => {
  const bolsa = produto(1, "7891000000045", "BOL-030");
  const outra = produto(2, "7891000000052", "BOL-0301");
  assert.equal(scannedProduct([bolsa, outra], "7891000000045"), bolsa);
  assert.equal(scannedProduct([outra, bolsa], "BOL-030"), bolsa, "o SKU comeca igual ao de outra");
  assert.equal(scannedProduct([bolsa], "bol-030"), bolsa, "leitor com Caps Lock ligado");
});

test("scannedProduct: sem certeza, nao escolhe", () => {
  assert.equal(scannedProduct([], EAN), undefined);
  const p = produto(1, EAN, "CAM-P");
  const m = produto(2, EAN, "CAM-M");
  assert.equal(scannedProduct([p, m], EAN), undefined, "duas variantes com o mesmo codigo");
  assert.equal(scannedProduct([produto(3, null, "SAB-1")], "1000"), undefined, "casou com o nome: Sabão 1000 ml");
});

test("scannedProduct: codigo do produto, com a variante usando outro", () => {
  const unica = produto(1, "7891000000052", "CAN-U");
  assert.equal(scannedProduct([unica], EAN), unica);
  assert.equal(scannedProduct([unica, produto(2, null, "CAN-G")], EAN), undefined);
});

/*
  A pagina, no minimo que o ouvinte usa. O React poe um `value` proprio em cada
  campo, e trocar o valor por ali ele nao percebe: aqui isso e erro.
*/
class El {
  aceitaLeitor = false;
  closest() {
    return this.aceitaLeitor ? this : null;
  }
}
/** Como no navegador, <input> e <textarea> nao sao parentes, e cada um tem o seu `value`. */
const tipoDeCampo = () =>
  class extends El {
    valor: string;
    onInput: string[] = [];
    constructor(valor = "") {
      super();
      this.valor = valor;
      Object.defineProperty(this, "value", {
        get: () => this.valor,
        set: () => assert.fail("trocou o valor sem o React saber"),
      });
    }
    get value() {
      return this.valor;
    }
    set value(v: string) {
      this.valor = v;
    }
    dispatchEvent(e: Event) {
      this.onInput.push(`${e.type} ${this.valor}`);
      return true;
    }
  };
const Campo = tipoDeCampo();
const Texto = tipoDeCampo();
const Lista = tipoDeCampo();
const VENDEDORES = ["admin", "camila"];
Object.assign(globalThis, {
  HTMLElement: El,
  HTMLInputElement: Campo,
  HTMLTextAreaElement: Texto,
  HTMLSelectElement: Lista,
});

/** Digita na pagina: o campo com foco recebe a letra, a menos que o ouvinte a segure. */
function pagina() {
  const lidos: string[] = [];
  const ouvinte = scanListener((codigo) => lidos.push(codigo));
  let agora = 5000;
  let apertados = 0;
  const tecla = (alvo: El, key: string, pausa: number) => {
    agora += pausa;
    let seguiu = true;
    let subiu = true;
    ouvinte({
      target: alvo,
      key,
      timeStamp: agora,
      preventDefault: () => (seguiu = false),
      stopPropagation: () => (subiu = false),
    } as unknown as KeyboardEvent);
    if (key === "Enter") assert.equal(seguiu, subiu, "nem o navegador nem a tela ficam com ele");
    if (!seguiu) return;
    if (key === "Shift") return;
    const escreve = alvo instanceof Campo || alvo instanceof Texto;
    if (key === "Enter" || (key === " " && !escreve)) apertados++;
    else if (escreve) alvo.valor += key;
    else if (alvo instanceof Lista)
      alvo.valor = VENDEDORES.find((v) => v.startsWith(key.toLowerCase())) ?? alvo.valor;
  };
  return {
    lidos,
    apertados: () => apertados,
    digita: (alvo: El, texto: string, ritmo: number, antes = 1000) =>
      [...texto].forEach((c, i) => {
        const pausa = i ? ritmo : antes;
        if (/[A-Z]/.test(c)) tecla(alvo, "Shift", pausa);
        tecla(alvo, c === "\n" ? "Enter" : c, /[A-Z]/.test(c) ? 0 : pausa);
      }),
  };
}

test("scanListener: no botao, o codigo sai e o Enter nao o aperta", () => {
  const p = pagina();
  p.digita(new El(), `${EAN}\n`, 5);
  assert.deepEqual(p.lidos, [EAN]);
  assert.equal(p.apertados(), 0);
  p.digita(new El(), "\n", 0);
  assert.equal(p.apertados(), 1, "o Enter da pessoa continua apertando");
});

test("scanListener: leitor que manda Enter duas vezes nao confirma nada", () => {
  const p = pagina();
  const recebido = new Campo("219,00");
  p.digita(recebido, `${EAN}\n\n`, 5);
  assert.deepEqual(p.lidos, [EAN]);
  assert.equal(p.apertados(), 0);
  p.digita(recebido, "\n", 0, 200);
  assert.equal(p.apertados(), 1, "logo depois, o Enter da pessoa vale");
});

test("scanListener: codigo com espaco, que tambem aperta o botao", () => {
  const p = pagina();
  for (const alvo of [new El(), new Lista("admin")]) p.digita(alvo, "CHA 02\n", 5);
  assert.deepEqual(p.lidos, ["CHA 02", "CHA 02"]);
  assert.equal(p.apertados(), 0);
  p.digita(new El(), "  ", 200);
  assert.equal(p.apertados(), 2, "o Espaco da pessoa continua apertando");
  const notas = new Texto();
  p.digita(notas, "e para presente", 60);
  assert.equal(notas.value, "e para presente");
});

test("scanListener: o campo volta ao que tinha, e o React fica sabendo", () => {
  for (const codigo of [EAN, "CIN-031", "1001"]) {
    for (const campo of [new Campo("219,00"), new Texto("Presente")]) {
      const p = pagina();
      const antes = campo.value;
      p.digita(campo, `${codigo}\n`, 5);
      assert.deepEqual(p.lidos, [codigo]);
      assert.equal(p.apertados(), 0, "o Enter nao confirma o pagamento");
      assert.equal(campo.value, antes);
      assert.deepEqual(campo.onInput, [`input ${antes}`]);
    }
  }
});

test("scanListener: a letra da etiqueta nao troca o vendedor", () => {
  const p = pagina();
  const vendedor = new Lista("admin");
  p.digita(vendedor, "CIN-031\n", 5);
  assert.deepEqual(p.lidos, ["CIN-031"]);
  assert.equal(vendedor.valor, "admin");
  assert.deepEqual(vendedor.onInput, ["change admin"], "e o que o React escuta num <select>");
  p.digita(vendedor, `${EAN}\n`, 5);
  assert.equal(vendedor.onInput.length, 1, "nada mudou, nada a avisar");
});

test("scanListener: guarda o que a pessoa digitou logo antes do bipe", () => {
  const p = pagina();
  const quantidade = new Campo();
  p.digita(quantidade, "3", 0);
  p.digita(quantidade, `${EAN}\n`, 5, 400);
  assert.deepEqual(p.lidos, [EAN]);
  assert.equal(quantidade.value, "3");
});

test("scanListener: segundo bipe no mesmo campo nao ressuscita valor velho", () => {
  const p = pagina();
  const campo = new Campo("1");
  p.digita(campo, `${EAN}\n`, 5);
  campo.valor += "2";
  p.digita(campo, "7891000000045\n", 5);
  assert.equal(campo.value, "12");
  assert.deepEqual(p.lidos, [EAN, "7891000000045"]);
});

test("scanListener: a janela abriu no meio do codigo, os dois campos voltam", () => {
  const p = pagina();
  const busca = new Campo();
  const recebido = new Campo("219,00");
  p.digita(busca, EAN.slice(0, 6), 5);
  p.digita(recebido, `${EAN.slice(6)}\n`, 5, 5);
  assert.deepEqual(p.lidos, [EAN]);
  assert.equal(busca.value, "");
  assert.equal(recebido.value, "219,00");
});

test("scanListener: quem digita, digita", () => {
  const p = pagina();
  const recebido = new Campo();
  p.digita(recebido, "1234,56\n", 110);
  assert.equal(recebido.value, "1234,56");
  assert.equal(p.apertados(), 1, "Enter finaliza");
  const vendedor = new Lista("admin");
  p.digita(vendedor, "c\n", 150);
  assert.equal(vendedor.valor, "camila", "vendedor escolhido pela letra");
  assert.equal(p.apertados(), 2);
  assert.deepEqual(p.lidos, []);
});

test("scanListener: campo que aceita o leitor fica com o codigo", () => {
  const p = pagina();
  const cpf = new Campo();
  cpf.aceitaLeitor = true;
  p.digita(cpf, "52998224725\n", 5);
  assert.equal(cpf.value, "52998224725");
  assert.equal(p.apertados(), 1);
  assert.deepEqual(p.lidos, []);
});
