# Arquitetura XPAY

```mermaid
flowchart LR
    U[Merchant ou Admin] --> W[Dashboard]
    W -->|JWT| A[API Express]
    C[Checkout Next.js] -->|Sessão e método| A
    S[Servidor do merchant] -->|API key da Store| A
    A -->|Controlo e dados| DB[(PostgreSQL)]
    A -->|Pedido financeiro| P[Gateway da Store]
    P -->|Webhook assinado| A
    A -->|Notificação do pedido| S
    O[CSV sintético] -->|Dados demonstrativos| A
    X[Guia XpIA] -. Chat opcional .-> L[OpenRouter]
```

O frontend contém landing, painel merchant, administração e documentação. O checkout contém o fluxo público hospedado e o fluxo incorporado. A API é responsável por merchant, Store, permissões, checkout, execução, ledger e operações de administração. O Observer escreve em tabela separada e o XpIA tem guia determinístico com geração opcional. Consulte [Routing](ROUTING-ENGINE.md), [Licenciamento](PLANS-AND-LICENSES.md), [Segurança](SECURITY-MODEL.md), [Observer](OBSERVER-ARCHITECTURE.md) e [Finance](FINANCIAL-FLOWS.md).

A integração MBWAY.PRO permanece no contrato e nos endpoints legado existentes conforme seu escopo. O contrato da branch feat/mbway-license-accounts-payouts foi inventariado. O funcionamento em ambiente operacional e os mecanismos de reconciliação permanecem sujeitos a homologação.
