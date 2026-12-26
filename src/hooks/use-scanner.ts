import { useEffect, useRef } from "react";
import { scanListener } from "@/lib/scanner";

/**
 * Janela aberta na tela, ou a pergunta "Cancelar esta venda?" do cupom.
 *
 * `[role="alertdialog"]` sem `[data-state="open"]` de proposito: a pergunta e um
 * <div> condicional, que so existe no DOM enquanto esta aberta (ao contrario de
 * um Dialog do Radix, que fica montado ate a animacao de saida terminar).
 */
export function openWindow(): Element | null {
  return document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"]');
}

/** Codigo do leitor de barras, esteja o foco onde estiver (ver `scanListener`). */
export function useScanner(onScan: (code: string) => void): void {
  const latest = useRef(onScan);
  latest.current = onScan;
  useEffect(() => {
    const onKey = scanListener((code) => latest.current(code));
    // Na captura: antes do botao, do <form> e do proprio campo.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
