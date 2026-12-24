import {
  differenceInCalendarDays,
  endOfDay,
  endOfMonth,
  format,
  startOfDay,
  startOfMonth,
  subDays,
  subMonths,
} from "date-fns";

export type PeriodKey =
  | "today"
  | "yesterday"
  | "7d"
  | "30d"
  | "month"
  | "last_month"
  | "custom";

export const PERIOD_OPTIONS: { value: PeriodKey; label: string }[] = [
  { value: "today", label: "Hoje" },
  { value: "yesterday", label: "Ontem" },
  { value: "7d", label: "Últimos 7 dias" },
  { value: "30d", label: "Últimos 30 dias" },
  { value: "month", label: "Mês atual" },
  { value: "last_month", label: "Mês anterior" },
  { value: "custom", label: "Período personalizado" },
];

export type DateRange = {
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
};

function ymd(d: Date): string {
  return format(d, "yyyy-MM-dd");
}

export function resolvePeriod(
  key: PeriodKey,
  customFrom?: string | null,
  customTo?: string | null,
): DateRange {
  const now = new Date();
  let start: Date;
  let end: Date;
  if (key === "today") {
    start = startOfDay(now);
    end = endOfDay(now);
  } else if (key === "yesterday") {
    start = startOfDay(subDays(now, 1));
    end = endOfDay(subDays(now, 1));
  } else if (key === "7d") {
    start = startOfDay(subDays(now, 6));
    end = endOfDay(now);
  } else if (key === "30d") {
    start = startOfDay(subDays(now, 29));
    end = endOfDay(now);
  } else if (key === "last_month") {
    const prev = subMonths(now, 1);
    start = startOfMonth(prev);
    end = endOfMonth(prev);
  } else if (key === "custom" && customFrom && customTo) {
    start = startOfDay(new Date(`${customFrom}T00:00:00`));
    end = endOfDay(new Date(`${customTo}T00:00:00`));
  } else {
    start = startOfMonth(now);
    end = endOfDay(now);
  }
  // `end` é fim de dia (23:59:59.999), não meia-noite -- dividir a diferença
  // por 86400000 e arredondar já dava a contagem certa de dias, e o "+1"
  // pensado pra fronteiras meia-noite-a-meia-noite somava um dia a mais.
  // "Ontem" (1 dia de verdade) calculava 2, e o período anterior usado no
  // "vs período anterior" do Dashboard saía sempre um dia mais largo do que
  // devia -- inflando o comparativo e mostrando um crescimento menor (ou
  // queda maior) do que o real. `differenceInCalendarDays` compara datas de
  // calendário, não timestamps exatos, então não sofre desse desalinhamento.
  const days = Math.max(1, differenceInCalendarDays(end, start) + 1);
  const prevEnd = endOfDay(subDays(start, 1));
  const prevStart = startOfDay(subDays(start, days));
  return {
    from: ymd(start),
    to: ymd(end),
    prevFrom: ymd(prevStart),
    prevTo: ymd(prevEnd),
  };
}

/** Todo dia de `from` a `to` ("yyyy-MM-dd"), as duas pontas incluidas. */
export function eachYmd(from: string, to: string): string[] {
  const out: string[] = [];
  // UTC de proposito: "yyyy-MM-dd" e lido como meia-noite UTC, e formatar de
  // volta com metodo local, em fuso negativo, devolveria o dia anterior.
  const fim = Date.parse(to);
  for (let t = Date.parse(from); t <= fim; t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Todo mes de `from` a `to` ("yyyy-MM"), as duas pontas incluidas. */
export function eachMonth(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number) as [number, number];
  for (let ym = from; ym <= to && out.length < 600; ) {
    out.push(ym);
    if (++m > 12) [y, m] = [y + 1, 1];
    ym = `${y}-${String(m).padStart(2, "0")}`;
  }
  return out;
}

/**
 * Quanto do periodo ja passou (hoje conta como passado) e quantos dias faltam.
 * E o que diz se 58% da meta e bom: no dia 10 e otimo, no dia 28 nao.
 * No ultimo dia `daysLeft` e 0 mas ainda da para vender: `over` so vira true depois.
 */
export function periodPace(
  start: string,
  end: string,
  today = ymd(new Date()),
): { elapsedPct: number; daysLeft: number; over: boolean } {
  const dias = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const total = dias(start, end) + 1;
  if (!(total > 0)) return { elapsedPct: 100, daysLeft: 0, over: true };
  const passados = Math.min(total, Math.max(0, dias(start, today) + 1));
  return { elapsedPct: (passados / total) * 100, daysLeft: total - passados, over: today > end };
}
