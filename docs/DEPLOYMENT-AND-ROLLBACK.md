# Publicação e reversão

As três revisões são validadas em conjunto. Use primeiro PostgreSQL descartável e a API sem credenciais de provedores reais. Mantenha as flags de Observer DEMO e links públicas desligadas em produção até validação do rollout. O mesmo se aplica ao cron de liquidação e ao chat generativo.

1. Identifique os commits ativos, o reverse proxy e o destino de base de dados na AtlasDesk-AWS. Registe apenas os nomes de configuração e versões. Confirme a origem permitida, TLS, build do backend e o estado dos domínios.
2. Registe o digest da imagem atual e preserve o identificador dos deployments web atuais. Faça backup verificável e ensaie a restauração numa base isolada. Use a ligação direta do PostgreSQL para Prisma Migrate.
3. Aplique as migrations e execute a API candidata em staging. Verifique autenticação, separação de Stores, checkout, idempotência, webhooks simulados e saldos pendentes, disponíveis e reservados com dados de teste. Confirme compatibilidade das integrações e reveja a matriz de recursos.
4. Publique a API antes dos clientes web. Confirme HTTP 200 em /api/health e estado do banco up. Em seguida valide checkout e frontend e observe erros, tempos de resposta e regressões operacionais.
5. Se a API nova falhar, volte à imagem anterior e às versões web correspondentes. As migrations aditivas mantêm as colunas e tabelas antigas. Evite reverter dados financeiros ou restaurar sobre produção. Se houve gravação durante o intervalo, faça reconciliação antes de qualquer recuperação. A reserva de payout mudou o saldo disponível e exige preservar a coerência dos pedidos e movimentos.
6. JWTs emitidos antes da vinculação à credencial exigem novo login após a atualização. Inclua este efeito na comunicação do rollout.

```mermaid
flowchart LR
    C[Commits e CI] --> ST[Staging isolado]
    ST --> V[Validar checkout, banco e domínios]
    V --> BK[Backup e versões de reversão]
    BK --> A[Publicar API]
    A --> W[Publicar checkout e frontend]
    W --> H[Smoke tests e monitorização]
    H -->|Falha| R[Restaurar revisões anteriores e reconciliar]
```

A opção deploy-vps.sh é o procedimento histórico de instalação e atualização por Docker. Compare o diretório, as configurações e o fluxo de seed com a infraestrutura real antes de o usar.
