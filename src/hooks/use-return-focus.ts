import { useEffect, useState } from "react";
import { focusOrigin, returnFocus, type FocusOrigin } from "@/lib/return-focus";

const openWindows: FocusOrigin[] = [];

/**
 * `onCloseAutoFocus` de toda janela: o foco volta para quem a abriu.
 *
 * Use num componente DENTRO do Portal, que so monta com a janela aberta. O
 * `onOpenAutoFocus` seria tarde demais: campo com `autoFocus` ja levou o foco.
 */
export function useReturnFocus(): () => void {
  const [origin] = useState(() => focusOrigin(openWindows.at(-1)));
  useEffect(() => {
    openWindows.push(origin);
    return () => {
      // No tique seguinte: quando uma janela abre outra ao fechar (pagar
      // comissao abre o recibo), a nova ainda le daqui quem abriu a primeira.
      setTimeout(() => openWindows.splice(openWindows.indexOf(origin), 1));
    };
  }, [origin]);
  return () => returnFocus(origin);
}
