import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { NfceState } from "@/components/pdv/nfce-status";
import { emptyPay, type Hit, type Line, type PayRow } from "@/components/pdv/sale-model";
import type { ReceiptData } from "@/components/receipt";
import { useOnline } from "@/hooks/use-online";
import { useSelection } from "@/hooks/use-selection";
import { PAYMENT_LABELS, type PaymentMethod } from "@/lib/constants";
import { formatBRL } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money-input";
import {
  lineDiscountWithExtra,
  operatorPctOf,
  paymentStatus,
  summarizeSale,
  valorDigitado,
} from "@/lib/pdv-sale";
import { bestPromo } from "@/lib/promo";
import { mensagemDeErro, runAction } from "@/lib/run-action";
import {
  checkoutFn,
  discardHeldFn,
  holdSaleFn,
  listHeldFn,
  listPromotionsFn,
  resumeHeldFn,
} from "@/lib/server/commerce";
import { simulateCommissionFn } from "@/lib/server/commission";
import { getRegisterFn, openRegisterFn } from "@/lib/server/finance";
import { emitNfceAfterCheckoutFn, refreshNfceStatusFn } from "@/lib/server/nfce";
import { listActiveSellerNamesFn } from "@/lib/server/party";
import { getSettingsFn, getTenantFn } from "@/lib/server/session";

export type CustomerRef = { id: number; name: string };

/**
 * Toda a logica de uma venda no PDV — estado, queries e as acoes de
 * servidor — sem nada de teclado. Usada pela tela desktop (`/app/pdv`) e
 * pela tela tablet (`/app/pdv-tablet`): o que diverge entre as duas e so
 * layout, a logica de venda e exatamente a mesma, pro mesmo banco.
 *
 * Atalho de teclado (F2/F4/F6/F8/F9/F10/Escape) e navegacao do carrinho com
 * a busca vazia (setas/+/-/Delete) ficam de FORA de proposito — cada tela
 * decide se faz sentido pra ela (o tablet nao tem teclado fisico).
 */
export function usePdvSale() {
  const storeId = useSelection((s) => s.storeId);
  const qc = useQueryClient();
  const online = useOnline();
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  const activeStore = storeId ?? tenant.data?.defaultStoreId ?? 0;
  const searchRef = useRef<HTMLInputElement>(null);
  /** Ultima loja vista pelo efeito abaixo — `null` so antes da primeira loja real carregar. */
  const lojaRef = useRef<number | null>(null);

  const [cart, setCart] = useState<Line[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [flash, setFlash] = useState<{ id: number; n: number } | null>(null);
  const [customer, setCustomer] = useState<CustomerRef | null>(null);
  const [cpfNota, setCpfNota] = useState("");
  /** Operador ja respondeu "sem documento" nesta venda: para de lembrar. */
  const [docDispensado, setDocDispensado] = useState(false);
  const [sellerId, setSellerId] = useState<number | null>(null);
  const [notes, setNotes] = useState("");
  const [headerDisc, setHeaderDisc] = useState(0);
  const [payments, setPayments] = useState<PayRow[]>([emptyPay()]);
  const [payOpen, setPayOpen] = useState(false);
  const [custOpen, setCustOpen] = useState(false);
  const [discOpen, setDiscOpen] = useState(false);
  const [heldOpen, setHeldOpen] = useState(false);
  const [heldLimit, setHeldLimit] = useState(40);
  const [busy, setBusy] = useState(false);
  // `busy` e estado: dois disparos no mesmo tick (atalho + clique, duas
  // teclas rapidas) ainda leem false. A ref trava na hora, sincrona.
  const acaoEmCurso = useRef(false);
  /** Valor que o F8 preencheu sozinho; enquanto ninguem mexer, acompanha o total. */
  const preenchido = useRef<string | null>(null);
  /**
   * Uma chave por TENTATIVA de fechamento, reenviada igual em cada retry.
   *
   * Sem isto, uma falha de rede bem no instante em que o servidor ja
   * comitou a venda deixava a tela sem confirmacao -- e um reenvio natural
   * (recarregar, nova aba, clicar de novo) duplicava a venda inteira, com
   * baixa de estoque em dobro. Reproduzido ao vivo. So zera numa venda nova
   * de verdade (ver `novaVenda`); um retry da MESMA tentativa reusa a
   * mesma chave de proposito.
   */
  const checkoutKey = useRef<string | null>(null);
  const [lastSale, setLastSale] = useState<ReceiptData | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [nfce, setNfce] = useState<NfceState | null>(null);
  const [nfceConsultando, setNfceConsultando] = useState(false);
  /** Venda dona do status de NFC-e na tela: resposta atrasada de outra nao pinta esta. */
  const nfceDaVenda = useRef<number | null>(null);
  const [openAmt, setOpenAmt] = useState("");
  const [openingCaixa, setOpeningCaixa] = useState(false);

  const sellers = useQuery({
    queryKey: ["seller-names"],
    queryFn: () => listActiveSellerNamesFn(),
  });
  const promos = useQuery({ queryKey: ["promos"], queryFn: () => listPromotionsFn() });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });
  const register = useQuery({
    queryKey: ["register", activeStore],
    queryFn: () => getRegisterFn({ data: { storeId: activeStore } }),
    enabled: Boolean(activeStore),
  });
  const held = useQuery({
    queryKey: ["held", activeStore, heldLimit],
    queryFn: () => listHeldFn({ data: { storeId: activeStore, limit: heldLimit } }),
    enabled: Boolean(activeStore),
  });
  // Mesmo "carregar mais" de qualquer tabela paginada do app -- só que
  // crescendo o próprio limite em vez de página por página, porque a lista
  // é pequena (vendas guardadas de UMA loja) e sempre em ordem "mais nova
  // primeiro": alcança as mais antigas sem reordenar nem duplicar linha.
  function loadMoreHeld() {
    setHeldLimit((n) => n + 40);
  }
  const registerOpen = register.data ? Boolean(register.data.register) : null;
  const sellerPicked = useRef(false);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    if (sellerPicked.current || !sellers.data?.length || tenant.isPending) return;
    sellerPicked.current = true;
    // Só pre-seleciona quando quem está logado É um vendedor cadastrado
    // (loja de operador único, convenientemente já é quem vai vender).
    // SEM o match por nome, o fallback antigo (`sellers.data[0]`) pegava
    // o PRIMEIRO vendedor da lista, qualquer um que fosse -- numa loja
    // com mais de um vendedor, um admin/gerente abrindo o PDV creditava a
    // comissão de toda venda pro vendedor errado, em silêncio, sem o
    // operador escolher nada. Achado testando um "dia de movimento" com
    // vendedor recém-criado: "Comissão prevista" já aparecia na primeira
    // venda sem ninguém ter tocado no seletor "Vendedor". Sem match,
    // fica "Sem vendedor" -- o aviso `warnNoSeller` já existente cobre
    // o operador esquecendo de escolher.
    const me = tenant.data?.userName;
    const match = me ? sellers.data.find((s) => s.name === me) : null;
    if (match) setSellerId(match.id);
  }, [sellers.data, tenant.data, tenant.isPending]);

  /**
   * Trocar a loja no seletor do topo com uma venda em andamento NAO podia
   * deixar o carrinho como estava.
   *
   * Preco e estoque sao lidos da loja no momento em que cada item e
   * adicionado (`add()` grava `stock` e preco ali, uma vez so) -- trocar a
   * loja depois nao atualiza nada no carrinho, e `Finalizar venda` manda
   * `storeId: activeStore`, ou seja, a loja ATUAL no seletor, nao a loja em
   * que o item foi escolhido. Reproduzido ao vivo: produto escolhido com a
   * Loja Centro selecionada, troca pra Loja Shopping sem tocar no
   * carrinho, Finalizar -- a venda e a baixa de estoque saem inteiras na
   * Shopping, a Centro (onde o operador viu o produto) nunca e tocada. Sem
   * aviso, sem erro: parece uma venda normal. So nao deu pra reproduzir
   * ainda pior (loja nova sem aquele produto) porque falta de estoque
   * acusa erro -- mas com estoque suficiente nos dois lados, o engano
   * passa batido.
   *
   * `lojaRef` so para de ser `null` na primeira loja de verdade (o valor
   * nasce 0 enquanto o tenant ainda carrega); a partir dai, qualquer
   * mudanca com carrinho não-vazio cancela a venda em vez de deixar o
   * carrinho seguir pra loja errada.
   */
  useEffect(() => {
    if (!activeStore) return;
    if (lojaRef.current != null && lojaRef.current !== activeStore && cart.length > 0) {
      novaVenda();
      toast.error(
        "Loja trocada: a venda em andamento foi cancelada — preço e estoque são por loja.",
      );
    }
    lojaRef.current = activeStore;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- so deve disparar quando a LOJA muda; cart/novaVenda sao lidos no instante, nao devem re-rodar o efeito sozinhos
  }, [activeStore]);

  const priced = cart.map((l) => {
    /*
      `l.price` ja e o preco promocional do produto quando ha um
      (searchPosFn/resumeHeldFn: promo_price se > 0 e < preco cheio, senao
      o preco cheio mesmo -- ver effectivePrice em lib/promo.ts). `l.listPrice`
      e SEMPRE o preco cheio, nunca null -- por isso `l.listPrice ?? l.price`
      nunca chegava a olhar pra `l.price`: o fallback nunca disparava, e um
      produto com preco promocional aparecia com o preco certo na busca e
      cobrava o preco CHEIO no carrinho, sem aviso nenhum (nem pro operador,
      nem pro cliente). `override` e o unico caso de verdade que deve pisar
      no preco promocional (ninguem ainda seta isto na UI, mas o campo existe
      pra quando pdv.price_override ganhar um controle de verdade).
    */
    const sellPrice = l.override ?? l.price;
    const hit = bestPromo(
      promos.data ?? [],
      l.productId,
      l.categoryId,
      l.parentCategoryId ?? null,
      l.qty,
      sellPrice,
    );
    const promoDiscount = hit?.discount ?? 0;
    const lineGross = Number((sellPrice * l.qty).toFixed(2));
    const lineDiscount = lineDiscountWithExtra(lineGross, promoDiscount, l.manualDiscount ?? 0);
    return { ...l, sellPrice, lineDiscount, promoDiscount, promoName: hit?.name ?? null };
  });
  const summary = summarizeSale(priced, headerDisc);
  const { subtotal, total } = summary;
  /** O que o F6 abate: subtotal ja sem os descontos por item. */
  const headerBase = subtotal - (summary.manual - headerDisc);
  /** % do operador na venda inteira se o cabecalho passar a ser `value`. */
  const operatorPctWithHeader = (value: number) => operatorPctOf(priced, value);
  /** % do operador na venda inteira se o extra da linha passar a ser `extra`. */
  const operatorPctWithLine = (variantId: number, extra: number) =>
    operatorPctOf(
      priced.map((l) =>
        l.variantId === variantId
          ? {
              ...l,
              lineDiscount: lineDiscountWithExtra(
                Number((l.sellPrice * l.qty).toFixed(2)),
                l.promoDiscount,
                extra,
              ),
            }
          : l,
      ),
      headerDisc,
    );
  const discount = headerDisc;
  const pay = paymentStatus(payments, total);
  const primaryPay = payments.reduce(
    (best, p) => (valorDigitado(p.amount) > valorDigitado(best.amount) ? p : best),
    payments[0] ?? emptyPay(),
  ).method;

  const comm = useQuery({
    queryKey: [
      "pdv-comm",
      sellerId,
      primaryPay,
      headerDisc,
      priced.map((l) => [l.productId, l.qty, l.sellPrice, l.lineDiscount]),
      activeStore,
    ],
    queryFn: () =>
      simulateCommissionFn({
        data: {
          sellerId: sellerId!,
          paymentMethod: primaryPay,
          headerDiscount: headerDisc,
          storeId: activeStore || undefined,
          items: priced.map((l) => ({
            productId: l.productId,
            quantity: l.qty,
            unitPrice: l.sellPrice,
            discount: l.lineDiscount,
          })),
        },
      }),
    enabled: Boolean(sellerId) && priced.length > 0,
  });

  /** Dicas de comissao (faixa, volume, metas, bonus) agrupadas numa lista so. */
  const commissionHints: { key: string; text: string; tone?: "bonus" }[] = [
    ...(comm.data?.note ? [{ key: "note", text: comm.data.note }] : []),
    ...(comm.data?.volumeNote ? [{ key: "volume", text: comm.data.volumeNote }] : []),
    ...(comm.data?.targetHints ?? []).map((h) => ({
      key: `target-${h.id}`,
      text: `${h.name}: ${h.bonusHint}`,
    })),
    ...(comm.data?.bonusNote
      ? [{ key: "bonus", text: comm.data.bonusNote, tone: "bonus" as const }]
      : []),
  ];
  const commissionPerLine = priced.map((_, idx) => {
    const c = comm.data?.lines[idx];
    if (!c) return null;
    return c.amount <= 0
      ? `sem comissão · ${c.ruleName}`
      : `comissão ${formatBRL(c.amount)} · ${c.ruleName}`;
  });
  /** Resumo de comissao pro cupom (`SalePanel`) — mesmo texto no desktop e no tablet. */
  const commissionSummary = {
    show: Boolean(sellerId) && priced.length > 0 && comm.data != null,
    amount: comm.data?.amount ?? 0,
    net: comm.data?.tax && comm.data.tax.totalTax > 0.009 ? comm.data.tax.net : null,
    warnNoSeller: !sellerId && priced.length > 0,
    hints: commissionHints,
  };
  /** Mesmo aviso de comissao repetido no dialogo de pagamento. */
  const commissionNote = comm.data
    ? [
        `Comissão prevista ${formatBRL(comm.data.amount)}`,
        comm.data.note,
        comm.data.volumeNote,
        comm.data.bonusNote,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  function novaVenda() {
    setCart([]);
    setSelectedId(null);
    setFlash(null);
    setHeaderDisc(0);
    setNotes("");
    setCustomer(null);
    setCpfNota("");
    setDocDispensado(false);
    setPayments([emptyPay()]);
    preenchido.current = null;
    checkoutKey.current = null;
  }

  /** Cancelar a venda atual — mesmo texto e mesmo refoco nas duas telas. */
  function cancelarVenda() {
    novaVenda();
    toast("Venda cancelada.");
    searchRef.current?.focus();
  }

  function openPay() {
    if (!cart.length) {
      toast.error("Inclua produtos antes de informar o pagamento.");
      return;
    }
    if (!payments.some((p) => valorDigitado(p.amount) > 0)) {
      const first = payments[0] ?? emptyPay();
      const amount = total.toFixed(2).replace(".", ",");
      preenchido.current = amount;
      setPayments([
        { ...first, amount, received: first.method === "dinheiro" ? amount : first.received },
      ]);
    }
    setPayOpen(true);
  }

  // Abriu o F8, fechou, bipou mais uma peca: o valor preenchido sozinho
  // ficaria velho e o F10 acusaria "falta". Se o operador nao mexeu nele,
  // ele segue o total; se mexeu, o que ele digitou manda.
  useEffect(() => {
    const alvo = total.toFixed(2).replace(".", ",");
    const antes = preenchido.current;
    if (antes == null || antes === alvo) return;
    preenchido.current = alvo;
    setPayments((prev) => {
      const r = prev[0];
      if (prev.length !== 1 || !r || r.amount !== antes) return prev;
      return [
        {
          ...r,
          amount: alvo,
          received: r.method === "dinheiro" && r.received === antes ? alvo : r.received,
        },
      ];
    });
  }, [total]);

  function add(hit: Hit) {
    // A venda que esta sendo gravada ja foi enviada, e o cupom e limpo no fim: o item
    // apareceria nele e sumiria em seguida, sem ter sido cobrado.
    if (acaoEmCurso.current) {
      toast.warning("O produto não entrou: a venda já estava sendo gravada. Leia o código de novo.", {
        id: "bipe-recusado",
      });
      return;
    }
    setCart((prev) => {
      const i = prev.findIndex((l) => l.variantId === hit.variantId);
      if (i >= 0) {
        const copy = [...prev];
        copy[i] = { ...copy[i]!, qty: copy[i]!.qty + 1 };
        return copy;
      }
      return [...prev, { ...hit, qty: 1, lineDiscount: 0 }];
    });
    setSelectedId(hit.variantId);
    setFlash((f) => ({ id: hit.variantId, n: (f?.n ?? 0) + 1 }));
  }

  function setQty(variantId: number, qty: number) {
    setCart((c) => c.map((x) => (x.variantId === variantId ? { ...x, qty } : x)));
  }

  /**
   * Desconto manual por linha -- mesma ideia do F6, so que escopo item (ex.:
   * uma peça com defeito leve, sem precisar descontar o carrinho inteiro).
   * `amount` é o EXTRA por cima da promoção; `priced` soma os dois
   * (lineDiscountWithExtra).
   */
  function setLineDiscount(variantId: number, amount: number) {
    setCart((c) =>
      c.map((x) => (x.variantId === variantId ? { ...x, manualDiscount: amount } : x)),
    );
  }

  function remove(variantId: number) {
    setCart((c) => {
      const i = c.findIndex((x) => x.variantId === variantId);
      const next = c.filter((x) => x.variantId !== variantId);
      // A selecao pula pra vizinha, pra Delete em sequencia continuar
      // funcionando sem voltar ao mouse.
      setSelectedId(next[Math.min(i, next.length - 1)]?.variantId ?? null);
      return next;
    });
  }

  /** `true` quando a venda ficou guardada: quem sai da tela depende disso. */
  async function holdCart(): Promise<boolean> {
    if (!cart.length) {
      toast.error("Inclua produtos para guardar a venda.");
      return false;
    }
    if (!activeStore) {
      toast.error("Selecione uma loja.");
      return false;
    }
    if (acaoEmCurso.current) return false;
    acaoEmCurso.current = true;
    try {
      await holdSaleFn({
        data: {
          storeId: activeStore,
          customerId: customer?.id ?? null,
          sellerId,
          notes,
          discount: headerDisc,
          payloadJson: JSON.stringify({
            cart,
            headerDisc,
            customerId: customer?.id ?? null,
            sellerId,
            notes,
            cpfNota,
          }),
        },
      });
      const sellerMantido = sellerId;
      novaVenda();
      setSellerId(sellerMantido);
      toast.success("Venda guardada. Recupere quando o cliente voltar.");
      void qc.invalidateQueries({ queryKey: ["held"] });
      searchRef.current?.focus();
      return true;
    } catch (err) {
      toast.error(mensagemDeErro(err, "Não foi possível guardar a venda."));
      return false;
    } finally {
      acaoEmCurso.current = false;
    }
  }

  async function resumeHeld(id: number) {
    if (cart.length) {
      toast.error("Guarde ou cancele a venda atual antes de recuperar outra.");
      return;
    }
    try {
      const row = await resumeHeldFn({ data: { id, storeId: activeStore } });
      const payload = JSON.parse(row.payloadJson) as {
        cart?: Line[];
        headerDisc?: number;
        notes?: string;
        cpfNota?: string;
      };
      const guardado = Array.isArray(payload.cart) ? payload.cart : [];
      // Preco e estoque de agora, nao os da hora em que foi guardada.
      const atual = new Map(row.current.map((c) => [c.variantId, c]));
      let mudaram = 0;
      let sairam = 0;
      const next = guardado.flatMap((l) => {
        const c = atual.get(l.variantId);
        if (!c) {
          sairam++;
          return [];
        }
        if (Math.abs(c.price - l.price) > 0.004 || Math.abs(c.listPrice - l.listPrice) > 0.004)
          mudaram++;
        return [{ ...l, price: c.price, listPrice: c.listPrice, stock: c.stock }];
      });
      const nome = held.data?.items.find((h) => h.id === id)?.customerName ?? null;
      setCart(next);
      setSelectedId(next[next.length - 1]?.variantId ?? null);
      setHeaderDisc(row.discount || payload.headerDisc || 0);
      setCustomer(row.customerId ? { id: row.customerId, name: nome ?? "Cliente" } : null);
      setSellerId(row.sellerId ?? sellerId);
      setNotes(row.notes || payload.notes || "");
      setCpfNota(payload.cpfNota || "");
      setDocDispensado(Boolean(row.customerId || payload.cpfNota));
      setHeldOpen(false);
      const avisos = [
        mudaram
          ? `${mudaram} ${mudaram === 1 ? "item mudou" : "itens mudaram"} de preço desde que a venda foi guardada`
          : null,
        sairam
          ? `${sairam} ${sairam === 1 ? "item saiu" : "itens saíram"} do catálogo e ${sairam === 1 ? "foi removido" : "foram removidos"}`
          : null,
      ].filter(Boolean);
      if (avisos.length) toast.warning(`Venda recuperada. ${avisos.join("; ")}. Confira o total.`);
      else toast.success("Venda recuperada.");
      void qc.invalidateQueries({ queryKey: ["held"] });
    } catch (err) {
      toast.error(mensagemDeErro(err, "Não foi possível recuperar a venda."));
    }
  }

  /** Descartar venda guardada — mesmo aviso de erro nas duas telas. */
  async function discardHeld(id: number) {
    // Sem o runAction, uma recusa do servidor nao dizia nada: o
    // "Descartar?" sumia e a venda continuava na lista.
    await runAction(() => discardHeldFn({ data: { id } }), {
      erro: "Não foi possível descartar a venda guardada.",
    });
    void qc.invalidateQueries({ queryKey: ["held"] });
  }

  async function finish() {
    if (!register.data?.register) {
      toast.error("Abra o caixa da loja para finalizar a venda.");
      return;
    }
    if (!cart.length) {
      toast.error("Inclua produtos na venda.");
      return;
    }
    if (!activeStore) {
      toast.error("Selecione uma loja.");
      return;
    }
    /*
      `l.stock` e so a foto tirada quando o item entrou no carrinho (linha
      146) -- o servidor que decide de verdade, com o estoque atual, no
      `checkoutFn` la embaixo. Mas sem checar aqui tambem, o operador so
      descobria isso DEPOIS de escolher forma de pagamento, bandeira,
      cliente da venda -- tudo pra, no ultimo clique, levar um "Estoque
      insuficiente" generico e ter que voltar pro carrinho pra entender
      qual item. O carrinho ja mostra o aviso ("estoque N") por item, mas
      so como texto -- nada impedia o operador de aumentar a quantidade
      mesmo assim. Pego aqui, antes do CPF e do pagamento, pra apontar o
      item certo direto, sem passar pelos dois dialogos primeiro.

      So quando `allow_negative_stock` estiver DESLIGADO -- com ele ligado
      (configuracoes.tsx, "Permitir estoque negativo") o `checkoutFn` deixa
      passar de proposito, e bloquear aqui travaria uma venda que o
      servidor aceitaria.
    */
    const settingsRow = (settings.data?.settings ?? {}) as Record<string, unknown>;
    const allowNegativeStock = Boolean(settingsRow.allow_negative_stock);
    const semEstoque = !allowNegativeStock && cart.find((l) => l.qty > l.stock);
    if (semEstoque) {
      toast.error(
        `Estoque insuficiente: ${semEstoque.label} (${
          semEstoque.stock <= 0 ? "sem estoque" : `disponível ${semEstoque.stock}`
        }).`,
      );
      return;
    }
    // CPF/CNPJ na nota e obrigatorio -- mas "obrigatorio" aqui e o operador
    // RESOLVER a pergunta, nao necessariamente digitar um documento: a lei
    // nao deixa a loja recusar a venda so porque o cliente nao quer informar
    // CPF. `docDispensado` e marcado quando o operador pergunta e o cliente
    // diz que nao quer (dialogo de cliente, botao "Nao informar") -- conta
    // como resolvido, igual a ter um CPF ou um cliente vinculado.
    //
    // Sem toast de erro aqui nem no pagamento vazio, logo abaixo: o dialogo que
    // abre JA e a pergunta. Dois avisos vermelhos em toda venda normal ensinam
    // o operador a ignorar o vermelho que importa.
    if (!cpfNota && !customer && !docDispensado) {
      setCustOpen(true);
      return;
    }
    /*
      Se o operador ABRIU o pagamento, o que ele digitou manda -- nada aqui
      pode "consertar" sozinho o que nao entendeu.

      Antes, o valor passava por num(), que devolve 0 pro que nao consegue
      ler. Como "50,00" (o jeito que se digita no balcao) vira 0, o pagamento
      era descartado por ser zero, a lista ficava vazia e o codigo caia num
      caminho que registrava a venda inteira em DINHEIRO sem perguntar nada.
      O operador escolhia credito e a venda era gravada como especie: o
      caixa passava a esperar um dinheiro que nunca entrou na gaveta, e a
      diferenca aparecia no fechamento como se fosse falta dele.

      Agora valor ilegivel e ERRO na cara do operador, e NINGUEM informar
      pagamento tambem e erro -- forma de pagamento e obrigatoria, sem
      atalho de "virou dinheiro sozinho" (decisao do dono da loja).
    */
    const pays: {
      method: PaymentMethod;
      amount: number;
      received: number;
      installments: number;
      brand: string;
      nsu: string;
    }[] = [];
    for (const p of payments) {
      if (!p.amount.trim()) continue;
      const amount = parseMoneyInput(p.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        setPayOpen(true);
        toast.error(`Valor inválido em ${PAYMENT_LABELS[p.method]}: "${p.amount}".`);
        return;
      }
      const recebidoTexto = p.received.trim();
      const received = recebidoTexto ? parseMoneyInput(recebidoTexto) : amount;
      if (!Number.isFinite(received)) {
        setPayOpen(true);
        toast.error(`Valor recebido inválido: "${p.received}".`);
        return;
      }
      pays.push({
        method: p.method,
        amount,
        received,
        installments: p.installments,
        brand: p.brand,
        nsu: p.nsu,
      });
    }
    if (pays.length === 0) {
      /*
        openPay(), nao setPayOpen(true) puro: os OUTROS retornos deste
        bloco (valor/recebido invalido, pagamento incompleto) preservam o
        que o operador ja digitou de proposito -- auto-preencher ali
        apagaria o erro que ele precisa corrigir. Mas aqui NADA foi
        digitado ainda (nenhuma forma de pagamento com valor), e e
        justamente o caso que openPay() resolve: F8/"Informar" sempre
        abrem com Dinheiro ja no valor exato da venda. Um F10 por reflexo
        sem nunca ter aberto o pagamento caia num formulario vazio em vez
        dessa mesma conveniencia.
      */
      openPay();
      return;
    }
    if (pays.reduce((a, p) => a + p.amount, 0) + 0.05 < total) {
      setPayOpen(true);
      toast.error(
        `Pagamento incompleto: faltam ${formatBRL(total - pays.reduce((a, p) => a + p.amount, 0))}.`,
      );
      return;
    }
    const aMais = pays.reduce((a, p) => a + p.amount, 0) - total;
    if (aMais > 0.05) {
      setPayOpen(true);
      toast.error(
        `Pagamento passa do total em ${formatBRL(aMais)}. Se o cliente deu uma nota maior, informe em "Valor recebido".`,
      );
      return;
    }
    if (acaoEmCurso.current) return;
    acaoEmCurso.current = true;
    setBusy(true);
    checkoutKey.current ??= crypto.randomUUID();
    try {
      const res = await checkoutFn({
        data: {
          storeId: activeStore,
          customerId: customer?.id ?? null,
          sellerId,
          notes,
          cpfNaNota: cpfNota || undefined,
          discount,
          items: priced.map((l) => ({
            variantId: l.variantId,
            quantity: l.qty,
            unitPrice: l.sellPrice,
            discount: l.lineDiscount,
          })),
          payments: pays,
          idempotencyKey: checkoutKey.current,
        },
      });
      setLastSale(res);
      setReceiptOpen(true);
      nfceDaVenda.current = res.id;
      if (res.nfce) {
        setNfce({ fase: "emitindo" });
        void emitirNota(res.id);
      } else {
        setNfce(null);
      }
      const sellerMantido = sellerId;
      novaVenda();
      setSellerId(sellerMantido);
      setPayOpen(false);
      toast.success(
        res.commission
          ? `Venda nº ${res.number} concluída · ${formatBRL(res.total)} · comissão ${formatBRL(res.commission.amount)}${res.commission.net != null && res.commission.net !== res.commission.amount ? ` · líquido ${formatBRL(res.commission.net)}` : ""}${res.commission.bonusNote ? ` · ${res.commission.bonusNote}` : ""}`
          : `Venda nº ${res.number} concluída · ${formatBRL(res.total)}`,
      );
      void qc.invalidateQueries({ queryKey: ["register"] });
      searchRef.current?.focus();
    } catch (err) {
      toast.error(mensagemDeErro(err, "Não foi possível finalizar a venda."));
    } finally {
      acaoEmCurso.current = false;
      setBusy(false);
    }
  }

  function aplicarStatusNota(
    saleId: number,
    s: {
      status: string;
      numero: string | null;
      danfeUrl: string | null;
      error: string | null;
      env: string;
    },
  ) {
    if (nfceDaVenda.current !== saleId) return;
    if (s.status.startsWith("erro")) {
      setNfce({ fase: "erro", mensagens: [s.error ?? "A SEFAZ recusou a nota."] });
      toast.error(`NFC-e recusada: ${s.error ?? "veja o comprovante."}`);
      return;
    }
    setNfce({
      fase: "ok",
      status: s.status,
      numero: s.numero,
      danfeUrl: s.danfeUrl,
      teste: s.env === "homologacao",
    });
  }

  /** Fora do checkout de proposito: a venda ja esta gravada, a nota nao a segura. */
  async function emitirNota(saleId: number) {
    try {
      const r = await emitNfceAfterCheckoutFn({ data: { saleId } });
      if (nfceDaVenda.current !== saleId) return;
      if (r.skipped) {
        setNfce(null);
        return;
      }
      if (!r.ok) {
        setNfce({ fase: "erro", mensagens: r.errors });
        toast.error(`NFC-e não emitida: ${r.errors[0] ?? "erro desconhecido"}`);
        return;
      }
      aplicarStatusNota(saleId, r);
    } catch (e) {
      if (nfceDaVenda.current !== saleId) return;
      const msg = mensagemDeErro(e, "Falha ao emitir a nota fiscal.");
      setNfce({ fase: "erro", mensagens: [msg] });
      toast.error(`NFC-e não emitida: ${msg}`);
    }
  }

  async function consultarNota() {
    const saleId = nfceDaVenda.current;
    if (saleId == null || nfceConsultando) return;
    setNfceConsultando(true);
    try {
      aplicarStatusNota(saleId, await refreshNfceStatusFn({ data: { saleId } }));
    } catch (e) {
      toast.error(mensagemDeErro(e, "Não foi possível consultar a nota."));
    } finally {
      setNfceConsultando(false);
    }
  }

  async function abrirCaixa() {
    if (openingCaixa) return;
    const valor = openAmt.trim() ? parseMoneyInput(openAmt) : 0;
    if (!Number.isFinite(valor) || valor < 0) {
      toast.error(`Fundo inicial inválido: "${openAmt}".`);
      return;
    }
    setOpeningCaixa(true);
    try {
      await openRegisterFn({ data: { storeId: activeStore, amount: valor } });
      toast.success("Caixa aberto. Pode vender.");
      void qc.invalidateQueries({ queryKey: ["register"] });
      searchRef.current?.focus();
    } catch (e) {
      toast.error(mensagemDeErro(e, "Não foi possível abrir o caixa."));
    } finally {
      setOpeningCaixa(false);
    }
  }

  return {
    activeStore,
    searchRef,
    online,
    tenant,

    cart,
    priced,
    selectedId,
    setSelectedId,
    flash,
    setQty,
    setLineDiscount,
    remove,
    add,

    customer,
    setCustomer,
    cpfNota,
    setCpfNota,
    docDispensado,
    setDocDispensado,

    sellers,
    sellerId,
    setSellerId,

    notes,
    setNotes,

    summary,
    subtotal,
    total,
    discount,
    headerDisc,
    setHeaderDisc,
    headerBase,
    operatorPctWithHeader,
    operatorPctWithLine,

    payments,
    setPayments,
    pay,
    payOpen,
    setPayOpen,
    openPay,

    custOpen,
    setCustOpen,
    discOpen,
    setDiscOpen,

    held,
    heldOpen,
    setHeldOpen,
    holdCart,
    resumeHeld,
    discardHeld,
    loadMoreHeld,

    busy,
    novaVenda,
    cancelarVenda,
    finish,

    registerOpen,
    openAmt,
    setOpenAmt,
    openingCaixa,
    abrirCaixa,

    lastSale,
    receiptOpen,
    setReceiptOpen,
    settings,

    nfce,
    nfceConsultando,
    consultarNota,

    comm,
    commissionHints,
    commissionPerLine,
    commissionSummary,
    commissionNote,

    tenantDiscountLimit: tenant.data?.discountLimit ?? 0,
  };
}
