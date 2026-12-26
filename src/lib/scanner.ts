/**
 * Leitor de codigo de barras. Para o navegador ele e um teclado: digita o
 * codigo em quem estiver com o foco e aperta Enter. No PDV isso apertava o "+"
 * do item anterior, virava quantidade e confirmava pagamento.
 *
 * Fora de campo nao ha o que digitar: texto seguido de Enter so pode ser codigo.
 * Num campo a pessoa tambem escreve, e o que separa os dois e o ritmo: o leitor
 * manda uma tecla a cada 5 a 60 ms. Ninguem digita seis seguidas assim; codigo
 * mais curto (SKU "1001") so conta num ritmo que mao nenhuma alcanca.
 */
const OUTSIDE = [{ gap: 300, length: 2 }];
const IN_FIELD = [
  { gap: 80, length: 6 },
  { gap: 35, length: 3 },
];

type Key = Pick<KeyboardEvent, "key" | "timeStamp" | "repeat" | "ctrlKey" | "altKey" | "metaKey">;

export class ScanReader {
  /** O que ja chegou do codigo em curso. */
  code = "";
  private last = 0;
  /** A maior pausa entre duas teclas do codigo em curso. */
  private slowest = 0;

  /** Recebe cada tecla; devolve o codigo quando ela e o Enter que o termina. */
  read(e: Key, inField: boolean): string | null {
    // Letra maiuscula chega como Shift + letra.
    if (e.key === "Shift") return null;
    const rules = inField ? IN_FIELD : OUTSIDE;
    const gap = e.timeStamp - this.last;
    const code = gap <= rules[0]!.gap ? this.code : "";
    this.slowest = code ? Math.max(this.slowest, gap) : 0;
    this.last = e.timeStamp;
    this.code = "";
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return null;
    if (e.key !== "Enter") {
      if (e.key.length === 1) this.code = code + e.key;
      return null;
    }
    // Sem contar espaco: ele e o Enter sao os dois jeitos de apertar um botao.
    const read = code.trim();
    return rules.some((r) => read.length >= r.length && this.slowest <= r.gap) ? read : null;
  }
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const isText = (el: Element) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
// Letra tambem escreve num <select>: escolhe a opcao que comeca com ela.
const isField = (el: Element): el is Field => isText(el) || el instanceof HTMLSelectElement;

/** Pelo setter do navegador, e com o evento: e assim que o React percebe a troca. */
function setValue(field: Field, value: string) {
  if (field.value === value) return;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  const type = field instanceof HTMLSelectElement ? "change" : "input";
  field.dispatchEvent(new Event(type, { bubbles: true }));
}

/**
 * Ouvinte de `keydown` que chama `onScan` a cada codigo lido, esteja o foco onde
 * estiver, e desfaz o que o leitor fez no caminho: o campo volta ao que tinha
 * antes, e o Enter nao aperta botao nem confirma janela.
 *
 * Campo que tambem recebe o leitor leva `data-accepts-scan` e fica de fora.
 */
export function scanListener(onScan: (code: string) => void): (e: KeyboardEvent) => void {
  const reader = new ScanReader();
  /** O que cada campo tinha antes do codigo em curso. */
  const before = new Map<Field, string>();
  /** Quando chegou o Enter do ultimo codigo. */
  let ended = -Infinity;
  return (e) => {
    const el = e.target;
    if (!(el instanceof HTMLElement) || el.closest("[data-accepts-scan]")) return;
    const code = reader.read(e, isField(el));
    if (reader.code === e.key) before.clear();
    if (reader.code && isField(el) && !before.has(el)) before.set(el, el.value);
    // Codigo com espaco no meio ("CAM 01"): ele tambem aperta o botao com foco.
    if (e.key === " " && reader.code.trim() && !isText(el)) e.preventDefault();
    // Ha leitor que manda Enter duas vezes: o segundo tambem e dele.
    const again = e.key === "Enter" && e.timeStamp - ended <= IN_FIELD[0]!.gap;
    if (code == null && !again) return;
    e.preventDefault();
    e.stopPropagation();
    if (code == null) return;
    ended = e.timeStamp;
    before.forEach((value, field) => setValue(field, value));
    onScan(code);
  };
}

/**
 * O produto do codigo lido. `undefined` quando nenhum serve, ou mais de um: quem
 * escolhe e a pessoa, na lista da busca.
 */
export function scannedProduct<T extends { barcode: string | null; sku: string | null }>(
  rows: T[],
  code: string,
): T | undefined {
  const same = (v: string | null) => v?.toLowerCase() === code.toLowerCase();
  const exact = rows.filter((r) => same(r.barcode) || same(r.sku));
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  // Codigo do produto, quando a variante tem outro: a linha nao repete o que foi
  // lido. So com codigo de barras: um curto pode casar com pedaco de um nome.
  return rows.length === 1 && /^\d{8,}$/.test(code) ? rows[0] : undefined;
}
