# Matriz de integrações de pagamento

A configuração é específica da Store e do merchant. Para homologar um método, verifique a conta do provedor autorizada, o país, a moeda, o ambiente, o contrato e o comportamento observado em sandbox.

| Integração | Operações implementadas nesta base | Evidência desta revisão |
| --- | --- | --- |
| Stripe no checkout | Seleção do cofre pela Store, criação/consulta de Payment Intent e tratamento de eventos assinados. O cliente recebe os dados necessários ao fluxo do provedor. | Testes locais de roteamento, isolamento de tentativas e associação de eventos com respostas Stripe simuladas. |
| Stripe no Direct S2S | Criação/consulta e retorno do estado/ação aplicável à transação. API key vinculada à Store. | Replays e isolamento verificados localmente no teste de pagamentos. |
| API compatível com Stripe | Criação, consulta, atualização, cancelamento e captura de Payment Intent e rota de reembolso. | Contratos e código inspecionados. A homologação dessas operações pelo provedor permanece pendente. |
| Resolvedor multiprovedor V2 | Serviço experimental de seleção por regra e conexões. | Código existente. Integração com caminhos de execução e migrations de conexões pendentes. |

O checkout aceita regras para cartão, Multibanco, MB WAY, Bizum, Apple Pay, Google Pay, PIX, Klarna, Bancontact, BLIK, EPS e Amazon Pay conforme a lista do adaptador. O catálogo permite configurar rotas. A habilitação efetiva de cada meio precisa de verificação por conta, moeda, país e ambiente.

```mermaid
flowchart LR
    Config["Regra da Store"] --> Adapter["Adaptador da aplicação"]
    Adapter --> Account["Conta autorizada no provedor"]
    Account --> Verified["Elegibilidade verificada no sandbox"]
```

A revisão local não verificou credenciais reais, cobertura geográfica, preços, limites contratuais, reembolsos reais, liquidações pelo provedor ou payouts. A presença de uma chave no cofre e a configuração ativa indicam um estado da aplicação.
