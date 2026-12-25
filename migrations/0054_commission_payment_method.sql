-- Como a comissao foi paga. Aparece na lista e na segunda via do recibo.
-- Nula nas que ja foram pagas: nao ha como saber.
alter table commissions add column if not exists paid_method text;

-- Despesa que nasceu do pagamento de uma comissao nao pode ser cancelada
-- sozinha: a comissao continuaria como paga. Ela era reconhecida pelo texto da
-- descricao e por NAO ter forma de pagamento -- e agora tem.
alter table expenses add column if not exists origin text;

update expenses
   set origin = 'comissao'
 where origin is null
   and method is null
   and account_kind = 'caixa'
   and (description like 'Comissão líquida %' or description like 'Retenção INSS/IRRF/ISS · %');
