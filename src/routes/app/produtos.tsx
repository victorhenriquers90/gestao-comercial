import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Package, Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ImageField } from "@/components/image-editor";
import { PriceTags, type PriceTagItem } from "@/components/price-tag";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NcmBulkPanel } from "@/components/ncm-bulk-panel";
import { Field, Input, Textarea } from "@/components/ui/input";
import { NativeCheckbox, Select } from "@/components/ui/select";
import { clickableRow, DataTable, EmptyState, KpiCard, PageHeader, Pager, PageSkeleton, PanelSkeleton, QueryError, Td, TdActions, Th, ThActions, toggleSort, type SortState } from "@/components/shared";
import { SearchField, Toolbar } from "@/components/toolbar";
import { type PickedSupplier, SupplierPicker } from "@/components/supplier-picker";
import { useDebounced } from "@/hooks/use-debounced";
import { useSearchId } from "@/hooks/use-search-id";
import { useSelection } from "@/hooks/use-selection";
import { labelColor, labelTileStyle } from "@/lib/chart";
import { UNITS, pageTitle } from "@/lib/constants";
import { formatBRL, formatPct, formatQty, marginPct, plural } from "@/lib/format";
import { can } from "@/lib/permissions";
import {
  getProductFn,
  listCategoriesFn,
  listNcmPendingFn,
  listProductsFn,
  saveCategoryFn,
  saveProductFn,
} from "@/lib/server/catalog";
import { getTenantFn } from "@/lib/server/session";
import { parseBarcode } from "@/lib/check-digit";
import { mensagemDeErro } from "@/lib/run-action";

export const Route = createFileRoute("/app/produtos")({
  head: () => ({ meta: [{ title: pageTitle("Produtos") }] }),
  component: ProdutosPage,
});

const PAGE_SIZE = 100;

const empty = {
  name: "",
  sku: "",
  barcode: "",
  internalCode: "",
  description: "",
  unit: "UN",
  cost: 0,
  price: 0,
  promoPrice: "" as string | number,
  minStock: 0,
  initialStock: "" as string | number,
  location: "",
  imageUrl: "",
  isActive: true,
  categoryId: "" as string | number,
  supplier: null as PickedSupplier | null,
  variantsText: "",
  ncm: "",
  cfop: "5102",
};

function ProdutosPage() {
  const storeId = useSelection((s) => s.storeId);
  const qc = useQueryClient();
  const searchId = useSearchId();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<SortState<"name" | "sku" | "cost" | "price" | "stock" | "active">>({
    key: "name",
    dir: "asc",
  });
  function onSort(key: typeof sort.key) {
    setSort((s) => toggleSort(s, key));
    setPage(0);
  }
  const [open, setOpen] = useState(false);
  const [ncmOpen, setNcmOpen] = useState(false);
  const [form, setForm] = useState(empty);
  // Mesmo padrão de clientes.tsx/fornecedores.tsx: nome vazio só rejeitava
  // no servidor (toast depois do Salvar, sem indicação de qual campo).
  const [nameError, setNameError] = useState<string | null>(null);
  function validateName(value: string) {
    const ok = value.trim().length > 0;
    setNameError(ok ? null : "Campo obrigatório.");
    return ok;
  }
  const [editId, setEditId] = useState<number | undefined>();
  const openedFor = useRef<number | null>(null);
  /** Trava o Salvar: sem isto, duplo clique num produto sem codigo de barras
   * (a unica checagem de duplicidade do servidor) cria dois produtos iguais. */
  const [salvando, setSalvando] = useState(false);
  /*
    saveCategoryFn ja existia, mas nenhuma tela chamava -- o Select de
    Categoria so lia `listCategoriesFn`, nunca criava. Pra uma empresa nova
    (ou o piloto, depois da limpeza de dados de demonstracao) isso e um
    beco sem saida: ZERO categorias cadastradas e nenhum jeito de criar a
    primeira pela UI inteira.
  */
  const [novaCategoria, setNovaCategoria] = useState("");
  const [criandoCategoria, setCriandoCategoria] = useState(false);

  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  // "Novo produto" grava via saveProductFn, que exige products.write --
  // vendedor (e qualquer papel so-leitura) via "Sem permissao para esta
  // acao." depois de preencher o formulario inteiro sem este gate.
  const podeGerenciarProdutos = tenant.data ? can(tenant.data.role, "products.write") : false;
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => listCategoriesFn() });
  const ncmPend = useQuery({
    queryKey: ["ncm-pending"],
    queryFn: () => listNcmPendingFn(),
  });
  // Sem keepPreviousData, cada letra digitada trocava a chave da consulta, a
  // pagina virava PageSkeleton (isPending) e o campo de busca era desmontado:
  // o foco caia no <body> e a segunda letra se perdia. Com ele a pagina (e o
  // campo) continua montada e a lista antiga fica na tela ate a nova chegar.
  const termo = useDebounced(q.trim(), 250);
  const list = useQuery({
    queryKey: ["products", termo, storeId, page, sort],
    queryFn: () =>
      listProductsFn({
        data: {
          q: termo || undefined,
          storeId: storeId ?? undefined,
          sort: sort.key,
          dir: sort.dir,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const kpis = list.data?.kpis;
  // Falso enquanto carrega (nunca mostra custo/margem "por engano" durante
  // o loading) -- servidor manda zero pra quem nao pode ver de qualquer
  // jeito, isto so decide se a COLUNA/campo aparece ou some de vez.
  const canSeeCost = list.data?.canSeeCost ?? false;
  const paginaVazia = !list.isPlaceholderData && list.data != null && items.length === 0 && page > 0;
  useEffect(() => {
    // Produtos apagados/filtrados com a pagina N aberta: volta pro comeco em vez de mostrar "vazio".
    if (paginaVazia) setPage(0);
  }, [paginaVazia]);

  /** Produto cujos dados estao no formulario; ate chegar, o dialogo mostra o esqueleto. */
  const [formDe, setFormDe] = useState<number | null>(null);
  const abrindo = editId != null && formDe !== editId;
  const pedido = useRef(0);
  const [tagsFor, setTagsFor] = useState<number | null>(null);
  const tagsProduct = useQuery({
    queryKey: ["product-tags", tagsFor, storeId],
    queryFn: () => getProductFn({ data: { id: tagsFor!, storeId: storeId ?? undefined } }),
    enabled: tagsFor != null,
  });
  const tagItems: PriceTagItem[] = (() => {
    const d = tagsProduct.data;
    if (!d) return [];
    const product = d.product as Record<string, unknown>;
    const variants = d.variants as Record<string, unknown>[];
    const productName = String(product.name ?? "");
    const productPrice = Number(product.price ?? 0);
    const productCode = product.barcode ? String(product.barcode) : product.sku ? String(product.sku) : null;
    if (!variants.length) {
      // Chave por produto, nao a constante "base": com a mesma key, o React
      // reaproveitava a instancia (e o mesmo SVG) ao abrir a etiqueta de
      // outro produto sem variantes.
      return [{ key: `produto-${String(product.id)}`, title: productName, price: productPrice, code: productCode }];
    }
    return variants.map((v) => ({
      key: Number(v.id),
      title: productName,
      subtitle: [v.color, v.size, v.model].filter(Boolean).join(" · ") || null,
      price: v.price != null ? Number(v.price) : productPrice,
      code: v.barcode ? String(v.barcode) : v.sku ? String(v.sku) : productCode,
    }));
  })();

  /**
   * Sempre busca o produto INTEIRO (getProductFn) antes de abrir pra editar
   * -- nunca so os campos resumidos da listagem.
   *
   * A listagem (`listProductsFn`) nem devolve categoria/descricao (so o
   * NOME da categoria, pra mostrar na tabela) nem marca -- so o detalhe
   * completo tem isso. Abrir o dialogo com esses campos vazios e salvar
   * mandava `null` pro servidor, que sobrescrevia o que já estava gravado
   * (a defesa do lado do servidor em catalog.ts cobre marca, que nem tem
   * campo neste formulario, mas categoria e descricao o formulario tem --
   * e sem carregar o valor de verdade aqui, "editar" qualquer coisa
   * apagava os dois). Foi assim que um produto do piloto perdeu categoria,
   * descricao, marca, fornecedor e a grade de variantes com um simples
   * Salvar sem mudar nada.
   */
  async function openForEdit(id: number) {
    openedFor.current = id;
    // Abre na hora, com o esqueleto: o clique so dava sinal quando o servidor
    // respondia. O formulario so entra completo, pelo motivo acima, e a
    // resposta de um produto que a pessoa ja largou e ignorada.
    const n = ++pedido.current;
    setEditId(id);
    setNameError(null);
    setFormDe(null);
    setOpen(true);
    try {
      const d = await getProductFn({ data: { id, storeId: storeId ?? undefined } });
      if (n !== pedido.current) return;
      const pr = d.product as Record<string, unknown>;
      setForm({
        ...empty,
        name: String(pr.name ?? ""),
        sku: pr.sku ? String(pr.sku) : "",
        barcode: pr.barcode ? String(pr.barcode) : "",
        internalCode: pr.internal_code ? String(pr.internal_code) : "",
        description: pr.description ? String(pr.description) : "",
        unit: String(pr.unit ?? "UN"),
        cost: Number(pr.cost ?? 0),
        price: Number(pr.price ?? 0),
        promoPrice: pr.promo_price == null ? "" : Number(pr.promo_price),
        minStock: Number(pr.min_stock ?? 0),
        location: pr.location ? String(pr.location) : "",
        imageUrl: pr.image_url ? String(pr.image_url) : "",
        isActive: Boolean(pr.is_active),
        categoryId: pr.category_id == null ? "" : Number(pr.category_id),
        supplier:
          pr.supplier_id == null
            ? null
            : { id: Number(pr.supplier_id), name: String(pr.supplier_trade_name || pr.supplier_legal_name || "") },
        ncm: pr.ncm ? String(pr.ncm) : "",
        cfop: pr.cfop ? String(pr.cfop) : "5102",
      });
      setFormDe(id);
    } catch (e) {
      if (n !== pedido.current) return;
      fecharDialogo();
      toast.error(mensagemDeErro(e, "Produto não encontrado."));
    }
  }

  function fecharDialogo() {
    pedido.current++;
    setOpen(false);
  }

  useEffect(() => {
    if (!searchId || openedFor.current === searchId) return;
    void openForEdit(searchId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchId]);

  if (list.isPending) return <PageSkeleton />;
  if (list.error) return <QueryError error={list.error} fallback="Erro ao carregar produtos." />;

  async function save() {
    if (salvando) return;
    if (!validateName(form.name)) return;
    setSalvando(true);
    try {
      const variants = form.variantsText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const [color, size] = l.split("/").map((s) => s.trim());
          return { color: color || undefined, size: size || undefined };
        });
      parseBarcode(form.barcode || undefined);
      await saveProductFn({
        data: {
          id: editId,
          name: form.name,
          sku: form.sku || undefined,
          barcode: form.barcode || undefined,
          internalCode: form.internalCode || undefined,
          description: form.description || undefined,
          unit: form.unit,
          cost: Number(form.cost),
          price: Number(form.price),
          promoPrice: form.promoPrice === "" ? null : Number(form.promoPrice),
          minStock: Number(form.minStock),
          initialStock:
            editId || variants.length || form.initialStock === "" ? undefined : Number(form.initialStock),
          initialStockStoreId: storeId ?? undefined,
          location: form.location || undefined,
          imageUrl: form.imageUrl || null,
          isActive: form.isActive,
          categoryId: form.categoryId === "" ? null : Number(form.categoryId),
          supplierId: form.supplier?.id ?? null,
          ncm: form.ncm || undefined,
          cfop: form.cfop || undefined,
          variants: variants.length ? variants : undefined,
        },
      });
      toast.success("Produto salvo.");
      setOpen(false);
      setForm(empty);
      setEditId(undefined);
      void qc.invalidateQueries({ queryKey: ["products"] });
      void qc.invalidateQueries({ queryKey: ["product-picker"] });
      void qc.invalidateQueries({ queryKey: ["stock"] });
    } catch (e) {
      toast.error(mensagemDeErro(e, "Falha ao salvar"));
    } finally {
      setSalvando(false);
    }
  }

  async function criarCategoria() {
    const nome = novaCategoria.trim();
    if (!nome || criandoCategoria) return;
    setCriandoCategoria(true);
    try {
      const row = await saveCategoryFn({ data: { name: nome } });
      await qc.invalidateQueries({ queryKey: ["categories"] });
      setForm((f) => ({ ...f, categoryId: row.id }));
      setNovaCategoria("");
      toast.success("Categoria criada.");
    } catch (e) {
      toast.error(mensagemDeErro(e, "Falha ao criar categoria."));
    } finally {
      setCriandoCategoria(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Produtos"
        description="Cadastro, grades e precificação."
        actions={
          <div className="flex flex-wrap gap-2">
            {/* Sem NCM nenhuma nota sai, e a pendência não aparecia em
                lugar nenhum de Produtos -- só na recusa da emissão. */}
            <Button variant="outline" onClick={() => setNcmOpen(true)}>
              NCM fiscal
              {ncmPend.data?.pendentes ? ` · ${plural(ncmPend.data.pendentes, "pendente", "pendentes")}` : ""}
            </Button>
            {podeGerenciarProdutos ? (
              <Button
                onClick={() => {
                  setEditId(undefined);
                  setForm(empty);
                  setNameError(null);
                  setOpen(true);
                }}
              >
                Novo produto
              </Button>
            ) : null}
          </div>
        }
      />
      {kpis ? (
        <div className="mb-5 kpi-grid">
          <KpiCard label="Produtos" value={String(kpis.productCount)} />
          {canSeeCost ? <KpiCard label="Valor em estoque" value={formatBRL(kpis.stockValue)} /> : null}
          <KpiCard
            label="Estoque baixo"
            value={String(kpis.lowStockCount)}
            tone={kpis.lowStockCount ? "warning" : "default"}
          />
          <KpiCard label="Inativos" value={String(kpis.inactiveCount)} />
        </div>
      ) : null}
      <Toolbar>
        <SearchField
          label="Buscar produto por nome, SKU ou código"
          placeholder="Buscar nome, SKU ou código"
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(0);
          }}
        />
      </Toolbar>
      {!items.length ? (
        // Antes qualquer lista vazia dizia "Você ainda não possui produtos
        // cadastrados" -- inclusive uma busca sem resultado, o que fazia
        // parecer que o catalogo tinha sumido.
        termo ? (
          <EmptyState
            title={`Nenhum produto encontrado para “${termo}”`}
            description="Confira a grafia ou busque pelo SKU ou código de barras."
            action={
              <Button variant="outline" onClick={() => setQ("")}>
                Limpar busca
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Package}
            title="Nenhum produto cadastrado"
            description="Cadastre o primeiro item para vender no PDV."
            action={
              podeGerenciarProdutos ? (
                <Button onClick={() => setOpen(true)}>Cadastrar primeiro produto</Button>
              ) : undefined
            }
          />
        )
      ) : (
        <div className={list.isPlaceholderData ? "opacity-60 transition-opacity" : undefined} aria-busy={list.isPlaceholderData}>
        <DataTable
          headers={
            <tr>
              <Th sortKey="name" sort={sort} onSort={onSort}>Produto</Th>
              <Th sortKey="sku" sort={sort} onSort={onSort}>SKU</Th>
              <Th>Categoria</Th>
              {canSeeCost ? (
                <Th className="col-num" sortKey="cost" sort={sort} onSort={onSort}>Custo</Th>
              ) : null}
              <Th className="col-num" sortKey="price" sort={sort} onSort={onSort}>Preço</Th>
              {canSeeCost ? <Th className="col-num">Margem</Th> : null}
              <Th className="col-num" sortKey="stock" sort={sort} onSort={onSort}>Estoque</Th>
              <Th sortKey="active" sort={sort} onSort={onSort}>Status</Th>
              <ThActions />
            </tr>
          }
        >
          {items.map((p) => (
            <tr
              key={p.id}
              className={
                podeGerenciarProdutos
                  ? "cursor-pointer border-b border-border last:border-0 hover:bg-muted/50"
                  : "border-b border-border last:border-0"
              }
              {...(podeGerenciarProdutos ? clickableRow(() => void openForEdit(p.id)) : {})}
            >
              <Td className="min-w-52">
                <div className="flex items-center gap-3">
                  <span className="tile-photo size-10 shrink-0" style={p.imageUrl ? undefined : labelTileStyle(p.name)}>
                    {p.imageUrl ? (
                      <img src={p.imageUrl} alt="" />
                    ) : (
                      <span className="tile-photo-fallback" style={{ color: "inherit" }}>
                        {p.name.slice(0, 1)}
                      </span>
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="font-medium">{p.name}</p>
                    <p className="text-xs text-muted-foreground">{p.barcode}</p>
                  </div>
                </div>
              </Td>
              <Td className="tabular">{p.sku ?? "—"}</Td>
              <Td>
                {p.category ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ background: labelColor(p.category) }}
                      aria-hidden="true"
                    />
                    {p.category}
                  </span>
                ) : (
                  "—"
                )}
              </Td>
              {canSeeCost ? <Td className="tabular col-num">{formatBRL(p.cost)}</Td> : null}
              <Td className="tabular col-num">{formatBRL(p.price)}</Td>
              {canSeeCost ? (
                <Td className="tabular col-num">{formatPct(marginPct(p.price, p.cost))}</Td>
              ) : null}
              <Td className="tabular col-num">
                {p.stock <= p.minStock && p.minStock > 0 ? (
                  <Badge variant="warning">{formatQty(p.stock)}</Badge>
                ) : (
                  formatQty(p.stock)
                )}
              </Td>
              <Td>
                <Badge variant={p.isActive ? "success" : "muted"}>{p.isActive ? "Ativo" : "Inativo"}</Badge>
              </Td>
              <TdActions>
                {/* aria-label alem do title: title vira tooltip no mouse, mas
                    nem todo leitor de tela o anuncia como nome, e no toque ele
                    nao aparece nunca. */}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title="Imprimir etiqueta"
                  aria-label={`Imprimir etiqueta de ${p.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setTagsFor(p.id);
                  }}
                >
                  <Printer className="size-3.5" />
                </Button>
              </TdActions>
            </tr>
          ))}
        </DataTable>
        <Pager page={page} pageSize={PAGE_SIZE} shown={items.length} total={total} onPage={setPage} />
        </div>
      )}

      <Dialog open={open} onOpenChange={(v) => (v ? setOpen(true) : fecharDialogo())}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editId ? "Editar produto" : "Novo produto"}</DialogTitle>
          </DialogHeader>
          {abrindo ? (
            <PanelSkeleton rows={12} />
          ) : (
            <>
              <div className="grid gap-block sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <ImageField
                    value={form.imageUrl}
                    onChange={(imageUrl) => setForm({ ...form, imageUrl })}
                    label="Foto do produto"
                    aspect="1:1"
                    maxPx={720}
                    suggest={form.name}
                    kind="product"
                  />
                </div>
                <Field label="Nome" className="sm:col-span-2" error={nameError ?? undefined}>
                  <Input
                    value={form.name}
                    aria-invalid={nameError != null}
                    onChange={(e) => {
                      setForm({ ...form, name: e.target.value });
                      if (nameError && e.target.value.trim()) setNameError(null);
                    }}
                    onBlur={(e) => validateName(e.target.value)}
                  />
                </Field>
                <Field label="SKU">
                  <Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
                </Field>
                <Field label="Código de barras">
                  <Input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} />
                </Field>
                <Field label="Código interno">
                  <Input value={form.internalCode} onChange={(e) => setForm({ ...form, internalCode: e.target.value })} />
                </Field>
                <Field label="NCM">
                  <Input
                    value={form.ncm}
                    inputMode="numeric"
                    placeholder="00000000"
                    onChange={(e) => setForm({ ...form, ncm: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Classificação fiscal — exigida pra emitir NFC-e.</p>
                </Field>
                <Field label="CFOP">
                  <Input value={form.cfop} onChange={(e) => setForm({ ...form, cfop: e.target.value })} />
                </Field>
                <Field label="Unidade">
                  <Select value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })}>
                    {UNITS.map((u) => (
                      <option key={u}>{u}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Categoria">
                  <Select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                    <option value="">—</option>
                    {(cats.data ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                  <div className="mt-1.5 flex gap-1.5">
                    <Input
                      placeholder="Nova categoria"
                      aria-label="Nome da nova categoria"
                      value={novaCategoria}
                      onChange={(e) => setNovaCategoria(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void criarCategoria();
                        }
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!novaCategoria.trim() || criandoCategoria}
                      onClick={() => void criarCategoria()}
                    >
                      {criandoCategoria ? "Criando…" : "Criar"}
                    </Button>
                  </div>
                </Field>
                {/* Sem isto nao havia NENHUM jeito de ligar produto a fornecedor
                    na UI inteira -- a Sugestao de compra (Compras > aba
                    Sugestao) agrupa por fornecedor e manda "defina o fornecedor
                    no cadastro do produto" pra um campo que nao existia, entao
                    todo produto caia sempre em "Sem fornecedor definido". */}
                <Field label="Fornecedor">
                  <SupplierPicker
                    value={form.supplier}
                    onChange={(s) => setForm({ ...form, supplier: s })}
                    placeholder="Sem fornecedor — digite para buscar"
                  />
                </Field>
                {/* Some pra quem nao tem purchases.read (vendedor/caixa) -- sem
                    products.write mesmo, eles nunca salvariam de qualquer
                    jeito (o servidor recusa), mas o campo ali já revelaria o
                    custo real antes mesmo de tentar. */}
                {canSeeCost ? (
                  <Field label="Custo">
                    <Input type="number" step="0.01" value={form.cost} onChange={(e) => setForm({ ...form, cost: Number(e.target.value) })} />
                  </Field>
                ) : null}
                <Field label="Preço">
                  <Input type="number" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: Number(e.target.value) })} />
                </Field>
                <Field label="Preço promocional">
                  {/* type="number", igual Custo/Preço ao lado: sem isto era o
                      unico campo de dinheiro do dialogo em texto livre --
                      "19,90" (formato brasileiro normal) virava NaN no
                      Number() do save, o banco aceita NaN num numeric, e na
                      leitura num() zera de volta pra 0 -- a promocao nunca
                      aplicava em lugar nenhum, sem erro nenhum avisando. */}
                  <Input
                    type="number"
                    step="0.01"
                    value={form.promoPrice}
                    onChange={(e) => setForm({ ...form, promoPrice: e.target.value })}
                  />
                </Field>
                <Field label="Estoque mínimo">
                  <Input type="number" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: Number(e.target.value) })} />
                </Field>
                {!editId ? (
                  <Field
                    label={form.variantsText.trim() ? "Estoque inicial (por variação, em Estoque)" : "Estoque inicial nesta loja"}
                  >
                    <Input
                      type="number"
                      min={0}
                      step="1"
                      placeholder="0"
                      disabled={Boolean(form.variantsText.trim()) || !storeId}
                      value={form.initialStock}
                      onChange={(e) => setForm({ ...form, initialStock: e.target.value })}
                    />
                  </Field>
                ) : null}
                <Field label="Localização" className="sm:col-span-2">
                  <Input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
                </Field>
                <Field label="Descrição" className="sm:col-span-2">
                  <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                </Field>
                <Field label="Variações (cor / tamanho, uma por linha)" className="sm:col-span-2">
                  <Textarea
                    placeholder={"Preta / P\nPreta / M\nBranca / P"}
                    value={form.variantsText}
                    onChange={(e) => setForm({ ...form, variantsText: e.target.value })}
                  />
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <NativeCheckbox checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
                  Ativo
                </label>
              </div>
              <DialogFooter>
                <Button disabled={salvando} onClick={() => void save()}>
                  {salvando ? "Salvando…" : "Salvar"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={ncmOpen} onOpenChange={setNcmOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Classificação fiscal (NCM)</DialogTitle>
          </DialogHeader>
          <NcmBulkPanel />
        </DialogContent>
      </Dialog>

      <Dialog open={tagsFor != null} onOpenChange={(v) => !v && setTagsFor(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Etiquetas</DialogTitle>
          </DialogHeader>
          {tagsProduct.isPending ? (
            <PanelSkeleton rows={4} />
          ) : (
            <PriceTags items={tagItems} storeName={tenant.data?.companyName} onClose={() => setTagsFor(null)} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
