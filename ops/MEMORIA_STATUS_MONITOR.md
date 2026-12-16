# PKB Ops — memória e status da sessão de monitoramento (permits, Buildertrend, invoices, portal)

Nova sessão: "leia ops/MEMORIA_STATUS_MONITOR.md e continue" (depois `ops/HANDOFF.md`).
Atualizar "Status atual" e "Pendências" ao concluir algo relevante; commit na branch de trabalho.

## Regras fixas do Victor
- Respostas curtas em português; economizar tokens (saída filtrada, sem polling, sem subagente à toa).
- Só afirmar o que os dados mostram. Datas MM/DD/YY.
- Nunca colar senha/token/JSON de cookies no chat; segredos ficam no GitHub/Supabase/ambiente.
- Não contornar CAPTCHA/WAF; nunca desligar verificação TLS (portal Lake com erro 526 fica fora).
- Buildertrend: nunca apagar jobs; nunca editar/re-salvar/apagar bills existentes; bills novas como DRAFT;
  BT escolhe os cost codes. Escrever só: daily logs, leads, nº de permit vazio, schedule, warranty, bills draft.
- Invoice duplicada = mesmo fornecedor + mesmo número.
- Perguntar antes de envios externos novos. E-mail para Guilherme com cópia para stefano.
- Banco só via `ops/scripts/sb.mjs`. SMTP bloqueado no container: e-mails saem pelo GitHub Actions.
- Merge dos próprios PRs (via `gh api` REST) autorizado pelo Victor nesta frente.
- Negação do classificador automático: não contornar; avisar o Victor.

## Status atual (12/16/26)
- Monitor BT (`ops/rules/bt_jobs_monitor.mjs`, roda no ops-daily): toda casa do Buildertrend entra em ops.jobs;
  permit procurado por parcel/endereço nos portais (`ops/rules/permit_find.mjs`); casa sem parcel gera e-mail
  semanal para Guilherme (cc Victor, Carlos).
- Sem permit ainda (busca diária): 0059, 0060, 0061, 0062, 0083, 0085, 0095, 0098 (Lake fora), 0099–0102, S090.
- Invoices: aprendizado de respostas da Camila (ops.invoice_lessons, ops.invoice_address_map).
- E-mails com ordens de ação de admin/partner/pm executam via ops.ask_execute (como o Ask).
- Reviews de permit: itens repetidos marcados "⚠ REPETIDO" + e-mail R1-REPEAT cobrando os responsáveis.
- Portal (board snapshot): gravado em partes desde 12/14 (antes dava 413 e o portal ficou em 12/03);
  CO vem da data final do permit quando o condado mostra Certificate of Occupancy.

## Pendências
- medianFinishToCO dá -1: a Actual Completion do BT é marcada junto/depois do CO. Proposta ao Victor:
  usar a última inspeção aprovada quando a data do BT for ≥ CO (aguardando resposta).
- BT_COOKIES_JSON: Victor atualizar o secret no GitHub; depois testar.
- Mudança de horário do radar: Victor passar à sessão do radar (mensagem foi bloqueada).
