# Observer

O painel Observer aceita apenas CSV sintético. A configuração XPAYMENTS_OBSERVER_DEMO_ENABLED controla a disponibilidade e tem valor padrão falso em produção. A importação exige autenticação e propriedade de uma Store ativa. Use o modelo descarregável do painel.

```mermaid
flowchart LR
    F[CSV sintético] --> V[Validar colunas e IDs DEMO]
    V --> S[Verificar Store e bloquear importações concorrentes]
    S --> O[(observed_payment_fixtures)]
    O --> D[Painel de observações DEMO]
```

A chave composta Store, provedor e ID externo impede repetição. O importador aceita repetição com valores iguais e devolve 409 para divergências. O limite é de 100 linhas por pedido e 1.000 por Store. Source manual_demo_csv é explícito. A leitura devolve as 100 observações mais recentes. Nenhuma etapa executa uma cobrança ou altera carteira, transação, liquidação ou sessão. As conexões read-only a provedores, ingestão de eventos reais e reconciliação externa permanecem pendentes.
