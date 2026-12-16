# Links de pagamento

Os endpoints autenticados do merchant criam, listam, atualizam e desativam links. Cada link pertence a uma Store. Um link dinâmico tem montante definido e uso único. Um link reutilizável pode usar montante definido ou intervalo de montantes. O resgate persiste uma sessão e consome a utilização na mesma transação. O contrato e os limites estão em [APIContract.md](../APIContract.md).

```mermaid
flowchart LR
    D[Painel da Store] --> A[Criar link]
    A --> DB[(PaymentLink)]
    Q[Cliente ou QR] --> R[Resgatar código público]
    R --> DB
    DB --> S[Sessão individual]
    S --> C[Checkout]
```

A flag XPAYMENTS_PAYMENT_LINKS_ENABLED é falsa por padrão em produção. Os testes em PostgreSQL cobrem resgate, repetição, limites e ownership. O teste completo no navegador termina após criar e desativar o link e confirmar resgates independentes. A execução do pagamento está sujeita à elegibilidade do gateway.
