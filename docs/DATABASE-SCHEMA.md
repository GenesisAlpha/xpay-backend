# PostgreSQL

O esquema [Prisma](../prisma/schema.prisma) descreve as entidades do backend. Aplique SQL versionado em [migrations](../prisma/migrations). O histórico mantém montantes de CheckoutSession à escala fixa de duas casas, convertidos em unidades mínimas antes da execução. Transações e carteiras conservam a moeda da operação.

```mermaid
erDiagram
    MERCHANT ||--o{ STORE : possui
    MERCHANT ||--o{ WALLET : possui
    WALLET ||--o{ WALLET_MOVEMENT : regista
    STORE ||--o{ CHECKOUT_SESSION : cria
    STORE ||--o{ PAYMENT_LINK : publica
    STORE ||--o{ OBSERVED_PAYMENT_FIXTURE : importa
    STORE ||--o{ API_KEY : autentica
    STORE ||--o{ WEBHOOK : notifica
    CHECKOUT_SESSION |o--o| TRANSACTION : associa
    PAYMENT_LINK |o--o{ CHECKOUT_SESSION : resgata
    COMMERCIAL_PLAN_VERSION ||--o{ COMMERCIAL_LICENSE : define
    MERCHANT ||--o{ COMMERCIAL_LICENSE : recebe
```

A associação de sessão e transação é única e opcional para compatibilidade com transações anteriores. A criação idempotente tem índice por Store, ambiente e hash da chave. O histórico pré-existente é mantido. O SQL da autorização comercial protege versões e auditoria contra atualizações.
