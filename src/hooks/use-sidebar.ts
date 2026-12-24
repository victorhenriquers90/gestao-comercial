import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const read = () => document.documentElement.dataset.menu === "min";

/**
 * Menu recolhido, lembrado neste computador.
 *
 * Mesma ideia do `useTheme`: a verdade e o atributo `data-menu` do `<html>`,
 * que o script de `__root.tsx` aplica antes da primeira pintura. A largura
 * sai dele por CSS (`--sidebar-w`), entao a tela ja nasce no tamanho certo.
 */
export function useSidebar() {
  const collapsed = useSyncExternalStore(subscribe, read, () => false);

  function toggle() {
    const next = !read();
    if (next) document.documentElement.dataset.menu = "min";
    else delete document.documentElement.dataset.menu;
    try {
      localStorage.setItem("gc-menu", next ? "min" : "max");
    } catch {
      // Sem armazenamento (aba privada): vale so ate recarregar.
    }
    for (const l of listeners) l();
  }

  return { collapsed, toggle };
}
