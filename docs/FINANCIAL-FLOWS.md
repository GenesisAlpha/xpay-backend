# Fluxos financeiros

O checkout registra uma transação para cada sessão individual, mesmo quando duas sessões compartilham a referência de encomenda. O primeiro intento fixa o montante, a moeda, o método e o gateway na transação. O Direct S2S aceita a referência do pedido ou deriva uma referência a partir de `Idempotency-Key` e da Store. Para poder repetir um pedido Direct após uma falha de rede, envie uma referência estável ou a mesma `Idempotency-Key` a cada tentativa.

```mermaid
sequenceDiagram
  participant C as Checkout ou cliente Direct
  participant A as XPAY
  participant D as PostgreSQL
  participant P as Provedor Stripe
  C->>A: Iniciar ou repetir pedido
  A->>D: Validar escopo e criar uma única transação
  alt Intento já conhecido
    A->>P: Consultar o mesmo intento no gateway registrado
  else Repetição elegível do primeiro pedido
    A->>P: Criar com a chave idempotente da transação
  else Resultado ambíguo, conta alterada ou prazo encerrado
    A-->>C: 409 PAYMENT_RECONCILIATION_REQUIRED
  end
  P-->>A: Resposta ou webhook assinado
  A->>D: Conferir conta, valor e moeda
  A->>D: Atualizar transação e sessão vinculada
  A->>D: Creditar um movimento pendente uma única vez
```

- O checkout verifica a identidade da sessão, a Store ativa e o valor armazenado pelo servidor. Retentativas usam o gateway já registrado. A atualização da sessão pelo webhook fica limitada à sessão vinculada, ao merchant e à Store.
- O Direct S2S compara a referência com a Store autenticada, o merchant, o valor, a moeda e o método. Uma repetição com valores divergentes requer reconciliação. Quando o provedor recebeu o primeiro pedido e a resposta se perdeu, uma repetição elegível conserva a chave e a conta originais.
- O limite local para repetir a criação sem conhecer o intento é de 23 horas, com margem para a janela mínima de retenção da chave Stripe. Após esse limite, procure evidência no provedor antes de criar outro pedido. Sessões históricas só são associadas quando existe prova do intento e uma única sessão elegível corresponde aos dados.
- O webhook confere o corpo bruto e a assinatura do gateway. Uma notificação repetida não credita saldo outra vez. Notificações destinadas a merchants continuam podendo ser entregues mais de uma vez e devem ser deduplicadas pelo consumidor.

No teste local, duas sessões com a mesma referência produziram intentos independentes. O webhook assinado alterou somente a sessão vinculada e produziu um movimento mesmo quando entregue novamente. O teste também verificou a persistência de JPY e uma resposta perdida após o provedor simulado aceitar o pedido. A mesma transação recuperou o intento original.

A integração Stripe real, a confirmação de saldo pelo provedor, os reembolsos com efeito contabilístico e o failover após resultados ambíguos precisam de homologação. O Routing V2 e o simulador são superfícies distintas da execução de pagamentos.

[Teste de integração](../scripts/payment-isolation.test.ts) · [Núcleo financeiro](FINANCIAL-CORE.md)
