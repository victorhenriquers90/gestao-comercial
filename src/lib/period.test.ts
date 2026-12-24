import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eachMonth, eachYmd, periodPace, resolvePeriod } from "./period.ts";

describe("resolvePeriod", () => {
  it("período anterior tem o MESMO número de dias que o período atual", () => {
    // Bug real: `end` é fim de dia (23:59:59.999), e a contagem de dias
    // somava um "+1" pensado pra fronteiras meia-noite-a-meia-noite --
    // "ontem" (1 dia) calculava um período anterior de 2 dias, inflando a
    // base do "vs período anterior" do Dashboard pra todo período.
    for (const key of ["today", "yesterday", "7d", "30d"] as const) {
      const r = resolvePeriod(key);
      const dias = (a: string, b: string) =>
        Math.round((new Date(`${b}T00:00:00`).getTime() - new Date(`${a}T00:00:00`).getTime()) / 86400000) + 1;
      assert.equal(dias(r.prevFrom, r.prevTo), dias(r.from, r.to), `período anterior de "${key}" com tamanho diferente`);
    }
  });

  it("'ontem' compara contra o dia anterior a ontem, não dois dias antes", () => {
    const r = resolvePeriod("yesterday");
    const ontem = new Date(`${r.from}T00:00:00`);
    const anteontem = new Date(ontem.getTime() - 86400000);
    const esperado = anteontem.toISOString().slice(0, 10);
    assert.equal(r.prevFrom, esperado);
    assert.equal(r.prevTo, esperado);
  });

  it("mês atual compara contra o mesmo número de dias do mês anterior, não um a mais", () => {
    const r = resolvePeriod("month");
    const diasDoMes = Math.round(
      (new Date(`${r.to}T00:00:00`).getTime() - new Date(`${r.from}T00:00:00`).getTime()) / 86400000,
    ) + 1;
    const diasDoAnterior = Math.round(
      (new Date(`${r.prevTo}T00:00:00`).getTime() - new Date(`${r.prevFrom}T00:00:00`).getTime()) / 86400000,
    ) + 1;
    assert.equal(diasDoAnterior, diasDoMes);
  });
});

describe("serie completa para grafico", () => {
  it("eachYmd inclui as duas pontas e atravessa a virada do ano", () => {
    assert.deepEqual(eachYmd("2026-12-30", "2027-01-02"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    assert.deepEqual(eachYmd("2026-12-14", "2026-12-14"), ["2026-12-14"]);
    assert.deepEqual(eachYmd("2026-12-14", "2026-12-13"), []);
  });

  it("eachMonth nao pula mes sem venda", () => {
    assert.deepEqual(eachMonth("2026-11", "2027-02"), ["2026-11", "2026-12", "2027-01", "2027-02"]);
    assert.deepEqual(eachMonth("2026-12", "2026-12"), ["2026-12"]);
  });
});

describe("periodPace", () => {
  it("hoje conta como dia passado, e o ultimo dia fecha 100%", () => {
    assert.deepEqual(periodPace("2026-12-01", "2026-12-10", "2026-12-05"), { elapsedPct: 50, daysLeft: 5, over: false });
    assert.deepEqual(periodPace("2026-12-01", "2026-12-10", "2026-12-10"), { elapsedPct: 100, daysLeft: 0, over: false });
  });

  it("antes do inicio e 0%; depois do fim, 100%", () => {
    assert.deepEqual(periodPace("2026-12-01", "2026-12-10", "2026-11-20"), { elapsedPct: 0, daysLeft: 10, over: false });
    assert.deepEqual(periodPace("2026-12-01", "2026-12-10", "2027-01-05"), { elapsedPct: 100, daysLeft: 0, over: true });
  });

  it("periodo invertido nao divide por zero", () => {
    assert.deepEqual(periodPace("2026-12-10", "2026-12-01", "2026-12-05"), { elapsedPct: 100, daysLeft: 0, over: true });
  });
});
