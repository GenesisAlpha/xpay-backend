# XPAY Mission 003 — Baseline técnica

Esta é a leitura inicial do código e do histórico Git disponível no ambiente de desenvolvimento. As classificações referem-se aos commits abaixo. Operações financeiras, identidade dos deploys, permissões externas e dados em produção requerem evidência dos ambientes correspondentes.

## Versões reconciliadas

| Repositório | Commit local e ponta da `main` verificada na preparação | Evidência do histórico |
| --- | --- | --- |
| Backend | `34554c5695c5a49a6b8a313a3b63750591144e13` | 88 commits locais. Mission 002 em `5a19b28`, interface S2S compatível com Stripe em `63b8010`, alterações de unidade monetária, finance e payout em `34554c5`. |
| Frontend | `c55bec38acff2ed5418316ad0629c215cd4144b1` | 132 commits locais. Redesign institucional em `0057cce`, ajustes de QA em `a357835` e defesas de integração financeira em `c55bec3`. O commit `36bfa2f` de Observed modifica a página de webhooks. |
| Checkout | `ca3d75874729d144a299ed4427e32c62beb2c107` | 65 commits locais. Modo embed e checkout white-label antecedem o merge da Mission 002 em `ca3d758`. |

Os três históricos não são rasos, mas os refs locais não representam um inventário de branches remotas, PRs ou backups. Os merges acima já fazem parte da sua `main` respectiva. O checkout documenta nomes históricos do projeto e do domínio, enquanto o código usa o domínio atual como fallback.

O blueprint da Orbia foi consultado em um checkout auxiliar no commit `cda6dd2e0ed63c1da47a4c2598527168b6859cfe`. Seu README define modos Observer e Orchestrated separados, persistência da chave de idempotência com fingerprint e gateway de agentes com escopos e aprovação humana para ações sensíveis. Essas são decisões de arquitetura e critérios de aceitação. A matriz abaixo registra o que apareceu no código dos serviços. Os contratos operacionais da MBWAY.PRO não foram encontrados nos checkouts. [Blueprint](https://github.com/Orbia-Live/xpay-blueprint/blob/cda6dd2e0ed63c1da47a4c2598527168b6859cfe/README.md)

## Matriz inicial de capacidades

| Capacidade | Classificação inicial | Evidência no código e lacuna |
| --- | --- | --- |
| Autenticação e registro | Parcial, risco de sessão | Login com bcrypt, registro transacional de merchant e wallet EUR, troca e recuperação de senha. Renovação reutiliza o JWT atual e logout confirma sem revogar token no servidor. O interceptor monta a URL de renovação sem a barra entre a base e `auth/refresh`. Middleware comum verifica JWT. A validação de status de merchant é específica de cada fluxo. [Auth](../src/modules/auth/controllers/auth.controller.ts) · [Middleware](../src/middleware/auth.middleware.ts) · [Interceptor](https://github.com/mgjexpert/xpay-frontend/blob/c55bec38acff2ed5418316ad0629c215cd4144b1/src/lib/api/client.ts) |
| Acesso Free e licenças | Ausente como produto comercial | Registro cria merchant ativo. `tier`, `status`, `kycStatus` e `riskScore` existem, mas não há catálogo, renovação, consumo ou entitlements no schema inicial. O tier `TIER_A_PLATFORM` determina role administrativa e também aparece na lógica financeira. [Schema](../prisma/schema.prisma) · [Admin](../src/modules/admin/controllers/admin.controller.ts) |
| Merchant e Stores | Parcial | Criação, atualização, branding, status, configuração de métodos e webhooks têm rotas. A criação da sessão exige Store ativa. A política de suspensão precisa de teste por entrada, incluindo API compatível, checkout e reconciliação. [Merchant](../src/modules/merchant/routes/merchant.routes.ts) · [Store Control](../src/modules/store-control/routes/store-control.routes.ts) · [Checkout](../src/modules/checkout/controllers/checkout.controller.ts) |
| Observe | Parcial, superfície histórica | Há UI de webhooks e consultas de transações e analytics. A representação de Store Control retorna `ORCHESTRATED` por padrão. Não foi encontrada ingestão normalizada com origem e deduplicação Observed dedicada nos routers e no schema inspecionados. [Transações](../src/modules/transactions/routes/transactions.routes.ts) · [Store Control](../src/modules/store-control/controllers/store-control.controller.ts) · [Histórico da UI](https://github.com/mgjexpert/xpay-frontend/commit/36bfa2fa5b47692eb1986744a883b33c671be26b) |
| Orchestrate e provedores | Parcial, dependência externa | O fluxo principal seleciona vault por método, Store e merchant, com possibilidade de vault de plataforma. O adaptador executável identificado usa Stripe. O resolver V2 referencia `provider_accounts` e `provider_connections`, ausentes nas migrações versionadas e sem vínculo encontrado com o serviço de execução principal. Simulador, política versionada, circuito, reconciliação de tentativas e autorização para conta de plataforma ainda precisam de evidência. [Execução](../src/modules/payments/services/payment.service.ts) · [Routing V2](../src/modules/routing/services/provider-routing-v2.service.ts) |
| Gateway Vault e chaves | Parcial | Vault criptografado e respostas redigidas. A secret key da API é armazenada por hash, indisponível para reveal e retornada uma vez na rotação. Os webhooks têm requisitos distintos, pois o servidor usa um segredo de assinatura. O despacho outbound usa as URLs configuradas. A política de destino e redirecionamento deve ser validada antes da liberação. [Vault](../src/core/utils/vault-crypto.ts) · [Secrets](../src/modules/developer/controllers/developer-secrets.controller.ts) · [Despacho](../src/core/utils/webhook-dispatcher.ts) |
| Checkout hospedado e embed | Parcial | Há criação S2S, consulta de sessão, iniciação, UI por método e eventos embed. Preço e Store vêm da sessão persistida durante a iniciação. O contrato do checkout expõe valor decimal, enquanto a criação exige um inteiro e o converte por 100 na baseline. Validação pendente para moedas com escalas diferentes, expiração, origem embed, concorrência e idempotência ponta a ponta. [API](../src/modules/checkout/controllers/checkout.controller.ts) · [Contrato da UI](https://github.com/mgjexpert/xpay-checkout/blob/ca3d75874729d144a299ed4427e32c62beb2c107/README.md) |
| Links fixos e dinâmicos | Placeholder e rota incompatível | `GET /api/v1/payment-links` lista um array vazio no backend. O dashboard simula criação com slug aleatório e o proxy do checkout consulta um lookup público ausente. A sessão de checkout individual existe, mas a baseline não oferece catálogo nem ciclo completo de links. [Backend](../src/modules/commerce/controllers/commerce.controller.ts) · [Dashboard](https://github.com/mgjexpert/xpay-frontend/blob/c55bec38acff2ed5418316ad0629c215cd4144b1/src/components/merchant/payment-links.tsx) · [Proxy](https://github.com/mgjexpert/xpay-checkout/blob/ca3d75874729d144a299ed4427e32c62beb2c107/src/app/api/payment-links/%5BurlCode%5D/route.ts) |
| Commerce | Parcial, placeholders | Produtos e clientes têm rotas. A consulta de clientes usa uma read model com `customer_transaction_links` ausente nas migrações versionadas. Invoices e subscriptions devolvem arrays vazios. [Rotas](../src/modules/commerce/routes/commerce.routes.ts) · [Read model](../src/modules/commerce/controllers/customer-readmodel.controller.ts) |
| Finance, ledger e tesouraria | Parcial | Há Wallet, WalletMovement, Transaction e handlers de consulta. O schema inicial não apresenta contas e lançamentos balanceados de partidas dobradas. O commit de unidade monetária da `main` é posterior ao contrato anterior. Dados externos, reservas e reconciliação ainda exigem teste. [Schema](../prisma/schema.prisma) · [Finance](../src/modules/finance/routes/finance.routes.ts) · [Tesouraria](../src/modules/treasury/controllers/treasury.controller.ts) |
| Webhooks, liquidação e payouts | Parcial, dependência externa | A API Stripe valida a assinatura sobre o corpo bruto e atualiza transações e movimentos. A API expõe liberação manual e um fluxo de solicitação de payout baseado em WalletMovement. A criação consulta o saldo e grava uma solicitação. A evidência de código não demonstra reserva atômica, envio bancário ou conciliação de payouts. O cron depende de flag. [Webhook](../src/modules/payments/controllers/stripe.webhook.ts) · [Cron](../src/core/jobs/settlement.job.ts) · [Solicitações](../src/modules/payout-requests/controllers/payout-requests.controller.ts) |
| Master Admin | Parcial, demo em áreas específicas | A API entrega merchants, KYC, transações, tesouraria, health e gateways redigidos. O acesso administrativo confirma tier e status no banco. Telas de filas, logs, flags, atendimento e compliance incluem dados gerados ou estáticos no código da baseline. [Rotas](../src/modules/admin/routes/admin.routes.ts) · [Filas](https://github.com/mgjexpert/xpay-frontend/blob/c55bec38acff2ed5418316ad0629c215cd4144b1/src/components/admin/admin-queues.tsx) · [Flags](https://github.com/mgjexpert/xpay-frontend/blob/c55bec38acff2ed5418316ad0629c215cd4144b1/src/components/admin/admin-flags.tsx) |
| XpIA | Dependência externa | `GET /api/v1/ai/status` e `POST /api/v1/ai/chat` são públicos com limite de taxa. Chat generativo depende de flag e configuração OpenRouter. O backend contém normalização de contexto e limites de requisição. Acesso financeiro por agentes, telemetria e autorização de ferramentas requerem desenho e validação próprios. [HTTP](../src/modules/ai/controllers/ai.controller.ts) |

## Entradas da API

Os caminhos abaixo foram reconciliados com o registro do Express em `src/core/app.ts` e os routers da baseline. A tabela é um índice de integração. Schemas, permissões por operação, limites e compatibilidade devem continuar a ser confirmados nos controllers e cobrertos por testes de contrato. [Registro HTTP](../src/core/app.ts) · [Contrato existente](../APIContract.md)

| Base | Família de operações | Autenticação inicial |
| --- | --- | --- |
| `/api/health` | GET com consulta SQL e resposta 503 se o banco falhar | Pública |
| `/api/v1/auth` | POST login, register, refresh, forgot, reset, change-password e logout. GET me. | Pública, JWT em me e change-password. Refresh verifica o token recebido no corpo. |
| `/api/v1/checkout` | POST session, POST initiate e GET session/:sessionId | Chave da Store para criação. Consulta e iniciação por ID. |
| `/api/v1/payments` | POST charge e GET transactions/:id | Chave da Store |
| `/api/v1/payments/webhooks/stripe` | POST evento com parser raw | Assinatura Stripe |
| `/api/stripe/v1` | POST payment_intents, GET e POST payment_intents/:id, POST cancel e capture, POST refunds | Chave XPAY da Store validada no controller |
| `/api/v1/ai` | GET status e POST chat | Pública, limite de taxa |
| `/api/v1/merchant` | GET profile. GET, POST, GET por ID e PUT stores. PUT stores/:id/checkout-branding. Aliases legacy com merchantId. | JWT e ownership |
| `/api/v1` | GET stores, customers, payment-links, invoices, subscriptions. GET, POST e DELETE products. | JWT, escopo conforme controller |
| `/api/v1` | GET store-control/stores, stores/:storeId/integration e stores/:storeId/payment-methods. PUT atualização de método. | JWT e ownership |
| `/api/v1` | GET, POST, PUT e DELETE webhooks e webhooks/v2. POST reveal e rotação conforme versão. GET, POST e DELETE api-keys. POST reveal e rotate. GET developer/stores/:storeId/elements-config. | JWT e ownership |
| `/api/v1/gateway-vault` | GET lista e item, POST, PATCH e DELETE | JWT e ownership |
| `/api/v1` | GET transactions, transactions/stats e transactions/:id. GET wallets, wallets/movements, wallets/payouts, wallets/deposits, wallets/treasury/overview, treasury/overview, analytics/overview, risk/profile e risk/kyc/status. | JWT |
| `/api/v1` | GET finance/overview, stores, releases e fx-quotes. GET payout-statements. GET, POST e DELETE payout-requests e GET funding-options. POST request-manager. | JWT |
| `/api/v1/admin` | GET overview, revenue, health, merchants, merchants/:id, kyc, transactions, wallets, treasury/overview, settlements e gateways. PATCH merchants e stores. POST status, decisões KYC, liberação de settlements e geração de chave. | JWT, tier e status verificados no banco |

## Fluxos e persistência observados

```mermaid
flowchart LR
    dashboard["Dashboard Next.js"] -->|"JWT e JSON"| api["API Express"]
    checkout["Checkout Next.js"] -->|"Sessão pública"| api
    merchant["Servidor merchant"] -->|"Chave da Store"| api
    api -->|"Prisma e SQL"| db[("PostgreSQL")]
    api -->|"Payment Intent por vault"| stripe["Stripe"]
    stripe -->|"Webhook assinado"| api
    api -->|"Eventos assinados"| recipient["Webhook do merchant"]
    api -.->|"Chat, quando configurado"| llm["OpenRouter"]
```

```mermaid
sequenceDiagram
    participant M as Servidor merchant
    participant B as Browser
    participant A as API XPAY
    participant P as Stripe
    participant D as PostgreSQL
    M->>A: Cria sessão com chave da Store e montante
    A->>D: Persiste CheckoutSession
    A-->>M: URL e ID da sessão
    B->>A: Consulta sessão e métodos
    B->>A: Inicia método para a sessão
    A->>P: Cria ou consulta Payment Intent
    A-->>B: Devolve ação do provedor
    P-->>A: Entrega webhook assinado
    A->>D: Atualiza estado e regista movimento conforme evento
    B->>A: Consulta estado atualizado
```

```mermaid
flowchart TD
    credentials["Login ou registro"] --> create["JWT com ID e role derivada do tier"]
    create --> middleware["Middleware verifica JWT"]
    middleware --> tenant["Controllers aplicam escopo merchant e Store"]
    middleware --> admin["Guard administra pelo tier e status atuais"]
    create --> refresh["Renovação verifica o token atual"]
    refresh --> create
    logout["Logout"] --> client["Frontend limpa sessão local"]
```

```mermaid
erDiagram
    MERCHANT ||--o{ WALLET : possui
    WALLET ||--o{ WALLET_MOVEMENT : contabiliza
    MERCHANT ||--o{ STORE : possui
    MERCHANT ||--o{ CUSTOMER : cadastra
    MERCHANT ||--o{ PRODUCT : cadastra
    MERCHANT ||--o{ TRANSACTION : acompanha
    MERCHANT ||--o{ CHECKOUT_SESSION : origina
    STORE |o--o{ TRANSACTION : recebe
    STORE ||--o{ CHECKOUT_SESSION : configura
    STORE ||--o{ API_KEY : autentica
    STORE ||--o{ WEBHOOK : publica
    MERCHANT ||--o{ GATEWAY_VAULT : guarda
    STORE |o--o{ GATEWAY_VAULT : restringe
```

## CI e mapeamento de produção

| Alvo | Evidência local | Estado da confirmação |
| --- | --- | --- |
| `xpay.expert` | Metadados do frontend usam o domínio atual. CI usa Bun e executa Prisma generate e build. A baseline do frontend não contém um schema Prisma versionado. | Projeto Vercel, registros DNS, configuração ativa e SHA de produção desconhecidos. [CI](https://github.com/mgjexpert/xpay-frontend/blob/c55bec38acff2ed5418316ad0629c215cd4144b1/.github/workflows/build.yml) |
| `api.xpay.expert` | O runbook descreve Docker Compose, Caddy e Supabase. Compose publica a API no loopback. A auditoria da Mission 002 cita a produção daquela intervenção. CI usa Node 20, `npm ci`, geração Prisma, build, smoke e build Docker. | O deploy atual e seu SHA, digest da imagem, backup e configuração ativa precisam de confirmação no ambiente autorizado. [Runbook](DEPLOY-VPS.md) · [Mission 002](MISSION-002-BACKEND-AUDIT.md) · [CI](../.github/workflows/ci.yml) |
| `checkout.xpay.expert` | O código usa o domínio atual como fallback. README documenta Vercel com nomes históricos. CI usa Bun e build, sem etapa de smoke browser no workflow. | Projeto Vercel, rota, SHA, configuração DNS e vínculo efetivo com o backend precisam de confirmação. [README](https://github.com/mgjexpert/xpay-checkout/blob/ca3d75874729d144a299ed4427e32c62beb2c107/README.md) · [CI](https://github.com/mgjexpert/xpay-checkout/blob/ca3d75874729d144a299ed4427e32c62beb2c107/.github/workflows/build.yml) |
| Supabase, Stripe e MBWAY.PRO | O schema Prisma e as duas migrações da baseline são versionados. O runbook distingue URLs de runtime e migração. A Mission 002 reporta uma inspeção histórica de capabilities Stripe e pendências de webhook e Apple Pay. | Estado do schema real, bindings, capabilities homologadas, origem de fundos e integração MBWAY.PRO continuam externos a esta análise. [Migrações](../prisma/migrations) · [Mission 002](MISSION-002-BACKEND-AUDIT.md) |

O script VPS atual avança o checkout para a `main` remota com hard reset, constrói a imagem, executa migrações e verifica o health. Para uma publicação com recuperação verificável, cada versão precisa vincular SHA, digest, migrações, backup conferido e procedimento de rollback. Os domínios só podem ser atribuídos a um commit depois de consultar o deployment e a infraestrutura autorizada. [Script VPS](../scripts/deploy-vps.sh)

```mermaid
flowchart LR
    source["Push ou PR em main"] --> api["CI backend: Node, Prisma, smoke, Docker"]
    source --> web["CI web: Bun e build Next.js"]
    api -.->|"Runbook VPS"| deploy["Build, migração e health"]
    web -.->|"README checkout"| hosting["Hospedagem web"]
    deploy -.-> production["Vínculo de produção a comprovar"]
    hosting -.-> production
```

## Fronteiras para validação e publicação

- Validar setup e migrações em banco isolado antes de tratar respostas de read models opcionais como evidência de produção.
- Preservar os contratos do checkout e da API Stripe-compatible enquanto as unidades monetárias, sessões, eventos tardios e solicitações concorrentes são cobertos por testes.
- Distinguir produtos e licenças de autorização financeira no domínio e na API. A elegibilidade para movimentar fundos depende do merchant, da Store e do provedor autorizado.
- Confirmar na infraestrutura autorizada a identidade do deployment, as permissões de publicação e o procedimento de recuperação. Testar ciclo financeiro apenas em sandbox homologado.
