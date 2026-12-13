# Liquidações e payouts

Uma transação confirmada gera valor contabilizado e um movimento pendente. A rota administrativa `POST /api/v1/admin/settlements/release` usa uma operação PostgreSQL que libera apenas movimentos de entrada pendentes, do tipo pagamento e coerentes com o titular e a moeda da carteira. O crédito do saldo disponível pertence à mesma operação. Pedidos simultâneos que incluem o mesmo movimento só o creditam uma vez.

A interface de finanças calcula uma data indicativa D+3 em dias úteis com exclusão dos feriados configurados. A liberação manual é uma ação operacional da equipa autorizada. Valide previamente extrato, conta, moeda, valor e titular no provedor. O job legado usa a mesma operação atômica e só é agendado com `XPAYMENTS_SETTLEMENT_CRON_ENABLED=true`. A política antiga desse job conta três dias corridos e não consulta disponibilidade no provedor. Mantenha a flag desativada até que a política de liquidação e a evidência de reconciliação estejam homologadas.

## Pedidos

| Operação | Efeito |
| --- | --- |
| `POST /api/v1/payout-requests` | Registra um rascunho a partir de um valor decimal na moeda indicada. |
| `POST /api/v1/payout-requests/{id}/request-manager` | Submete o pedido à revisão e reserva o valor se o saldo disponível comportar a operação. Aceita `expectedVersion` para validar a edição carregada. |
| `DELETE /api/v1/payout-requests/{id}` | Cancela um pedido aberto e devolve a reserva registrada uma vez. |
| `GET /api/v1/payout-statements` | Consulta extratos. Uma solicitação em revisão ainda aparece como rascunho no extrato e fica fora da soma agendada. |

```mermaid
stateDiagram-v2
  [*] --> Rascunho : Criar
  Rascunho --> Revisao : Reservar saldo e submeter
  Revisao --> Revisao : Repetir submissão
  Rascunho --> Cancelado : Cancelar
  Revisao --> Cancelado : Cancelar e devolver reserva
  Cancelado --> [*]
```

Submissões concorrentes disputam o saldo disponível da mesma carteira dentro de uma transação. Uma solicitação antiga sem marca de reserva só passa a reservar no reprocessamento autorizado. Cancelá-la antes de reservar não altera o saldo. A operação de reserva acontece na carteira da moeda, mesmo quando o pedido está associado a uma Store específica.

A interface faz a distinção entre submissão e confirmação. O portal permite criar, submeter e cancelar pedidos. A confirmação administrativa, a rejeição administrativa, os beneficiários bancários, a execução de transferências e a reconciliação do payout ainda não têm um fluxo operacional homologado.

## Verificação

Execute os scripts com `XPAY_TEST_DATABASE_URL` apontando para uma base PostgreSQL descartável, migrada e acessível em `127.0.0.1`.

```sh
node_modules/.bin/tsx --test scripts/settlement-release.test.ts scripts/payout-reservation.test.ts
```

Os testes aplicam pagamentos de teste e simulam duas submissões concorrentes de €80,12 contra €100,00 disponíveis. Um único pedido é reservado. Cancelamentos repetidos devolvem a reserva uma só vez, e o saldo contabilizado não muda.

[Teste de liquidação](../scripts/settlement-release.test.ts) · [Teste de reserva](../scripts/payout-reservation.test.ts)
