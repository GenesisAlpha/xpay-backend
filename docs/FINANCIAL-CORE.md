# Núcleo financeiro

A XPAY regista transações, carteiras e movimentos no PostgreSQL. Cada carteira pertence a um merchant e a uma moeda. Uma transação pode estar vinculada a uma Store, um gateway e uma sessão de checkout. Quando uma sessão é vinculada, a chave única de checkout garante uma transação por sessão. A referência comercial continua na sessão e nas notificações emitidas ao merchant.

| Campo | Significado |
| --- | --- |
| `balance` | Saldo contabilizado na carteira |
| `available` | Parcela disponível para submeter novos pedidos de payout |
| `reserved` | Parcela retida para pedidos já submetidos |
| `WalletMovement` | Movimento associado à carteira, com estado, montante, moeda e referência |

## Contrato monetário

- O Direct S2S recebe `amount` em unidades mínimas da moeda. Um pedido de €12,34 envia `1234`. Um pedido de ¥500 envia `500`.
- `Transaction.amount`, `Wallet` e `WalletMovement.amount` persistem valores em unidades principais da moeda. A separação usa números decimais do PostgreSQL para as transições financeiras.
- `CheckoutSession.amount` tem uma representação histórica de escala fixa de duas casas. Decodifique com `readCheckoutAmountMinor` antes de converter para o valor contabilístico na moeda. Uma sessão de ¥500 e uma de €5,00 têm a mesma representação histórica `5.00` na tabela de sessões e valores contabilísticos diferentes.
- A confirmação Stripe verifica a moeda, o montante original do intento em unidades mínimas e o total efetivamente recebido. A comissão local de 2% permanece uma regra da implementação atual. Uma confirmação ou comparação com extrato do provedor ainda é necessária para qualificá-la como tarifa reconciliada.
- Existem moedas e provedores com regras próprias de escala, limites e arredondamento. A implementação atual usa os expoentes zero e dois definidos no código. Moedas que exigem outras escalas e convenções especiais carecem de homologação.

```mermaid
flowchart TD
  Payment[Pagamento confirmado pelo provedor] --> Match[Assinatura, conta, moeda e valor conferidos]
  Match --> Claim[Transição atômica da transação]
  Claim --> Balance[Incremento do saldo contabilizado]
  Claim --> Pending[Movimento pendente na carteira da moeda]
  Pending --> Release[Liberação operacional autorizada]
  Release --> Available[Saldo disponível]
  Available --> Reserve[Reserva na submissão de pedido]
  Reserve --> Cancel[Cancelamento]
  Cancel --> Available
```

## Limites da implementação

O modelo atual registra movimentos e saldos por carteira. A contabilização por partidas dobradas, a reconciliação de tarifas, a reversão contabilística de reembolsos e chargebacks e a homologação de extratos de payout continuam pendentes. Dados financeiros históricos precisam de reconciliação antes de um ajuste de montantes. A correção não reescreve valores antigos e uma tentativa ambígua pode retornar `409 PAYMENT_RECONCILIATION_REQUIRED`.

[Pagamentos e reconciliação](FINANCIAL-FLOWS.md) · [Liquidações e payouts](SETTLEMENTS-AND-PAYOUTS.md)
