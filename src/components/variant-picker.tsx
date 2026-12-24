import { SearchPicker } from "@/components/search-picker";
import { formatBRL, formatQty } from "@/lib/format";
import { searchPosFn } from "@/lib/server/catalog";

export type VariantHit = Awaited<ReturnType<typeof searchPosFn>>[number] & { id: number };

/**
 * Inclui PECAS (cor e tamanho) numa lista, uma atras da outra: cada escolha
 * sai por `onPick` e o campo volta vazio, pronto para a proxima.
 */
export function VariantPicker({
  storeId,
  onPick,
}: {
  storeId: number | null;
  /** `scanned`: entrou pelo leitor de codigo, entao o foco deve continuar na busca. */
  onPick: (hit: VariantHit, scanned: boolean) => void;
}) {
  return (
    <SearchPicker<VariantHit, VariantHit>
      value={null}
      onChange={(hit, auto) => hit && onPick(hit, auto ?? false)}
      queryKey={["product-picker", "variantes", storeId]}
      search={async (term, limit) => {
        if (!term || storeId == null) return { items: [], total: 0 };
        const rows = await searchPosFn({ data: { q: term, storeId } });
        return { items: rows.slice(0, limit).map((r) => ({ ...r, id: r.variantId })), total: rows.length };
      }}
      toValue={(hit) => hit}
      describe={(hit) => ({
        title: hit.name,
        subtitle: [hit.color, hit.size, hit.model, hit.sku].filter(Boolean).join(" · ") || "sem código",
        aside: `estoque ${formatQty(hit.stock)} · custo ${formatBRL(hit.cost)}`,
      })}
      autoPick={(items, term) => (items.length === 1 && /^\d{8,}$/.test(term) ? items[0] : undefined)}
      placeholder={storeId == null ? "Escolha a loja primeiro" : "Nome, SKU ou código de barras"}
      ariaLabel="Adicionar produto por nome, SKU ou código de barras"
      changeLabel="Trocar produto"
      listLabel="Produtos encontrados"
      emptyText="Digite o nome, o SKU ou bipe o código de barras."
      noMatchText={(termo) => `Nenhum produto encontrado para “${termo}”.`}
      disabled={storeId == null}
    />
  );
}
