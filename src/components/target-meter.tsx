import { CircleCheck } from "lucide-react";
import { formatBRL, formatPct, plural } from "@/lib/format";
import { periodPace } from "@/lib/period";

/**
 * Barra de meta com o RITMO: o risco marca onde a venda deveria estar hoje
 * para fechar o periodo no alvo. So a porcentagem nao diz se 58% e bom -- no
 * dia 10 e otimo, no dia 28 nao.
 */
export function TargetMeter({
  name,
  realized,
  amount,
  progress,
  start,
  end,
  note,
}: {
  name: string;
  realized: number;
  amount: number;
  progress: number;
  start: string;
  end: string;
  /** Troca o texto do ritmo, quando a lista ja disse o ritmo uma vez so. */
  note?: string;
}) {
  const { elapsedPct, daysLeft, over } = periodPace(start, end);
  const batida = progress + 0.05 >= 100;
  return (
    <div>
      <div
        role="meter"
        aria-label={`Progresso da meta ${name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.round(progress))}
        className="relative h-2 rounded-full bg-chart-1/18"
      >
        <div
          className={`h-full rounded-full ${batida ? "bg-success" : "bg-chart-1"}`}
          style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
        />
        {!batida && daysLeft > 0 && elapsedPct > 0 ? (
          <span
            className="absolute -inset-y-1 w-0.5 rounded-full bg-foreground ring-2 ring-card"
            style={{ left: `${elapsedPct}%` }}
            title={`Esperado até hoje: ${formatPct(elapsedPct)}`}
          />
        ) : null}
      </div>
      <p className="mt-2 flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
        <span className="tabular">
          {formatBRL(realized)} de {formatBRL(amount)}
        </span>
        {batida ? (
          <span className="inline-flex items-center gap-1 font-medium text-success">
            <CircleCheck className="size-3.5" aria-hidden />
            {note || "Meta batida"}
          </span>
        ) : (
          <span className="tabular">
            {note ||
              (over
                ? "Período encerrado"
                : daysLeft === 0
                  ? "Último dia"
                  : elapsedPct === 0
                    ? "Ainda não começou"
                    : `Esperado até hoje ${formatPct(elapsedPct)} · ${plural(daysLeft, "dia restante", "dias restantes")}`)}
          </span>
        )}
      </p>
    </div>
  );
}
