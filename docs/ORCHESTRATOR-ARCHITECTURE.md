# Orquestração de pagamentos

A aplicação recebe pedidos de checkout hospedado, Direct S2S e API compatível com Stripe. Cada entrada aplica o contrato da própria rota. No checkout, o servidor determina Store, montante, moeda e referência da sessão. Links reutilizáveis emitem sessões independentes, com limites e expiração verificados no servidor.

```mermaid
sequenceDiagram
    participant C as Checkout
    participant X as XPAY
    participant D as PostgreSQL
    participant S as Stripe
    C->>X: Solicita pagamento para a sessão
    X->>D: Valida escopo e vincula a transação ao cofre
    X->>S: Cria ou consulta Payment Intent
    S-->>X: Resultado ou próxima ação
    X-->>C: Dados do Payment Intent
    S->>X: Evento assinado
    X->>D: Confere provedor, valor, moeda e estado antes de gravar
    X-->>X: Notifica o merchant quando configurado
```

## Repetições e confirmação

- O checkout guarda o vínculo entre sessão, transação e cofre antes de iniciar a operação externa. Uma repetição usa a mesma transação, com a chave de idempotência persistida pela identidade da operação. Se uma tentativa antiga não puder ser reconciliada com os dados locais, a operação retorna erro de reconciliação.
- O Direct S2S vincula a chave de API à Store e tem uma consulta de estado para reconciliação. Escopo, moeda, valor, método e gateway da tentativa original são verificados antes de repetir.
- O webhook Stripe verifica assinatura, correspondência da transação e valores antes da transição. A confirmação de um pagamento e a liberação de saldo são etapas distintas. A liberação local trabalha com movimentos pendentes da carteira.

Os testes em PostgreSQL isolado dos links, roteamento, tentativas de pagamento e liberações usam dados sintéticos. Os fluxos que exercitam o provedor fazem chamadas simuladas. A ativação de novos provedores ou meios de pagamento exige homologação específica.
