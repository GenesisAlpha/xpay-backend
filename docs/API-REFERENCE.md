# Referência da API XPAY

[OpenAPI](../openapi.json) enumera os endpoints montados no Express, com a origem do handler e autenticação prevista. Regere o inventário com `node --import tsx scripts/generate-openapi.ts`. O [contrato](../APIContract.md) detalha os formatos e exemplos. Rotas com resposta genérica no inventário requerem consulta ao handler para schemas, permissões e erros específicos.

| Superfície | Contrato |
| --- | --- |
| Auth | JWT de sessão em Authorization. O estado da conta, tier e credenciais vigentes são verificados por pedido privado. |
| Checkout | POST /api/v1/checkout/session com API key da Store. O montante inteiro usa unidades mínimas. Repetição com mesma chave e corpo devolve a sessão original. O GET da sessão entrega valor para apresentação e estado. |
| Direct | API key com escopo de pagamento. Valores em unidades mínimas. Replays amarrados à Store, montante, moeda e tentativa. |
| Webhooks | Preserve corpo original. A Stripe assina o webhook de entrada. A XPAY assina notificações de saída com HMAC SHA-256 no cabeçalho x-xpay-signature quando há segredo montado na Store. |
| Payment Links | JWT para administrar. Código público e chave de resgate para criar sessão. |
| Licenças | JWT e ownership. Operações de concessão e revogação exigem administrador ativo. |
| Observer | JWT e Store da conta. Importação e consulta DEMO, protegidas por configuração. |
| Finance | JWT e ownership. Saldo disponível, reservado e pendente têm significado distinto. |

Consulte o guia de integração na plataforma em /doc, incluindo exemplos de checkout, chaves da API, webhooks e recuperação de erros.
