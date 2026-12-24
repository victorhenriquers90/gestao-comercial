import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ShoppingBag } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, statusBadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import { CashClosedNotice } from "@/components/cash-closed-notice";
import { Receipt, type ReceiptCompany, type ReceiptData } from "@/components/receipt";
import { TaxBreakdown } from "@/components/tax-breakdown";
import { clickableRow, ConfirmBar, DataTable, EmptyState, KpiCard, PageHeader, Pager, PageSkeleton, PanelSkeleton, QueryError, Td, Th, toggleSort, type SortState } from "@/components/shared";
import { DateRangeField, SearchField, Toolbar } from "@/components/toolbar";
import { useDebounced } from "@/hooks/use-debounced";
import { useSearchId } from "@/hooks/use-search-id";
import { useSelection } from "@/hooks/use-selection";
import { SALE_STATUS_LABELS, ACCOUNT_STATUS_LABELS, NFCE_STATUS_LABELS, pageTitle } from "@/lib/constants";
import { formatBRL, formatDateTime, formatDoc, formatPct } from "@/lib/format";
import { can } from "@/lib/permissions";
import { parseTaxBreakdown } from "@/lib/tax";
import { cancelSaleFn, getSaleFn, listSalesFn } from "@/lib/server/commerce";
import { getSettingsFn, getTenantFn } from "@/lib/server/session";
import { cancelNfceFn, emitNfceFn, nfceStatusFn, refreshNfceStatusFn } from "@/lib/server/nfce";
import {
  CANCEL_REASON_MIN,
  NFCE_CANCEL_WINDOW_MINUTES,
  cancelWindow,
} from "@/lib/nfce-cancel";
import { mensagemDeErro } from "@/lib/run-action";
import { num } from "@/lib/utils";

export const Route = createFileRoute("/app/vendas")({
  head: () => ({ meta: [{ title: pageTitle("Vendas") }] }),
  component: VendasPage,
});

const PAGE_SIZE = 100;

function VendasPage() {
  const storeId = useSelection((s) => s.storeId);
  const qc = useQueryClient();
  const searchId = useSearchId();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [sort, setSort] = useState<SortState<"number" | "date" | "customer" | "total" | "status">>({
    key: "date",
    dir: "desc",
  });
  function onSort(key: typeof sort.key) {
    setSort((s) => toggleSort(s, key));
    setPage(0);
  }
  const [openId, setOpenId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  // Mesmo padrão de Clientes/Fornecedores/Produtos (item 139): erro inline
  // no lugar de toast pra um campo vazio -- aqui substitui o
  // `toast.error("Informe o motivo.")` que existia antes.
  const [reasonError, setReasonError] = useState<string | null>(null);
  function validateReason(value: string) {
    const ok = value.trim().length > 0;
    setReasonError(ok ? null : "Campo obrigatório.");
    return ok;
  }
  useEffect(() => {
    // Sem isto, o motivo digitado pra uma venda ficava preso ao abrir outra
    // -- nunca era limpo ao trocar de `openId`.
    setReason("");
    setReasonError(null);
  }, [openId]);
  // Guarda o id da venda, não só um boolean (mesmo padrão de confirmReceive
  // em compras.tsx): se o Dialog de detalhe fechar sozinho (Esc, clique fora)
  // enquanto o confirm ainda está aberto por cima, `openId` já virou null e um
  // boolean preso a ele perderia a referência da venda a cancelar.
  const [confirmCancel, setConfirmCancel] = useState<number | null>(null);

  // keepPreviousData: sem ele cada letra digitada derrubava a pagina inteira
  // para o esqueleto e o campo de busca perdia o foco.
  const termo = useDebounced(q.trim(), 250);
  const list = useQuery({
    queryKey: ["sales", storeId, termo, from, to, page, sort],
    queryFn: () =>
      listSalesFn({
        data: {
          storeId: storeId ?? undefined,
          q: termo || undefined,
          from: from || undefined,
          to: to || undefined,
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
  const paginaVazia = !list.isPlaceholderData && list.data != null && items.length === 0 && page > 0;
  useEffect(() => {
    if (paginaVazia) setPage(0);
  }, [paginaVazia]);
  const detail = useQuery({
    queryKey: ["sale", openId],
    queryFn: () => getSaleFn({ data: { id: openId! } }),
    enabled: openId != null,
    // O detalhe diz se o caixa da loja esta aberto. Com o cache padrao (20s),
    // quem ia abrir o caixa e voltava ainda lia "fechado".
    staleTime: 0,
  });
  const gaveta = detail.data?.cashRefund;
  const caixaFechado = gaveta != null && !gaveta.registerOpen && gaveta.inSale > 0.009;
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });
  const nfceStatus = useQuery({ queryKey: ["nfce-status"], queryFn: () => nfceStatusFn() });
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  // "Emitir NFC-e" exige sales.write; "Cancelar venda"/"Cancelar nota
  // fiscal" exigem pdv.cancel -- vendedor/caixa/financeiro tem sales.read
  // (chegam no detalhe da venda) mas nenhum dos tres tem sales.write nem
  // pdv.cancel. So admin/gerente tem as duas.
  const podeEmitirNota = tenant.data ? can(tenant.data.role, "sales.write") : false;
  const podeCancelar = tenant.data ? can(tenant.data.role, "pdv.cancel") : false;
  const [nfceBusy, setNfceBusy] = useState(false);
  const [justificativa, setJustificativa] = useState("");
  async function cancelarNota() {
    if (nfceBusy || !openId) return;
    setNfceBusy(true);
    try {
      const r = await cancelNfceFn({
        data: { saleId: openId, justificativa },
      });
      if (r.ok) {
        toast.success("Nota cancelada no SEFAZ.");
        setJustificativa("");
      } else {
        // Recusa do SEFAZ não é falha do sistema: o texto dele é a
        // informação mais útil que existe aqui, e some se virar
        // "erro ao cancelar".
        toast.error(r.erro ?? "O SEFAZ recusou o cancelamento.");
      }
      void qc.invalidateQueries({ queryKey: ["sale", openId] });
      void qc.invalidateQueries({ queryKey: ["notifications"] });
    } catch (e) {
      toast.error(mensagemDeErro(e, "Falha ao cancelar a nota."));
    } finally {
      setNfceBusy(false);
    }
  }

  const nfceEnabled = Boolean((settings.data?.settings as Record<string, unknown> | null)?.nfce_enabled);

  useEffect(() => {
    if (searchId) setOpenId(searchId);
  }, [searchId]);

  async function emitNfce() {
    if (openId == null) return;
    setNfceBusy(true);
    try {
      const res = await emitNfceFn({ data: { saleId: openId } });
      if (res.ok) toast.success("Nota fiscal enviada — processando na SEFAZ.");
      else res.errors.forEach((e) => toast.error(e));
      void qc.invalidateQueries({ queryKey: ["sale", openId] });
      void qc.invalidateQueries({ queryKey: ["sales"] });
    } catch (e) {
      toast.error(mensagemDeErro(e, "Falha ao emitir."));
    } finally {
      setNfceBusy(false);
    }
  }

  async function refreshNfce() {
    if (openId == null) return;
    setNfceBusy(true);
    try {
      const res = await refreshNfceStatusFn({ data: { saleId: openId } });
      if (res.error) toast.error(res.error);
      void qc.invalidateQueries({ queryKey: ["sale", openId] });
      void qc.invalidateQueries({ queryKey: ["sales"] });
    } catch (e) {
      toast.error(mensagemDeErro(e, "Falha ao consultar status."));
    } finally {
      setNfceBusy(false);
    }
  }

  if (list.isPending) return <PageSkeleton />;
  if (list.error) return <QueryError error={list.error} fallback="Erro ao carregar vendas." />;

  return (
    <div>
      <PageHeader
        title="Vendas"
        description={
          tenant.data && !can(tenant.data.role, "sales.store")
            ? "Histórico e comprovante das vendas que você registrou."
            : "Histórico, comprovante e cancelamento."
        }
      />
      {kpis ? (
        <div className="mb-5 kpi-grid">
          <KpiCard
            label={from || to ? "Faturamento do período" : "Faturamento total"}
            value={formatBRL(kpis.revenue)}
          />
          <KpiCard label="Vendas" value={String(kpis.salesCount)} />
          <KpiCard label="Ticket médio" value={formatBRL(kpis.avgTicket)} />
          <KpiCard
            label="Canceladas"
            value={String(kpis.cancelledCount)}
            tone={kpis.cancelledCount ? "warning" : "default"}
          />
        </div>
      ) : null}
      <Toolbar>
        <SearchField
          label="Buscar venda por número ou cliente"
          placeholder="Número ou cliente"
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(0);
          }}
        />
        <DateRangeField
          label="Período das vendas"
          from={from}
          to={to}
          onFrom={(v) => {
            setFrom(v);
            setPage(0);
          }}
          onTo={(v) => {
            setTo(v);
            setPage(0);
          }}
        />
      </Toolbar>
      {!items.length ? (
        <EmptyState
          icon={ShoppingBag}
          title="Nenhuma venda neste filtro"
          description="Ajuste o período ou registre a primeira venda no PDV."
          action={
            <Button asChild variant="outline">
              <Link to="/app/pdv">Abrir o PDV</Link>
            </Button>
          }
        />
      ) : (
        <div className={list.isPlaceholderData ? "opacity-60 transition-opacity" : undefined} aria-busy={list.isPlaceholderData}>
        <DataTable
          headers={
            <tr>
              <Th sortKey="number" sort={sort} onSort={onSort}>Nº</Th>
              <Th sortKey="date" sort={sort} onSort={onSort}>Data</Th>
              <Th sortKey="customer" sort={sort} onSort={onSort}>Cliente</Th>
              <Th>Documento</Th>
              <Th>Vendedor</Th>
              <Th className="col-num" sortKey="total" sort={sort} onSort={onSort}>Total</Th>
              <Th sortKey="status" sort={sort} onSort={onSort}>Status</Th>
            </tr>
          }
        >
          {(items as Record<string, unknown>[]).map((s) => (
            <tr
              key={String(s.id)}
              className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/50"
              {...clickableRow(() => setOpenId(num(s.id)))}
            >
              <Td className="tabular">{String(s.number)}</Td>
              <Td className="tabular">{formatDateTime(String(s.sold_at))}</Td>
              <Td>{String(s.customer_name ?? "—")}</Td>
              <Td className="tabular">{s.document ? formatDoc(String(s.document)) : "—"}</Td>
              <Td>{String(s.seller_name ?? "—")}</Td>
              <Td className="tabular col-num">{formatBRL(num(s.total))}</Td>
              <Td>
                <Badge variant={statusBadgeVariant(String(s.status))}>
                  {SALE_STATUS_LABELS[String(s.status)] ?? String(s.status)}
                </Badge>
              </Td>
            </tr>
          ))}
        </DataTable>
        <Pager page={page} pageSize={PAGE_SIZE} shown={items.length} total={total} onPage={setPage} />
        </div>
      )}

      <Dialog open={openId != null} onOpenChange={() => setOpenId(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Venda {detail.data ? `nº ${detail.data.sale.number}` : ""}</DialogTitle>
          </DialogHeader>
          {detail.isPending ? <PanelSkeleton rows={10} /> : null}
          {detail.isError ? <QueryError error={detail.error} fallback="Erro ao abrir a venda." /> : null}
          {detail.data ? (
            <div className="space-y-block text-sm">
              <Receipt
                data={saleToReceipt(detail.data)}
                company={receiptCompany(settings.data, detail.data.sale as Record<string, unknown>)}
              />
              {nfceEnabled && String(detail.data.sale.status) === "finalizada"
                ? (() => {
                    const st = detail.data.sale.nfce_status
                      ? String(detail.data.sale.nfce_status)
                      : null;
                    const env = detail.data.sale.nfce_env
                      ? String(detail.data.sale.nfce_env)
                      : null;
                    /* Uma nota de TESTE nao barra a nota que vale: sem isto,
                       toda venda usada pra testar ficaria para sempre sem
                       documento fiscal, com cara de que tem. O servidor
                       repete a checagem -- aqui e so o botao. */
                    const substituiTeste =
                      st != null &&
                      st !== "erro" &&
                      env === "homologacao" &&
                      nfceStatus.data?.env === "producao";
                    const podeEmitir = st == null || st === "erro" || substituiTeste;
                    const autorizada = st === "autorizado";
                    const janela = cancelWindow(
                      detail.data.sale.nfce_authorized_at
                        ? String(detail.data.sale.nfce_authorized_at)
                        : null,
                    );
                    const pendencia = detail.data.sale.nfce_pendencia
                      ? String(detail.data.sale.nfce_pendencia)
                      : null;
                    return (
                <div className="no-print rounded-lg border border-border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium">Nota fiscal (NFC-e)</p>
                    <div className="flex items-center gap-2">
                      {/* Nota de teste nao pode parecer nota. Ela grava status
                          'autorizado', chave, numero e DANFE iguais aos de uma real
                          -- so este selo diz que nada daquilo vale. */}
                      {detail.data.sale.nfce_env === "homologacao" ? (
                        <Badge variant="danger">Teste — sem valor fiscal</Badge>
                      ) : null}
                      {detail.data.sale.nfce_status ? (
                        <Badge variant={statusBadgeVariant(String(detail.data.sale.nfce_status))}>
                          {NFCE_STATUS_LABELS[String(detail.data.sale.nfce_status)] ?? String(detail.data.sale.nfce_status)}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  {detail.data.sale.nfce_error ? (
                    <p className="mt-1 text-xs text-destructive">{String(detail.data.sale.nfce_error)}</p>
                  ) : null}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {podeEmitir && podeEmitirNota ? (
                      <Button size="sm" disabled={nfceBusy || !nfceStatus.data?.available} onClick={() => void emitNfce()}>
                        {nfceBusy
                          ? "Emitindo…"
                          : substituiTeste
                            ? "Emitir nota real"
                            : "Emitir NFC-e"}
                      </Button>
                    ) : null}
                    {detail.data.sale.nfce_status === "processando_autorizacao" ? (
                      <Button size="sm" variant="outline" disabled={nfceBusy} onClick={() => void refreshNfce()}>
                        {nfceBusy ? "Consultando…" : "Atualizar status"}
                      </Button>
                    ) : null}
                    {detail.data.sale.nfce_danfe_url ? (
                      <Button size="sm" variant="outline" asChild>
                        <a href={String(detail.data.sale.nfce_danfe_url)} target="_blank" rel="noreferrer">
                          Ver DANFE
                        </a>
                      </Button>
                    ) : null}
                  </div>
                  {/* A divergência fiscal fica escrita na venda, não só no
                      sino: quem abre esta venda depois precisa ver que a
                      nota continua valendo pra algo que não existe. */}
                  {pendencia ? (
                    <Panel tone="destructive" className="mt-2 text-sm">
                      <p className="font-medium">Pendência fiscal</p>
                      <p className="mt-1 text-muted-foreground">{pendencia}</p>
                    </Panel>
                  ) : null}

                  {autorizada && podeCancelar ? (
                    <div className="mt-2 rounded-lg border border-border p-3">
                      <p className="text-sm font-medium">Cancelar a nota no SEFAZ</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {janela.provavelmenteExpirado
                          ? `Emitida há ${janela.minutosDecorridos} min — o prazo de ${NFCE_CANCEL_WINDOW_MINUTES} min provavelmente passou, mas dá pra tentar: quem decide é o SEFAZ.`
                          : `Restam cerca de ${janela.minutosRestantes} min do prazo de cancelamento.`}
                      </p>
                      <Textarea
                        className="mt-2"
                        placeholder="Justificativa para o SEFAZ (mínimo 15 caracteres)"
                        value={justificativa}
                        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setJustificativa(e.target.value)}
                      />
                      <div className="mt-2 flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={
                            nfceBusy ||
                            !nfceStatus.data?.available ||
                            justificativa.trim().length < CANCEL_REASON_MIN
                          }
                          onClick={() => void cancelarNota()}
                        >
                          {nfceBusy ? "Cancelando…" : "Cancelar nota fiscal"}
                        </Button>
                        <span className="text-xs text-muted-foreground">
                          {justificativa.trim().length}/{CANCEL_REASON_MIN}
                        </span>
                      </div>
                    </div>
                  ) : null}

                  {!nfceStatus.data?.available ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Emissão de nota fiscal não configurada neste servidor.
                    </p>
                  ) : null}
                  {substituiTeste ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Esta venda tem nota de teste. Emitir agora gera a nota real e substitui
                      os dados do teste.
                    </p>
                  ) : null}
                </div>
                    );
                  })()
                : null}
              {detail.data.commission ? (
                <div className="rounded-lg border border-border bg-muted/40 p-3">
                  <p className="font-medium">
                    Comissão {formatBRL(detail.data.commission.amount)}
                    {detail.data.commission.net != null &&
                    detail.data.commission.net !== detail.data.commission.amount ? (
                      <span className="ml-2 text-success">líquido {formatBRL(detail.data.commission.net)}</span>
                    ) : null}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {formatPct(detail.data.commission.percent)} ·{" "}
                      {ACCOUNT_STATUS_LABELS[detail.data.commission.status] ?? detail.data.commission.status}
                    </span>
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {detail.data.commission.ruleName ?? detail.data.commission.note ?? "Padrão do vendedor"}
                  </p>
                  {detail.data.commission.lines?.length > 0 ? (
                    <ul className="mt-2 space-y-1 text-xs">
                      {detail.data.commission.lines.map((l, i) => (
                        <li key={`${l.productId}-${i}`} className="flex justify-between gap-2">
                          <span className="min-w-0 truncate text-muted-foreground">
                            {l.productName} · {l.ruleName}
                          </span>
                          <span className="shrink-0 tabular">{formatBRL(l.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {detail.data.commission.net != null ? (
                    <div className="mt-3">
                      <TaxBreakdown
                        compact
                        tax={parseTaxBreakdown(detail.data.commission.taxBreakdown, {
                          amount: detail.data.commission.amount,
                          net: detail.data.commission.net,
                          inss: detail.data.commission.taxInss,
                          irrf: detail.data.commission.taxIrrf,
                          iss: detail.data.commission.taxIss,
                          other: detail.data.commission.taxOther,
                        })}
                      />
                    </div>
                  ) : null}
                </div>
              ) : String(detail.data.sale.seller_name ?? "") ? (
                <p className="text-xs text-muted-foreground">Esta venda não gerou comissão.</p>
              ) : null}
              {String(detail.data.sale.status) !== "finalizada" || !podeCancelar ? null : gaveta &&
                caixaFechado ? (
                <CashClosedNotice
                  acao="Cancelar esta venda"
                  amount={gaveta.inSale}
                  storeId={num(detail.data.sale.store_id)}
                  storeName={String(detail.data.sale.store_name)}
                />
              ) : (
                <div className="no-print flex items-end gap-2">
                  <Field label="Motivo do cancelamento" className="flex-1" error={reasonError ?? undefined}>
                    <Input
                      value={reason}
                      aria-invalid={reasonError != null}
                      onChange={(e) => {
                        setReason(e.target.value);
                        if (reasonError && e.target.value.trim()) setReasonError(null);
                      }}
                      onBlur={(e) => validateReason(e.target.value)}
                    />
                  </Field>
                  <Button
                    variant="destructive"
                    onClick={() => {
                      if (!validateReason(reason)) return;
                      setConfirmCancel(openId);
                    }}
                  >
                    Cancelar venda
                  </Button>
                </div>
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <ConfirmBar
        open={confirmCancel != null}
        title={`Cancelar a venda${detail.data ? " nº " + String(detail.data.sale.number) : ""}? O estoque volta e não dá pra desfazer.`}
        confirmLabel="Cancelar venda"
        danger
        onCancel={() => setConfirmCancel(null)}
        onConfirm={async () => {
          const id = confirmCancel;
          setConfirmCancel(null);
          if (id == null) return;
          try {
            await cancelSaleFn({ data: { id, reason } });
            toast.success("Venda cancelada. Estoque restaurado.");
            setOpenId(null);
            void qc.invalidateQueries({ queryKey: ["sales"] });
            void qc.invalidateQueries({ queryKey: ["register"] });
          } catch (e) {
            toast.error(mensagemDeErro(e));
            // Se o caixa fechou com o diálogo aberto, o aviso entra no lugar do formulário.
            void qc.invalidateQueries({ queryKey: ["sale", id] });
          }
        }}
      />
    </div>
  );
}

function saleToReceipt(detail: Awaited<ReturnType<typeof getSaleFn>>): ReceiptData {
  const sale = detail.sale as Record<string, unknown>;
  const items = (detail.items as Record<string, unknown>[]) ?? [];
  const payments = (detail.payments as Record<string, unknown>[]) ?? [];
  return {
    number: num(sale.number),
    soldAt: String(sale.sold_at ?? ""),
    storeName: sale.store_name ? String(sale.store_name) : null,
    customerName: sale.customer_name ? String(sale.customer_name) : null,
    customerDocument: sale.document ? String(sale.document) : null,
    sellerName: sale.seller_name ? String(sale.seller_name) : null,
    notes: sale.notes ? String(sale.notes) : null,
    items: items.map((i) => ({
      description: String(i.description ?? ""),
      quantity: num(i.quantity),
      unitPrice: num(i.unit_price),
      discount: num(i.discount),
      total: num(i.total),
    })),
    payments: payments.map((p) => ({
      method: String(p.method ?? ""),
      amount: num(p.amount),
      received: p.received == null ? undefined : num(p.received),
      change: p.change_amount == null ? undefined : num(p.change_amount),
      installments: p.installments == null ? undefined : num(p.installments),
    })),
    subtotal: num(sale.subtotal),
    discount: num(sale.discount),
    total: num(sale.total),
  };
}

/**
 * `sale` é o retrato CONGELADO na hora da venda (migration 0035, mesmo
 * motivo do `document`/0021) -- preferido sempre que existir. `settings` só
 * entra como fallback pra venda ANTERIOR à migration (coluna NULL): sem
 * isso, reimprimir uma venda de 6 meses atrás mostraria o endereço/
 * mensagem/política de troca ATUAIS, não o que o cliente recebeu na hora.
 */
function receiptCompany(
  settings: Awaited<ReturnType<typeof getSettingsFn>> | undefined,
  sale?: Record<string, unknown>,
): ReceiptCompany {
  const company = (settings?.company ?? {}) as ReceiptCompany;
  const extra = (settings?.settings ?? {}) as Record<string, unknown>;
  const live = {
    print_header: extra.print_header != null ? String(extra.print_header) : company.print_header,
    print_footer: extra.print_footer != null ? String(extra.print_footer) : company.print_footer,
    receipt_message: extra.receipt_message != null ? String(extra.receipt_message) : company.receipt_message,
  };
  return {
    ...company,
    print_header: sale?.print_header != null ? String(sale.print_header) : live.print_header,
    print_footer: sale?.print_footer != null ? String(sale.print_footer) : live.print_footer,
    receipt_message: sale?.receipt_message != null ? String(sale.receipt_message) : live.receipt_message,
  };
}
