const brl = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

const qtyFmt = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 3,
});

const pctFmt = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

export function formatBRL(value: number | string | null | undefined): string {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return brl.format(Number.isFinite(n) ? n : 0);
}

export function formatQty(value: number | string | null | undefined): string {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return qtyFmt.format(Number.isFinite(n) ? n : 0);
}

export function formatPct(value: number | string | null | undefined): string {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return `${pctFmt.format(Number.isFinite(n) ? n : 0)}%`;
}

/** Taxa cadastrada: "5%", "2,5%". Resultado calculado usa `formatPct` ("6,7%"). */
export function formatRate(value: number | string | null | undefined): string {
  return `${formatQty(value)}%`;
}

export function formatDoc(value: string | null | undefined): string {
  if (!value) return "—";
  const d = value.replace(/\D/g, "");
  if (d.length === 11) {
    return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  }
  if (d.length === 14) {
    return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  }
  return value;
}

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value.length === 10 ? `${value}T12:00:00` : value) : value;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("pt-BR");
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function marginPct(price: number, cost: number): number {
  if (!price) return 0;
  return ((price - cost) / price) * 100;
}

/**
 * Telefone brasileiro legivel: (11) 98222-3344.
 *
 * A tela de cobranca mostra o numero pra alguem LIGAR ou mandar mensagem --
 * e ninguem le "11982223344" em voz alta sem se perder. Numero fora dos
 * formatos conhecidos volta como veio, sem inventar separador em cima de
 * algo que nao se entendeu.
 */
export function formatPhone(value: string | null | undefined): string {
  const d = String(value ?? "").replace(/\D/g, "");
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  if (d.length === 9) return `${d.slice(0, 5)}-${d.slice(5)}`;
  if (d.length === 8) return `${d.slice(0, 4)}-${d.slice(4)}`;
  return String(value ?? "");
}

/**
 * "Camiseta · Preta · P" em produto e variacao. Em cartao estreito o nome
 * inteiro era cortado no fim, justo onde esta a cor e o tamanho: seis linhas
 * iguais, sem dizer qual peca repor.
 */
export function splitItemName(full: string): { name: string; variant: string } {
  const i = full.indexOf(" · ");
  return i < 0 ? { name: full, variant: "" } : { name: full.slice(0, i), variant: full.slice(i + 3) };
}

/** "1 venda", "42 vendas": nada de "venda(s)" na tela. */
export function plural(n: number, um: string, muitos: string): string {
  return `${formatQty(n)} ${Math.abs(n) === 1 ? um : muitos}`;
}

/** "2026-12-14" vira "14/12", para eixo de grafico. O que nao for data volta igual. */
export function formatDayMonth(ymd: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? `${m[2]}/${m[1]}` : ymd;
}

const diaSemana = new Intl.DateTimeFormat("pt-BR", { weekday: "short", timeZone: "UTC" });

/** "2026-12-14" vira "seg., 14/12/2026": no varejo o dia da semana explica o pico. */
export function formatWeekday(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || Number.isNaN(d.getTime())) return ymd;
  return `${diaSemana.format(d)}, ${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;
}

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** "2026-12" vira "dez/26". */
export function formatMonth(ym: string): string {
  const nome = MESES[Number(ym.slice(5, 7)) - 1];
  return nome ? `${nome}/${ym.slice(2, 4)}` : ym;
}
