# PKB Ops — memória e status (para abrir nova sessão)

Toda sessão nova começa assim: ler este arquivo, depois `ops/HANDOFF.md`.
Ao fechar/arquivar uma sessão, atualizar a seção **Status atual** e **Pendências** e fazer commit.

## Regra de sessões
- Quando a conversa ficar grande (já teve resumo automático de contexto, ou muitas tarefas
  longas seguidas), o Claude avisa: **"hora de arquivar"**. Antes de avisar, atualiza este
  arquivo e faz commit/push.
- Nova sessão: abrir no repositório vkubrusly/PKB, branch de trabalho indicada pelo sistema,
  e mandar: "leia ops/MEMORIA_STATUS.md e continue".
- Arquivos de trabalho (planilhas Gui/BT, scripts de comparação) ficam no scratchpad e somem
  quando a sessão é arquivada. Dados financeiros **nunca** vão para o repositório.

## Regras fixas do Victor
- Respostas curtas; economizar tokens (ler só o necessário, filtrar saída, sem polling, sem
  subagentes sem necessidade; trabalho pesado em script ou GitHub Actions).
- Datas para o usuário em MM/DD/YY.
- E-mails da operação assinam só **"PKB Homes - OPS"** (nunca "Guilherme Pinto").
- Banco: só via `ops/scripts/sb.mjs` (token do ambiente). Não usar conector Supabase. Nunca
  imprimir token nem service key. Usuário não cola credenciais no chat.
- Merge no branch padrão (`claude/new-session-zkg2g6`): pedir o ok do Victor caso a caso.
- Bills no Buildertrend (regra da Camila): não alterar nada que já existe; só incluir as
  faltantes. Bill paga na PayDay do Gui; conta na descrição da linha; não enviar ao QBO; sem
  lien waiver; pular bill # que já existe; ignorar admin fee (PKB-ADM, código 21.1), PKB-RFF e
  loans. Ferramenta: `ops/collectors/buildertrend/bill_create.mjs` (`--pay-existing`, `--only`).
- Contatos: Camila camila@pkbhomes.com (financeiro), Daniela daniela@pkbhomes.com,
  Guilherme guilherme@pkbhomes.com.

## Status atual (12/16/26)
- Conciliação Gui × Buildertrend (Gui de 12/07/26): 89 de 93 obras iguais. Resumo por obra e
  itens faltando enviados por e-mail a Daniela, Guilherme e Camila em 12/15/26.
- Portal: usuário marcelo@pkbhomes.com (role pm) criado; novo link de primeiro acesso enviado
  em 12/15/26 (o primeiro expirou). Link gerado via `auth/v1/admin/generate_link`
  (type invite se e-mail não confirmado, senão recovery) para
  `https://budget.pkbhomes.com/ops/password/?t=<hashed_token>&k=<type>&e=<email>`.
  Só o link mais recente vale; um "reset" novo invalida o anterior.
- Leads do site: lead Keith Schell (12/08) recebido; Daily Log na 0090; Guilherme e Gabriel
  avisados pelo BT.

## Pendências
- Camila: responder revisão (planilha de 12/07); casa da Arrow Electric (0039 ou 0055);
  lançamento Melina (obra 0100); confirmar lançamentos PKB/K&B sem invoice.
- Obra 0030: duas bills da Signature Outdoor faltando no BT — criar só com ok do Victor.
- Terreno TBDSW121-7: despesas sem obra no BT (Sovereign, Bailey, Marion County).
- Merges aguardando ok do Victor (branch `claude/relaxed-bohr-ajdii5`): correção da assinatura
  (`ops/rules/corrections.mjs`); ferramentas de conciliação + `bill_create`/`bills_index`.
- Confirmar se o Marcelo conseguiu criar a senha.
- Ask do portal: roteamento por complexidade (Haiku/Sonnet/Opus 5.5) no ar desde 12/18/26; price-search, product-detail e takeoff no Opus 5.5. Conferir em ops.ai_usage na semana seguinte (modelo por pergunta, custo).
- Ask: tool `search_permits` (permits já coletados de todas as obras/condados, filtro por condado/status/stage/número) no branch `claude/ask-search-permits` (12/22/26) — aguardando ok do Victor para merge + deploy (Deploy AI functions). Proposta seguinte: `propose_collect_permits` (coleta sob demanda via workflow, com confirmação; sem burlar CAPTCHA/WAF).
- Oferta em aberto: e-mail ao Guilherme com Stefano em cópia para cada lead do site.
