# Roteamento de pagamentos

O checkout lê as regras configuradas em `Store.routingRules`. A regra de cada método identifica um provedor. Para uma transação nova, o backend prioriza o cofre ativo da Store, seguido pelo cofre do mesmo merchant. A regra explícita `stripe_platform` também pode usar o cofre ativo da plataforma. O adaptador de execução do checkout é Stripe.

```mermaid
flowchart LR
    A["Store ativa e método"] --> B["Regra configurada"]
    B --> C["Compatibilidade do adaptador"]
    C --> D["Cofre da Store"]
    D -->|Ausente| E["Cofre do merchant"]
    E -->|Ausente para stripe_platform| F["Cofre da plataforma"]
    D -->|Encontrado| G["Rota configurada"]
    E -->|Encontrado| G
    F -->|Encontrado| G
```

## Simulação de checkout

`GET /api/v1/stores/{storeId}/routing-preview?method=card` exige uma sessão de merchant. `storeId` deve ser UUID e a Store deve pertencer ao merchant autenticado. O método é normalizado para minúsculas e aceita letras, algarismos e sublinhado. Entradas inválidas retornam `400`. Uma Store inexistente ou de outro merchant retorna `404`. Ausência de autenticação retorna `401`.

A resposta `200` tem envelope `success` e `data`. Os campos em `data` são `method`, `configuredProvider`, `selectedProvider`, `source` e `reason`. O provedor e a origem do cofre podem ser nulos. A origem é `store`, `merchant` ou `platform`. O motivo identifica rota configurada, Store inativa, regra ausente, método ou provedor incompatível, ou falta de cofre ativo. A rota usa `Cache-Control: no-store`.

A consulta usa o seletor das novas transações de checkout. Ela consulta somente as regras e os metadados do cofre. A disponibilidade de um método para uma moeda, credencial, país ou comprador depende das condições do provedor no pagamento. O simulador representa a configuração que uma nova operação encontraria. Uma tentativa já vinculada usa o gateway persistido.

## Limites atuais

O Direct S2S e a API compatível com Stripe têm fluxos próprios. O resolvedor V2 em `src/modules/routing/services/provider-routing-v2.service.ts` permanece experimental. A execução de pagamentos usa a política atual da Store. Estratégias ponderadas, custos, failover automático, saúde do provedor e aprovação/versionamento de políticas exigem implementação e validação separadas.

`scripts/checkout-routing-preview.test.ts` exercita isolamento entre Stores e merchants, precedência entre cofres, estados sem rota e ausência de criação de transação em PostgreSQL isolado.
