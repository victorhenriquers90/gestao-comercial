import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { BadgePercent } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CommissionRulesTab, CommissionSimTab } from "@/components/commission-panel";
import { CommissionNetTab } from "@/components/commission-net";
import { CommissionSlip, type CommissionSlipData } from "@/components/commission-slip";
import { IssRateField } from "@/components/iss-rate";
import { RetentionGuide } from "@/components/retention-guide";
import { TaxBreakdown } from "@/components/tax-breakdown";
import { Badge, statusBadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { NativeCheckbox, Select } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmBar, DataTable, EmptyState, KpiCard, Pager, PageHeader, PageSkeleton, QueryError, Td, TdActions, Th, ThActions, toggleSort, type SortState } from "@/components/shared";
import { SearchField, Toolbar } from "@/components/toolbar";
import { useSelection } from "@/hooks/use-selection";
import { ACCOUNT_STATUS_LABELS, pageTitle } from "@/lib/constants";
import { formatBRL, formatDateTime, formatDoc, formatPhone, formatRate } from "@/lib/format";
import { parseBrDocument, sellerDocKind, maskCnpj } from "@/lib/document";
import { can } from "@/lib/permissions";
import { parseTaxBreakdown, TAX_REGIME_LABELS, TAX_REGIMES, clampIss, ISS_DEFAULT, issSellerHint, MEI_ISS_NOTE, type TaxRegime } from "@/lib/tax";
import { listCommissionsFn, payCommissionFn, payPendingCommissionsFn } from "@/lib/server/finance";
import { listSellersFn, saveSellerFn } from "@/lib/server/party";
import { retentionGuideFn } from "@/lib/server/retention";
import { getSettingsFn, getTenantFn } from "@/lib/server/session";
import { resolvePeriod } from "@/lib/period";
import { mensagemDeErro } from "@/lib/run-action";

export const Route = createFileRoute("/app/vendedores")({
  head: () => ({ meta: [{ title: pageTitle("Vendedores") }] }),
  component: VendedoresPage,
});

function companyHeader(settings: Awaited<ReturnType<typeof getSettingsFn>> | undefined) {
  const c = (settings?.company ?? {}) as Record<string, unknown>;
  return {
    companyName: String(c.trade_name || c.name || ""),
    companyDocument: c.document == null ? null : String(c.document),
    companyCity: c.city == null ? null : String(c.city),
    companyState: c.state == null ? null : String(c.state),
  };
}

function VendedoresPage() {
  const qc = useQueryClient();
  const storeId = useSelection((s) => s.storeId);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    id: undefined as number | undefined,
    name: "",
    email: "",
    phone: "",
    document: "",
    commissionPct: 5,
    taxRegime: "none",
    monthlySalary: "",
    dependents: "0",
    issRate: "",
    storeId: null as number | null,
    isActive: true,
  });
  const [sellerFilter, setSellerFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("pendente");
  const [taxOpen, setTaxOpen] = useState<number | null>(null);
  const [slips, setSlips] = useState<CommissionSlipData[] | null>(null);
  const [payConfirm, setPayConfirm] = useState<
    { kind: "one"; id: number } | { kind: "all"; sellerId?: number } | null
  >(null);
  const [equipeQ, setEquipeQ] = useState("");
  const [equipePage, setEquipePage] = useState(0);
  const [teamSort, setTeamSort] = useState<SortState<"name" | "month_revenue" | "month_commission" | "pending">>({
    key: "month_revenue",
    dir: "desc",
  });
  function onTeamSort(key: typeof teamSort.key) {
    setTeamSort((s) => toggleSort(s, key));
    setEquipePage(0);
  }
  const list = useQuery({ queryKey: ["sellers"], queryFn: () => listSellersFn() });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });
  const tenant = useQuery({ queryKey: ["tenant"], queryFn: () => getTenantFn() });
  // "Novo vendedor" grava via saveSellerFn, que exige sellers.write --
  // vendedor/caixa/pdv/estoque/financeiro so tem sellers.read (ou nem isso).
  // Mostrar o botao pra quem nao pode salvar so ensina "Sem permissao para
  // esta acao." depois de preencher o formulario inteiro.
  const podeGerenciarVendedores = tenant.data ? can(tenant.data.role, "sellers.write") : false;
  // "Pagar" grava via payCommissionFn/payPendingCommissionsFn, que exigem
  // finance.write -- vendedor/caixa/pdv/estoque nao tem nem finance.read.
  const podePagarComissao = tenant.data ? can(tenant.data.role, "finance.write") : false;
  const [commissionsPage, setCommissionsPage] = useState(0);
  const COMMISSIONS_PAGE_SIZE = 100;
  const [commissionSort, setCommissionSort] = useState<SortState<"seller" | "sale" | "amount" | "net" | "date">>({
    key: "date",
    dir: "desc",
  });
  function onCommissionSort(key: typeof commissionSort.key) {
    setCommissionSort((s) => toggleSort(s, key));
    setCommissionsPage(0);
  }
  const commissions = useQuery({
    queryKey: ["commissions", sellerFilter, statusFilter, commissionsPage, commissionSort],
    queryFn: () =>
      listCommissionsFn({
        data: {
          sellerId: sellerFilter ? Number(sellerFilter) : undefined,
          status: statusFilter || undefined,
          sort: commissionSort.key,
          dir: commissionSort.dir,
          limit: COMMISSIONS_PAGE_SIZE,
          offset: commissionsPage * COMMISSIONS_PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
  });
  const commissionItems = commissions.data?.items ?? [];
  const commissionsTotal = commissions.data?.total ?? 0;
  const commissionsPaginaVazia =
    !commissions.isPlaceholderData &&
    commissions.data != null &&
    commissionItems.length === 0 &&
    commissionsPage > 0;
  useEffect(() => {
    if (commissionsPaginaVazia) setCommissionsPage(0);
  }, [commissionsPaginaVazia]);
  const monthRange = resolvePeriod("month");
  const guide = useQuery({
    queryKey: ["retention-guide", monthRange.from, monthRange.to],
    queryFn: () => retentionGuideFn({ data: { from: monthRange.from, to: monthRange.to } }),
  });

  if (list.isPending) return <PageSkeleton />;
  if (list.error) return <QueryError error={list.error} fallback="Erro ao carregar vendedores." />;
  const ranked = [...(list.data ?? [])].sort((a, b) => b.month_revenue - a.month_revenue);
  const pendingTotal = (list.data ?? []).reduce((a, s) => a + s.pending_commission, 0);
  const sellers = list.data ?? [];
  // Busca e paginação so do lado do cliente, de proposito: equipe de loja
  // e lista de dezenas, nao milhares (diferente de financeiro/compras) --
  // paginar no SERVIDOR exigiria uma segunda query so pra tabela, porque
  // `sellers`/`ranked` tambem alimentam o seletor de vendedor da aba
  // Pagamentos e a mensagem da confirmacao de pagamento (precisam de TODOS
  // os vendedores, nao so da pagina atual). Filtrar em memoria evita esse
  // risco de descasamento sem precisar de uma funcao nova no servidor.
  const equipeTermo = equipeQ.trim().toLowerCase();
  const rankedFiltered = equipeTermo
    ? ranked.filter(
        (s) =>
          s.name.toLowerCase().includes(equipeTermo) ||
          (s.email ?? "").toLowerCase().includes(equipeTermo) ||
          (s.phone ?? "").toLowerCase().includes(equipeTermo),
      )
    : ranked;
  // Ordenacao so da TABELA, separada do `ranked` que alimenta o ranking
  // top-3 do KPI (esse fica sempre por faturamento do mes, de proposito --
  // e um ranking, nao uma lista ordenavel). Array novo (nao muta
  // `rankedFiltered`, que `.sort()` faria in-place e bagunçaria `ranked`
  // tambem, ja que `rankedFiltered` pode ser a MESMA referencia dele
  // quando nao ha busca).
  const rankedSorted = [...rankedFiltered].sort((a, b) => {
    const dir = teamSort.dir === "asc" ? 1 : -1;
    if (teamSort.key === "name") return a.name.localeCompare(b.name) * dir;
    if (teamSort.key === "month_revenue") return (a.month_revenue - b.month_revenue) * dir;
    if (teamSort.key === "month_commission") return (a.month_commission - b.month_commission) * dir;
    return ((a.pending_net ?? a.pending_commission) - (b.pending_net ?? b.pending_commission)) * dir;
  });
  const EQUIPE_PAGE_SIZE = 20;
  // Recorte, nao efeito: busca estreitar a lista pode deixar a pagina atual
  // vazia (ex.: via pagina 3 de 60 vendedores, busca so acha 5) -- travar
  // num maximo calculado toda renderizacao evita a tela em branco sem
  // precisar de useEffect (que teria que vir antes do `return
  // <PageSkeleton />` acima, antes de `rankedFiltered` existir).
  const equipeMaxPage = Math.max(0, Math.ceil(rankedSorted.length / EQUIPE_PAGE_SIZE) - 1);
  const equipePageAtual = Math.min(equipePage, equipeMaxPage);
  const rankedShown = rankedSorted.slice(
    equipePageAtual * EQUIPE_PAGE_SIZE,
    (equipePageAtual + 1) * EQUIPE_PAGE_SIZE,
  );

  function refreshPay() {
    void qc.invalidateQueries({ queryKey: ["commissions"] });
    void qc.invalidateQueries({ queryKey: ["sellers"] });
    void qc.invalidateQueries({ queryKey: ["expenses"] });
    void qc.invalidateQueries({ queryKey: ["flow"] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
    void qc.invalidateQueries({ queryKey: ["retention-guide"] });
    void qc.invalidateQueries({ queryKey: ["report"] });
  }

  async function pay(id: number) {
    try {
      const res = await payCommissionFn({ data: { id, storeId } });
      toast.success("Comissão paga. Folha no líquido e retenções em Impostos.");
      if (res.slips?.length) setSlips(res.slips);
      refreshPay();
    } catch (e) {
      toast.error(mensagemDeErro(e));
    }
  }

  async function payAll(sellerId?: number) {
    try {
      const res = await payPendingCommissionsFn({
        data: { storeId, sellerId: sellerId ?? (sellerFilter ? Number(sellerFilter) : undefined) },
      });
      toast.success(`${res.count} comissões pagas · líquido ${formatBRL(res.net ?? res.amount)}`);
      if (res.slips?.length) setSlips(res.slips);
      refreshPay();
    } catch (e) {
      toast.error(mensagemDeErro(e));
    }
  }

  function startSeller(s?: (typeof sellers)[number]) {
    if (s) {
      setForm({
        id: s.id,
        name: s.name,
        email: s.email ?? "",
        phone: s.phone ?? "",
        document: s.document ?? "",
        commissionPct: s.commission_pct,
        taxRegime: s.tax_regime ?? "none",
        monthlySalary: s.monthly_salary ? String(s.monthly_salary) : "",
        dependents: String(s.dependents ?? 0),
        issRate: s.iss_rate != null ? String(s.iss_rate) : "",
        storeId: s.store_id ?? null,
        isActive: s.is_active !== false,
      });
    } else {
      setForm({
        id: undefined,
        name: "",
        email: "",
        phone: "",
        document: "",
        commissionPct: 5,
        taxRegime: "none",
        monthlySalary: "",
        dependents: "0",
        issRate: "",
        storeId: null,
        isActive: true,
      });
    }
    setOpen(true);
  }

  const companyIss = Number((settings.data?.settings as Record<string, unknown> | null)?.iss_rate ?? ISS_DEFAULT);
  const companyWithhold = (settings.data?.settings as Record<string, unknown> | null)?.iss_withhold !== false;
  const pendingNet = (list.data ?? []).reduce((a, s) => a + (s.pending_net ?? s.pending_commission), 0);

  function previewSlip(commissionId: number): CommissionSlipData | null {
    const c = commissionItems.find((row) => row.id === commissionId);
    if (!c) return null;
    const seller = sellers.find((s) => s.id === c.sellerId);
    const tax = parseTaxBreakdown(c.taxBreakdown, {
      amount: c.amount,
      net: c.net,
      inss: c.taxInss,
      irrf: c.taxIrrf,
      iss: c.taxIss,
      other: c.taxOther,
    });
    return {
      paidAt: c.paidAt ?? c.createdAt,
      sellerName: c.sellerName,
      sellerDocument: seller?.document ?? null,
      sellerPhone: seller?.phone ?? null,
      regime: tax.regime,
      sales: [
        {
          saleNumber: c.saleNumber,
          rule: c.ruleName ?? c.note ?? "",
          gross: c.amount,
          net: c.net,
        },
      ],
      tax,
      ...companyHeader(settings.data),
    };
  }

  return (
    <div>
      <PageHeader
        title="Vendedores e comissões"
        description="Regras, simulador e o líquido depois de INSS, IRRF e ISS."
        actions={
          podeGerenciarVendedores ? <Button onClick={() => startSeller()}>Novo vendedor</Button> : undefined
        }
      />
      <Tabs defaultValue="liquido">
        <TabsList className="flex-wrap">
          <TabsTrigger value="liquido">Líquido</TabsTrigger>
          <TabsTrigger value="regras">Regras</TabsTrigger>
          <TabsTrigger value="simulador">Simulador</TabsTrigger>
          <TabsTrigger value="equipe">Equipe</TabsTrigger>
          <TabsTrigger value="pagamentos">Pagamentos</TabsTrigger>
          <TabsTrigger value="retencoes">Retenções</TabsTrigger>
        </TabsList>
        <TabsContent value="liquido">
          <CommissionNetTab
            sellers={sellers}
            companyIssRate={companyIss}
            companyWithholdIss={companyWithhold}
            company={companyHeader(settings.data)}
          />
        </TabsContent>
        <TabsContent value="regras">
          <CommissionRulesTab sellers={sellers} />
        </TabsContent>
        <TabsContent value="simulador">
          <CommissionSimTab sellers={sellers} />
        </TabsContent>
        <TabsContent value="equipe">
          <div className="mb-5 kpi-grid">
            {ranked.slice(0, 3).map((s, i) => (
              <KpiCard
                key={s.id}
                label={`${i + 1}º ${s.name}`}
                value={formatBRL(s.month_revenue)}
                hint={`Comissão ${formatBRL(s.month_commission)}`}
              />
            ))}
            <KpiCard
              label="A pagar (líquido)"
              value={formatBRL(pendingNet)}
              tone={pendingNet > 0 ? "warning" : "default"}
              hint={pendingTotal !== pendingNet ? `bruto ${formatBRL(pendingTotal)}` : undefined}
            />
          </div>
          <Toolbar>
            <SearchField
              label="Buscar vendedor por nome, e-mail ou telefone"
              placeholder="Nome, e-mail ou telefone"
              value={equipeQ}
              onChange={(v) => {
                setEquipeQ(v);
                setEquipePage(0);
              }}
            />
          </Toolbar>
          {rankedFiltered.length === 0 ? (
            <EmptyState
              icon={equipeTermo ? undefined : BadgePercent}
              title={equipeTermo ? `Nenhum vendedor encontrado para “${equipeQ.trim()}”` : "Nenhum vendedor cadastrado"}
              description={
                equipeTermo ? undefined : "Cadastre o primeiro vendedor para simular comissão, receber e pagar."
              }
              action={
                equipeTermo || !podeGerenciarVendedores ? undefined : (
                  <Button onClick={() => startSeller()}>Novo vendedor</Button>
                )
              }
            />
          ) : (
          <DataTable
            headers={
              <tr>
                <Th sortKey="name" sort={teamSort} onSort={onTeamSort}>Vendedor</Th>
                <Th>Contato</Th>
                <Th>Regime</Th>
                <Th className="col-num">% padrão</Th>
                <Th className="col-num" sortKey="month_revenue" sort={teamSort} onSort={onTeamSort}>Faturamento no mês</Th>
                <Th className="col-num" sortKey="month_commission" sort={teamSort} onSort={onTeamSort}>Bruto</Th>
                <Th className="col-num" sortKey="pending" sort={teamSort} onSort={onTeamSort}>Pendente líq.</Th>
                <ThActions />
              </tr>
            }
          >
            {rankedShown.map((s) => (
              <tr key={s.id} className="border-b border-border last:border-0">
                <Td className="font-medium">
                  <span>{s.name}</span>
                  {s.is_active === false ? (
                    <Badge variant="muted" className="ml-2">
                      Inativo
                    </Badge>
                  ) : null}
                  {s.document ? (
                    <span className="mt-0.5 block text-xs text-muted-foreground">{formatDoc(s.document)}</span>
                  ) : null}
                </Td>
                <Td>{s.phone ? formatPhone(s.phone) : (s.email ?? "—")}</Td>
                <Td>
                  <p>{TAX_REGIME_LABELS[(s.tax_regime as TaxRegime) || "none"] ?? s.tax_regime}</p>
                  <p className="text-xs text-muted-foreground">
                    {issSellerHint(s.tax_regime, s.iss_rate, companyIss)}
                  </p>
                </Td>
                <Td className="tabular col-num">{formatRate(s.commission_pct)}</Td>
                <Td className="tabular col-num">{formatBRL(s.month_revenue)}</Td>
                <Td className="tabular col-num">{formatBRL(s.month_commission)}</Td>
                <Td className="tabular col-num">{formatBRL(s.pending_net ?? s.pending_commission)}</Td>
                <TdActions>
                  {podeGerenciarVendedores ? (
                    <Button size="sm" variant="ghost" onClick={() => startSeller(s)}>
                      Editar
                    </Button>
                  ) : null}
                  {s.pending_commission > 0.009 && podePagarComissao ? (
                    <Button size="sm" variant="outline" onClick={() => setPayConfirm({ kind: "all", sellerId: s.id })}>
                      Pagar
                    </Button>
                  ) : null}
                </TdActions>
              </tr>
            ))}
          </DataTable>
          )}
          <Pager
            page={equipePageAtual}
            pageSize={EQUIPE_PAGE_SIZE}
            shown={rankedShown.length}
            total={rankedFiltered.length}
            onPage={setEquipePage}
          />
        </TabsContent>
        <TabsContent value="pagamentos">
          <Toolbar
            actions={
              (statusFilter === "pendente" || statusFilter === "") && podePagarComissao && pendingTotal > 0.009 ? (
                <Button variant="outline" onClick={() => setPayConfirm({ kind: "all" })}>
                  Pagar pendentes
                </Button>
              ) : undefined
            }
          >
            <Select
              aria-label="Vendedor"
              value={sellerFilter}
              onChange={(e) => setSellerFilter(e.target.value)}
              className="w-auto min-w-48"
            >
              <option value="">Todos os vendedores</option>
              {sellers.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Situação da comissão"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-auto min-w-40"
            >
              <option value="">Todas as situações</option>
              <option value="pendente">Pendentes</option>
              <option value="pago">Pagas</option>
              <option value="cancelado">Canceladas</option>
            </Select>
          </Toolbar>
          {!commissionItems.length ? (
            <EmptyState
              title="Nenhuma comissão neste filtro"
              description="Comissões aparecem aqui automaticamente quando uma venda é finalizada no PDV."
            />
          ) : (
          <div className={commissions.isPlaceholderData ? "opacity-60 transition-opacity" : undefined} aria-busy={commissions.isPlaceholderData}>
          <DataTable
            headers={
              <tr>
                <Th sortKey="seller" sort={commissionSort} onSort={onCommissionSort}>Vendedor</Th>
                <Th sortKey="sale" sort={commissionSort} onSort={onCommissionSort}>Venda</Th>
                <Th>Regra</Th>
                <Th className="col-num" sortKey="amount" sort={commissionSort} onSort={onCommissionSort}>Bruto</Th>
                <Th className="col-num" sortKey="net" sort={commissionSort} onSort={onCommissionSort}>Líquido</Th>
                <Th>Status</Th>
                <Th sortKey="date" sort={commissionSort} onSort={onCommissionSort}>Data</Th>
                <ThActions />
              </tr>
            }
          >
            {commissionItems.map((c) => (
              <tr key={c.id} className="border-b border-border last:border-0">
                <Td>{c.sellerName}</Td>
                <Td>{c.saleNumber != null ? `nº ${c.saleNumber}` : "—"}</Td>
                <Td>{c.ruleName ?? c.note ?? "Padrão"}</Td>
                <Td className="tabular col-num">{formatBRL(c.amount)}</Td>
                <Td className="tabular col-num">
                  <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => setTaxOpen(c.id)}>
                    {formatBRL(c.net)}
                  </button>
                </Td>
                <Td>
                  <Badge variant={statusBadgeVariant(c.status)}>
                    {ACCOUNT_STATUS_LABELS[c.status] ?? c.status}
                  </Badge>
                </Td>
                <Td>{formatDateTime(c.createdAt)}</Td>
                <TdActions>
                  {c.status === "pendente" && podePagarComissao ? (
                    <Button size="sm" variant="outline" onClick={() => setPayConfirm({ kind: "one", id: c.id })}>
                      Pagar
                    </Button>
                  ) : c.status === "pendente" ? null : (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        const slip = previewSlip(c.id);
                        if (slip) setSlips([slip]);
                      }}
                    >
                      Recibo
                    </Button>
                  )}
                </TdActions>
              </tr>
            ))}
          </DataTable>
          <Pager page={commissionsPage} pageSize={COMMISSIONS_PAGE_SIZE} shown={commissionItems.length} total={commissionsTotal} onPage={setCommissionsPage} />
          </div>
          )}
        </TabsContent>
        <TabsContent value="retencoes">
          {guide.data ? (
            <RetentionGuide data={guide.data} issRate={companyIss} withholdIss={companyWithhold} />
          ) : guide.isPending ? (
            <PageSkeleton />
          ) : (
            <p className="text-sm text-muted-foreground">Não foi possível montar a guia deste mês.</p>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{form.id ? "Editar vendedor" : "Novo vendedor"}</DialogTitle>
          </DialogHeader>
          <Field label="Nome">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label={sellerDocKind(form.taxRegime) === "cnpj" ? "CNPJ" : "CPF"} className="mt-block">
            <Input
              value={form.document}
              inputMode="numeric"
              placeholder={sellerDocKind(form.taxRegime) === "cnpj" ? "00.000.000/0000-00" : "000.000.000-00"}
              onChange={(e) =>
                setForm({
                  ...form,
                  document:
                    sellerDocKind(form.taxRegime) === "cnpj" ? maskCnpj(e.target.value) : e.target.value,
                })
              }
            />
          </Field>
          <Field label="E-mail" className="mt-block">
            <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="Telefone" className="mt-block">
            <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </Field>
          <Field label="% comissão padrão" className="mt-block">
            <Input
              type="number"
              step="0.1"
              value={form.commissionPct}
              onChange={(e) => setForm({ ...form, commissionPct: Number(e.target.value) })}
            />
          </Field>
          <p className="mt-2 text-xs text-muted-foreground">
            Usado quando nenhuma regra de produto, categoria ou pagamento se aplica. O CPF entra no RPA.
          </p>
          <Field label="Regime tributário" className="mt-block">
            <Select value={form.taxRegime} onChange={(e) => setForm({ ...form, taxRegime: e.target.value })}>
              {TAX_REGIMES.map((k) => (
                <option key={k} value={k}>
                  {TAX_REGIME_LABELS[k]}
                </option>
              ))}
            </Select>
          </Field>
          {form.taxRegime === "clt" ? (
            <Field label="Salário mensal (CLT)" className="mt-block">
              <Input
                type="number"
                min="0"
                step="0.01"
                value={form.monthlySalary}
                onChange={(e) => setForm({ ...form, monthlySalary: e.target.value })}
              />
            </Field>
          ) : null}
          {form.taxRegime === "clt" || form.taxRegime === "autonomo" ? (
            <Field label="Dependentes (IRRF)" className="mt-block">
              <Input
                type="number"
                min="0"
                step="1"
                value={form.dependents}
                onChange={(e) => setForm({ ...form, dependents: e.target.value })}
              />
            </Field>
          ) : null}
          {form.taxRegime === "autonomo" || form.taxRegime === "pj" ? (
            <IssRateField
              className="mt-block"
              label="ISS deste vendedor (%)"
              value={form.issRate}
              onChange={(v) => setForm({ ...form, issRate: v })}
              allowEmpty
              companyRate={companyIss}
              placeholder={`Padrão da loja (${companyIss}%)`}
            />
          ) : null}
          {form.taxRegime === "mei" ? (
            <div className="mt-block space-y-2">
              <label className="flex items-start gap-2 text-sm">
                <NativeCheckbox
                  className="mt-0.5"
                  checked={form.issRate !== ""}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      issRate: e.target.checked ? String(companyIss) : "",
                    })
                  }
                />
                <span>
                  Reter ISS neste MEI
                  <span className="mt-0.5 block text-xs text-muted-foreground">{MEI_ISS_NOTE}</span>
                </span>
              </label>
              {form.issRate !== "" ? (
                <IssRateField
                  label="Alíquota deste MEI (%)"
                  value={form.issRate}
                  onChange={(v) => setForm({ ...form, issRate: v === "" ? String(companyIss) : v })}
                  companyRate={companyIss}
                />
              ) : null}
            </div>
          ) : null}
          {form.id ? (
            <label className="mt-block flex items-start gap-2 text-sm">
              <NativeCheckbox
                className="mt-0.5"
                checked={form.isActive}
                onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
              />
              <span>
                Vendedor ativo
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  Desmarque quando sair da empresa: some do seletor do PDV. As vendas e as comissões pendentes continuam no histórico.
                </span>
              </span>
            </label>
          ) : null}
          <DialogFooter>
          <Button
            onClick={async () => {
              try {
                parseBrDocument(form.document, sellerDocKind(form.taxRegime));
                await saveSellerFn({
                data: {
                  id: form.id,
                  name: form.name,
                  email: form.email,
                  phone: form.phone,
                  document: form.document,
                  commissionPct: form.commissionPct,
                  taxRegime: form.taxRegime,
                  monthlySalary: Number(form.monthlySalary) || 0,
                  dependents: Number(form.dependents) || 0,
                  issRate: form.issRate === "" ? null : clampIss(form.issRate),
                  storeId: form.storeId,
                  isActive: form.isActive,
                },
              });
              toast.success(form.id ? "Vendedor atualizado." : "Vendedor salvo.");
              setOpen(false);
              void qc.invalidateQueries({ queryKey: ["sellers"] });
              } catch (e) {
                toast.error(mensagemDeErro(e));
              }
            }}
          >
            Salvar
          </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={taxOpen != null} onOpenChange={() => setTaxOpen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Comissão líquida</DialogTitle>
          </DialogHeader>
          {(() => {
            const c = commissionItems.find((row) => row.id === taxOpen);
            if (!c) return null;
            const tax = parseTaxBreakdown(c.taxBreakdown, {
              amount: c.amount,
              net: c.net,
              inss: c.taxInss,
              irrf: c.taxIrrf,
              iss: c.taxIss,
              other: c.taxOther,
            });
            return (
              <div>
                <TaxBreakdown tax={tax} />
                <DialogFooter>
                  <Button
                    variant="outline"
                    onClick={() => {
                      const slip = previewSlip(c.id);
                      if (slip) {
                        setTaxOpen(null);
                        setSlips([slip]);
                      }
                    }}
                  >
                    Imprimir recibo
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      <Dialog open={slips != null} onOpenChange={(v) => !v && setSlips(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{slips && slips.length > 1 ? "Recibos de comissão" : "Recibo de comissão"}</DialogTitle>
          </DialogHeader>
          {slips?.map((data, i) => (
            <CommissionSlip key={`${data.sellerName}-${i}`} data={data} onClose={() => setSlips(null)} />
          ))}
        </DialogContent>
      </Dialog>

      <ConfirmBar
        open={payConfirm != null}
        title={(() => {
          if (!payConfirm) return "";
          if (payConfirm.kind === "one") {
            const c = commissionItems.find((x) => x.id === payConfirm.id);
            return `Pagar a comissão de ${c ? formatBRL(c.net) + " de " + c.sellerName : "este item"}? Não dá pra desfazer pela tela.`;
          }
          if (payConfirm.sellerId != null) {
            const s = sellers.find((x) => x.id === payConfirm.sellerId);
            return `Pagar ${s ? formatBRL(s.pending_net ?? s.pending_commission) + " em comissões pendentes de " + s.name : "as comissões pendentes deste vendedor"}? Não dá pra desfazer pela tela.`;
          }
          return "Pagar todas as comissões pendentes do filtro atual? Não dá pra desfazer pela tela.";
        })()}
        confirmLabel="Pagar"
        onCancel={() => setPayConfirm(null)}
        onConfirm={() => {
          const confirm = payConfirm!;
          setPayConfirm(null);
          if (confirm.kind === "one") void pay(confirm.id);
          else void payAll(confirm.sellerId);
        }}
      />
    </div>
  );
}
