import { createFileRoute, useBlocker } from "@tanstack/react-router";
import { LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { CartTable } from "@/components/pdv/cart-table";
import { CustomerDialog } from "@/components/pdv/customer-dialog";
import { DiscountDialog } from "@/components/pdv/discount-dialog";
import { HeldSalesDialog } from "@/components/pdv/held-sales-dialog";
import { LeaveSaleDialog } from "@/components/pdv/leave-sale-dialog";
import { NfceStatus } from "@/components/pdv/nfce-status";
import { PaymentDialog } from "@/components/pdv/payment-dialog";
import { PdvAccessGate } from "@/components/pdv/pdv-access-gate";
import { ProductSearch } from "@/components/pdv/product-search";
import { SaleBar } from "@/components/pdv/sale-bar";
import { SalePanel } from "@/components/pdv/sale-panel";
import { receiptCompany } from "@/components/pdv/sale-model";
import { usePdvSale } from "@/components/pdv/use-pdv-sale";
import { Receipt } from "@/components/receipt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { pageTitle } from "@/lib/constants";
import { formatBRL } from "@/lib/format";

export const Route = createFileRoute("/app/pdv")({
  head: () => ({ meta: [{ title: pageTitle("PDV") }] }),
  component: PdvPage,
});

function PdvPage() {
  return (
    <PdvAccessGate>
      <PdvScreen />
    </PdvAccessGate>
  );
}

function PdvScreen() {
  const pdv = usePdvSale();
  const {
    activeStore,
    searchRef,
    online,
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
    total,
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
    commissionPerLine,
    commissionSummary,
    commissionNote,
    tenantDiscountLimit,
  } = pdv;

  /*
    Linha do dialogo de desconto por item. Continua setada ao FECHAR (o
    aberto/fechado e estado separado): o dialogo anima a saida ainda com o
    item na tela, em vez de piscar "Desconto no item" e R$ 0,00.
  */
  const [lineDiscountFor, setLineDiscountFor] = useState<number | null>(null);
  const [lineDiscountOpen, setLineDiscountOpen] = useState(false);
  const lineDiscountTarget = priced.find((l) => l.variantId === lineDiscountFor) ?? null;

  /*
    O cupom so existe com a tela aberta: sair no meio da venda apagava tudo sem
    avisar. Vale pra qualquer saida -- Voltar, aviso do sino, voltar do
    navegador. Fechar ou recarregar a janela tambem pergunta, com o texto do
    proprio navegador (o F5 fica entre o F4 e o F6).
  */
  const temVenda = cart.length > 0;
  const [guardando, setGuardando] = useState(false);
  const saida = useBlocker({
    shouldBlockFn: ({ next }) => temVenda && next.pathname !== "/app/pdv",
    enableBeforeUnload: () => temVenda,
    withResolver: true,
  });
  const saindo = saida.status === "blocked";
  useEffect(() => {
    // Finalizar seguido de Voltar: a venda terminou com a pergunta na tela, e
    // nao ha mais o que perder. Fica no comprovante.
    if (saida.status === "blocked" && !temVenda && !guardando) saida.reset();
  }, [saida, temVenda, guardando]);

  async function guardarESair() {
    setGuardando(true);
    if (await holdCart()) saida.proceed?.();
    else setGuardando(false);
  }

  /*
    Fechou o ultimo dialogo: foco volta pra busca, pronto pro proximo bipe.
    O Radix devolve o foco ao botao que ABRIU o dialogo (DialogTrigger), e
    aqui eles abrem por atalho (F4/F6/F8/%) ou por botao comum -- sem
    trigger, o foco caia no <body> e o proximo codigo lido pelo leitor de
    barras se perdia. So no desktop: no tablet, focar a busca abriria o
    teclado da tela a cada dialogo fechado.
  */
  const algumDialogo =
    custOpen ||
    discOpen ||
    lineDiscountOpen ||
    payOpen ||
    heldOpen ||
    saindo ||
    (receiptOpen && lastSale != null);
  const tinhaDialogo = useRef(false);
  useEffect(() => {
    if (tinhaDialogo.current && !algumDialogo) searchRef.current?.focus();
    tinhaDialogo.current = algumDialogo;
  }, [algumDialogo, searchRef]);

  /** Teclas com a busca vazia: o cupom responde ao teclado. */
  function onCartKey(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (!cart.length) return;
    const i = Math.max(
      0,
      cart.findIndex((l) => l.variantId === selectedId),
    );
    const sel = cart[i];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const j = e.key === "ArrowDown" ? Math.min(cart.length - 1, i + 1) : Math.max(0, i - 1);
      setSelectedId(cart[j]!.variantId);
    } else if ((e.key === "+" || e.key === "=") && sel) {
      e.preventDefault();
      setQty(sel.variantId, sel.qty + 1);
    } else if (e.key === "-" && sel) {
      e.preventDefault();
      setQty(sel.variantId, Math.max(1, sel.qty - 1));
    } else if (e.key === "Delete" && sel) {
      e.preventDefault();
      remove(sel.variantId);
    } else if (e.key === "%" && sel) {
      e.preventDefault();
      setLineDiscountFor(sel.variantId);
      setLineDiscountOpen(true);
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Escape continua passando (fecha o que estiver aberto), mas os atalhos
      // de acao ficam suspensos enquanto houver dialogo aberto. Sem isto o
      // handler escuta no window inteiro e dispara POR TRAS do modal: um F10
      // por reflexo FINALIZAVA a venda com o pedido de CPF aberto.
      //
      // `[role="alertdialog"]` sem `[data-state="open"]` de proposito: e o
      // "Cancelar venda?" do SalePanel (sale-panel.tsx), um <div> condicional
      // que so existe no DOM enquanto a confirmacao esta mesmo aberta (ao
      // contrario de um Dialog/AlertDialog do Radix, que fica montado e so
      // troca `data-state`). Sem isto, F10 continuava funcionando por baixo
      // da pergunta "Cancelar esta venda?" -- um reflexo finalizava a venda
      // que o operador estava no meio de desistir.
      const dialogoAberto =
        document.querySelector('[role="dialog"][data-state="open"]') !== null ||
        document.querySelector('[role="alertdialog"]') !== null;
      if (dialogoAberto && e.key !== "Escape") return;
      // Tecla segurada repete a cada ~30ms: F10 um pouco mais longo
      // finalizava a mesma venda varias vezes antes da primeira voltar.
      if (e.repeat && /^F\d{1,2}$/.test(e.key)) {
        e.preventDefault();
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "F4") {
        e.preventDefault();
        setCustOpen(true);
      } else if (e.key === "F6") {
        e.preventDefault();
        if (cart.length) setDiscOpen(true);
      } else if (e.key === "F8") {
        e.preventDefault();
        openPay();
      } else if (e.key === "F9") {
        e.preventDefault();
        void holdCart();
      } else if (e.key === "F10") {
        e.preventDefault();
        void finish();
      } else if (e.key === "Escape") {
        setPayOpen(false);
        setCustOpen(false);
        setReceiptOpen(false);
        setHeldOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="pdv-stage">
      <section className="pdv-main" aria-label="Produtos da venda">
        <SaleBar
          itemCount={cart.length}
          registerOpen={activeStore ? registerOpen : null}
          online={online}
          lastSale={lastSale ? { number: lastSale.number, total: lastSale.total } : null}
          onLastSale={() => setReceiptOpen(true)}
        />

        {registerOpen === false && activeStore ? (
          <form
            className="pdv-register-closed"
            onSubmit={(e) => {
              e.preventDefault();
              void abrirCaixa();
            }}
          >
            <LockKeyhole className="size-5 shrink-0 text-warning" />
            {/* min-w-40: sem largura minima o texto parte de 0px e o flex-wrap
                nunca desce o campo/botao -- no celular sobrava ~44px de coluna,
                uma palavra por linha. */}
            <div className="min-w-40 flex-1">
              <p className="text-sm font-medium">Caixa fechado</p>
              <p className="text-xs text-muted-foreground">
                Abra o caixa para registrar vendas nesta loja.
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Fundo inicial</span>
              <span className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
                  R$
                </span>
                <Input
                  className="h-9 w-32 rounded-md pl-9 tabular"
                  inputMode="decimal"
                  placeholder="0,00"
                  value={openAmt}
                  onChange={(e) => setOpenAmt(e.target.value)}
                />
              </span>
            </label>
            <Button type="submit" className="h-9 rounded-md" disabled={openingCaixa}>
              {openingCaixa ? "Abrindo…" : "Abrir caixa"}
            </Button>
          </form>
        ) : null}

        <ProductSearch
          ref={searchRef}
          storeId={activeStore}
          onPick={add}
          onEmptyKeyDown={onCartKey}
        />

        <CartTable
          lines={priced}
          commission={commissionPerLine}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onQty={setQty}
          onRemove={remove}
          flash={flash}
          onLineDiscount={(id) => {
            setLineDiscountFor(id);
            setLineDiscountOpen(true);
          }}
        />

        <p className="pdv-keys" aria-hidden>
          Busca vazia: <kbd>↑</kbd>
          <kbd>↓</kbd> escolhe o item · <kbd>+</kbd>
          <kbd>−</kbd> quantidade · <kbd>%</kbd> desconto no item · <kbd>Del</kbd> remove
        </p>
      </section>

      <SalePanel
        summary={summary}
        customerName={customer?.name ?? null}
        customerDoc={cpfNota}
        askDoc={cart.length > 0 && !cpfNota && !customer && !docDispensado}
        onCustomer={() => setCustOpen(true)}
        sellers={sellers.data ?? []}
        sellerId={sellerId}
        onSeller={setSellerId}
        payments={payments}
        pay={pay}
        onPay={openPay}
        onDiscount={() => setDiscOpen(true)}
        onClearDiscount={() => setHeaderDisc(0)}
        commission={commissionSummary}
        notes={notes}
        onNotes={setNotes}
        heldCount={held.data?.total ?? 0}
        onHold={() => void holdCart()}
        onHeld={() => setHeldOpen(true)}
        onCancel={cancelarVenda}
        onFinish={() => void finish()}
        busy={busy}
        registerOpen={registerOpen === true}
      />

      <HeldSalesDialog
        open={heldOpen}
        onOpenChange={setHeldOpen}
        held={held.data?.items ?? []}
        total={held.data?.total ?? 0}
        onLoadMore={loadMoreHeld}
        onResume={(id) => void resumeHeld(id)}
        onDiscard={discardHeld}
      />

      <LeaveSaleDialog
        open={saindo}
        lines={summary.lines}
        total={total}
        busy={busy || guardando}
        onStay={() => saida.reset?.()}
        onDiscard={() => saida.proceed?.()}
        onHold={() => void guardarESair()}
      />

      <CustomerDialog
        open={custOpen}
        onOpenChange={setCustOpen}
        cpf={cpfNota}
        onCpf={setCpfNota}
        customerId={customer?.id ?? null}
        onCustomer={(c) => setCustomer(c ? { id: c.id, name: c.name } : null)}
        onSkip={() => {
          setCpfNota("");
          setCustomer(null);
          setDocDispensado(true);
          setCustOpen(false);
        }}
      />

      <DiscountDialog
        open={discOpen}
        onOpenChange={setDiscOpen}
        subtotal={headerBase}
        limitPct={tenantDiscountLimit}
        operatorPct={operatorPctWithHeader}
        onApply={setHeaderDisc}
      />

      <DiscountDialog
        open={lineDiscountOpen}
        onOpenChange={setLineDiscountOpen}
        subtotal={
          lineDiscountTarget
            ? lineDiscountTarget.sellPrice * lineDiscountTarget.qty -
              lineDiscountTarget.promoDiscount
            : 0
        }
        limitPct={tenantDiscountLimit}
        operatorPct={(v) => (lineDiscountFor != null ? operatorPctWithLine(lineDiscountFor, v) : 0)}
        title={lineDiscountTarget ? `Desconto em ${lineDiscountTarget.label}` : "Desconto no item"}
        note={
          lineDiscountTarget?.promoDiscount
            ? `Já com ${lineDiscountTarget.promoName ?? "promoção"} (− ${formatBRL(lineDiscountTarget.promoDiscount)}); este desconto é a mais.`
            : undefined
        }
        totalLabel="Novo total do item"
        initialValue={lineDiscountTarget?.manualDiscount ?? 0}
        onApply={(value) => {
          if (lineDiscountFor != null) setLineDiscount(lineDiscountFor, value);
        }}
        onRemove={() => {
          if (lineDiscountFor != null) setLineDiscount(lineDiscountFor, 0);
        }}
      />

      <PaymentDialog
        open={payOpen}
        onOpenChange={setPayOpen}
        total={total}
        payments={payments}
        onPayments={setPayments}
        pay={pay}
        hasCustomer={Boolean(customer || cpfNota)}
        commissionNote={commissionNote}
        busy={busy}
        onConfirm={() => void finish()}
      />

      <Dialog open={receiptOpen && lastSale != null} onOpenChange={setReceiptOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Venda nº {lastSale?.number} concluída</DialogTitle>
          </DialogHeader>
          {nfce ? (
            <NfceStatus
              state={nfce}
              onRefresh={() => void consultarNota()}
              refreshing={nfceConsultando}
            />
          ) : null}
          {lastSale ? (
            <Receipt
              data={lastSale}
              company={receiptCompany(settings.data, lastSale)}
              onClose={() => setReceiptOpen(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
