-- Loja de origem do aviso (venda cancelada, devolucao). Sem ela, quem e preso a
-- uma loja recebia no sino os avisos de todas as outras.
--
-- Nula nos avisos antigos: nao ha como saber a loja sem adivinhar pelo texto.
-- Eles somem conforme forem dispensados.
alter table notifications add column if not exists store_id integer references stores(id);
