---
name: memoria-status
description: Rotina de memória/status de sessão do Victor. Usar no início de toda sessão (ler ops/MEMORIA_STATUS.md), ao concluir tarefas relevantes (atualizar status/pendências) e quando a conversa ficar grande (avisar "hora de arquivar" depois de salvar o status).
---

# Memória e status da sessão

1. **Início:** ler `ops/MEMORIA_STATUS.md` (e depois `ops/HANDOFF.md` se a tarefa for do PKB Ops).
2. **Durante:** ao concluir algo relevante ou criar uma pendência, atualizar as seções
   "Status atual" e "Pendências" (curto, datas MM/DD/YY, sem dados financeiros nem segredos).
3. **Conversa grande** (já houve resumo automático de contexto, ou muitas tarefas longas):
   atualizar o arquivo, commit + push na branch de trabalho e avisar o Victor numa linha:
   "Hora de arquivar esta sessão — abra uma nova e mande: leia ops/MEMORIA_STATUS.md e continue."
4. Uma tarefa repetitiva com passos fixos vira skill em `.claude/skills/<nome>/SKILL.md`.
