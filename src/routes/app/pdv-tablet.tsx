import { createFileRoute } from "@tanstack/react-router";
import { LockKeyhole, Maximize2 } from "lucide-react";
import { useState } from "react";
import { CustomerDialog } from "@/components/pdv/customer-dialog";
import { DiscountDialog } from "@/components/pdv/discount-dialog";
import { HeldSalesDialog } from "@/components/pdv/held-sales-dialog";
import { NfceStatus } from "@/components/pdv/nfce-status";
import { PaymentDialog } from "@/components/pdv/payment-dialog";
import { PdvAccessGate } from "@/components/pdv/pdv-access-gate";
import { ProductSearch } from "@/components/pdv/product-search";
import { SaleBar } from "@/components/pdv/sale-bar";
import { receiptCompany } from "@/components/pdv/sale-model";
import { usePdvSale } from "@/components/pdv/use-pdv-sale";
import { TouchCartTable } from "@/components/pdv-tablet/touch-cart-table";
import { TouchSalePanel } from "@/components/pdv-tablet/touch-sale-panel";
import { Receipt } from "@/components/receipt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { pageTitle } from "@/lib/constants";
import { formatBRL } from "@/lib/format";
import { signOut } from "@/lib/auth/client";
import { useFullscreen } from "@/hooks/use-fullscreen";
import "@/styles/pdv-tablet.css";

// Path comeca com "/app/pdv" de proposito: `app-shell.tsx` trata qualquer
// rota com esse prefixo como tela de PDV (sidebar escondida, sem padding).
// "/app/pdv-tablet" especificamente tambem perde a barra do topo inteira
// (isPdvTablet em app-shell.tsx) -- kiosk de balcao, sem troca de loja pela
// tela. "Sair" continua existindo (SaleBar.onSignOut), so que reduzido a um
// botao discreto em vez do menu do usuario completo.
export const Route = createFileRoute("/app/pdv-tablet")({
  head: () => ({ meta: [{ title: pageTitle("PDV Tablet") }] }),
  component: PdvTabletPage,
});

function PdvTabletPage() {
  return (
    <PdvAccessGate>
      <PdvTabletScreen />
    </PdvAccessGate>
  );
}

function PdvTabletScreen() {
  const { isFullscreen, enter: enterFullscreen } = useFullscreen();
  function handleSignOut() {
    if (!window.confirm("Sair da conta neste tablet?")) return;
    void signOut();
  }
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

  return (
    <div className="pdvt-stage" onPointerDownCapture={isFullscreen ? undefined : enterFullscreen}>
      {isFullscreen ? null : (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="pdvt-fullscreen-btn"
          onClick={enterFullscreen}
          aria-label="Tela cheia"
          title="Tela cheia"
        >
          <Maximize2 className="size-4" />
        </Button>
      )}
      <section className="pdvt-main" aria-label="Produtos da venda">
        <SaleBar
          itemCount={cart.length}
          registerOpen={activeStore ? registerOpen : null}
          online={online}
          lastSale={lastSale ? { number: lastSale.number, total: lastSale.total } : null}
          onLastSale={() => setReceiptOpen(true)}
          onSignOut={handleSignOut}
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
            <div className="min-w-40 flex-1">
              <p className="text-base font-medium">Caixa fechado</p>
              <p className="text-sm text-muted-foreground">Abra o caixa para registrar vendas nesta loja.</p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Fundo inicial</span>
              <span className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
                  R$
                </span>
                <Input
                  className="h-12 w-36 rounded-sm pl-9 text-base tabular"
                  inputMode="decimal"
                  placeholder="0,00"
                  value={openAmt}
                  onChange={(e) => setOpenAmt(e.target.value)}
                />
              </span>
            </label>
            <Button type="submit" className="h-12 rounded-sm px-5 text-base" disabled={openingCaixa}>
              {openingCaixa ? "Abrindo…" : "Abrir caixa"}
            </Button>
          </form>
        ) : null}

        <ProductSearch ref={searchRef} storeId={activeStore} onPick={add} />

        <TouchCartTable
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
      </section>

      <TouchSalePanel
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
            ? lineDiscountTarget.sellPrice * lineDiscountTarget.qty - lineDiscountTarget.promoDiscount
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
            <NfceStatus state={nfce} onRefresh={() => void consultarNota()} refreshing={nfceConsultando} />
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
