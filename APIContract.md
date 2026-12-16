XPayments API Contract v3.1
Merchant Platform
Base URL
DEV

https://api.xpayments.digital/api/v1

LOCAL VPS

http://127.0.0.1:3001/api/v1
Authentication

Todos os endpoints privados utilizam JWT.

Header

Authorization: Bearer <JWT>

Resposta quando inválido

{
  "success": false,
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Token inválido."
  }
}
Standard Response
Success
{
  "success": true,
  "data": {},
  "meta": {}
}
Error
{
  "success": false,
  "error": {
    "code": "",
    "message": ""
  }
}
AUTH
POST
/auth/login

Body

{
    "email":"merchant@email.com",
    "password":"123456"
}

Response

{
    "success":true,
    "data":{

        "token":"JWT",

        "merchant":{

            "id":"",

            "name":"",

            "email":""

        }

    }

}
DASHBOARD

GET

/analytics/overview

Headers

Authorization Bearer JWT

Response

{
  "success": true,
  "data": {
    "wallet": {
      "totalBalance": 12540.50,
      "availableBalance": 12000.50,
      "currencies": 2
    },
    "transactions": {
      "today": 15,
      "month": 380,
      "total": 5420,
      "successRate": 98.42,
      "volumeToday": 1250.50,
      "volumeMonth": 34580.40
    },
    "recentTransactions": []
  }
}
WALLETS

GET

/wallets

Response

{
    "success":true,

    "data":{

        "wallets":[

            {

                "currency":"EUR",

                "balance":1250,

                "available":1200,

                "reserved":50,

                "type":"fiat"

            }

        ],

        "summary":{

            "totalBalance":1250,

            "totalAvailable":1200,

            "totalReserved":50,

            "currencies":1

        }

    }

}

GET

/wallets/movements

Response

{
    "success":true,

    "data":[

        {

            "id":"",

            "currency":"EUR",

            "amount":100,

            "direction":"in",

            "status":"available",

            "createdAt":""

        }

    ]

}
TRANSACTIONS

GET

/transactions

Query

?page=1

&limit=20

&status=succeeded

&gateway=stripe

&currency=EUR

&reference=ABC

Response

{
    "success":true,

    "data":[

    ],

    "meta":{

        "page":1,

        "limit":20,

        "total":200,

        "pages":10

    }

}

GET

/transactions/stats

Response

{
    "success":true,

    "data":{

        "total":500,

        "approved":490,

        "failed":5,

        "pending":5,

        "successRate":98,

        "volume":240000

    }

}

GET

/transactions/:id

Response

{
    "success":true,

    "data":{

        "id":"",

        "reference":"",

        "amount":100,

        "currency":"EUR",

        "status":"succeeded",

        "gateway":"stripe",

        "method":"card",

        "createdAt":""

    }

}
CHECKOUT
Criar Sessão

POST

/checkout/session

Headers

Authorization

Bearer API_KEY

Envie `amount` como inteiro na menor unidade da moeda (mínimo de 50 unidades).
O link dinâmico devolvido em `checkoutUrl` expira após 30 minutos.
Use uma API key da Store com `payments_write` ou `payments:write`. O ambiente da chave deve corresponder ao do gateway.
A chave opcional `Idempotency-Key` aceita até 255 caracteres. O índice único usa Store, ambiente e SHA-256 da chave.
Uma criação devolve 201. Repetir o mesmo pedido devolve 200 com `idempotent: true` e a sessão original, inclusive após expirar.
Escolha nova chave para um novo pedido. Divergências de referência, montante, moeda, e-mail ou metadados devolvem
`409 CHECKOUT_SESSION_CONFLICT`. Uma sessão antiga em curso com referência coincidente precisa ser reconciliada antes da repetição.
A garantia aplica-se às sessões criadas com a nova versão enquanto persistirem no banco.

Body

{
    "amount":1000,

    "currency":"EUR",

    "reference":"ORDER-001",

    "customerEmail":"customer@mail.com",

    "metadata":{

        "orderId":"123"

    }

}

Response

{
    "success":true,

    "data":{

        "sessionId":"",

        "checkoutUrl":"https://checkout.xpay.expert/pay/SESSION"

    }

}
Carregar Sessão

GET

/checkout/session/:id

O campo `amount` representa o valor exibido na unidade principal da moeda,
por exemplo `10.0` para dez euros e `1000` para mil ienes. Uma Store suspensa
mantém o histórico da sessão, mas deixa de oferecer métodos e a tentativa de
pagamento devolve `403 STORE_INACTIVE` para uma sessão ainda pagável.

Response

{
    "success":true,

    "data":{

        "sessionId":"",

        "storeName":"",

        "amount":10.0,

        "currency":"EUR",

        "reference":"ORDER"

    }

}

### Links fixos e dinâmicos

Os paths abaixo usam o prefixo `/api/v1`. A gestão exige o JWT do merchant
e apenas permite aceder aos seus links e criar links para Stores próprias ativas.
`XPAYMENTS_PAYMENT_LINKS_ENABLED=true` habilita os endpoints em produção após
aplicar a migração e publicar as interfaces compatíveis.

| Método | Path | Resultado |
|---|---|---|
| GET | `/payment-links?page=1&limit=50` | Lista paginada com `items`, `total`, `page` e `limit`. |
| POST | `/payment-links` | Cria um link e retorna 201 com a URL `/l/{code}`. |
| PATCH | `/payment-links/{id}` | Atualiza `name`, `description` ou `active`. |
| GET | `/payment-links/{code}` | Consulta pública do valor, limites, descrição e nome da Store. |
| POST | `/payment-links/{code}/redeem` | Cria uma sessão e retorna 201 com `sessionId` e `expiresAt`. |

Para criar um link, envie `storeId`, `kind`, `name` e a `currency` da Store.
Os montantes são inteiros em unidades mínimas. Um link `dynamic` exige
`amountMinor` e `expiresAt` (ISO 8601) e permite uma única sessão.
Um link `fixed` aceita `amountMinor` ou o par `minAmountMinor` e
`maxAmountMinor`, além dos campos opcionais `expiresAt` e `maxUses`.
`description` é mostrada ao comprador. A gestão retém `externalReference`
sem a devolver no endpoint público.

No resgate, envie `Idempotency-Key` com 16 a 128 caracteres alfanuméricos,
hífens ou sublinhados. Use `{}` para um montante fixo ou envie
`{ "amountMinor": 2500 }` quando o comprador puder escolher um valor dentro
dos limites. Repetir o pedido com a mesma chave e montante retorna a sessão
existente com 200. Uma divergência retorna 409 `REDEMPTION_CONFLICT`.
Cada novo resgate confirmado reserva uma utilização, mesmo se o comprador
abandonar a sessão, e cria uma referência independente. O resgate não inicia
um pagamento. A sessão tem uma duração máxima de 30 minutos, limitada
também pela expiração do link. Links encerrados, esgotados ou de Stores
inativas devolvem 404 para novas sessões. Os resultados da gestão incluem o
total de sessões e as conversões confirmadas.

O dashboard oferece copiar, partilhar e abrir o QR code da URL. A página
`/l/{code}/qr` gera o código localmente para abrir o link de checkout. A
leitura do QR abre a ficha do link e o comprador escolhe quando iniciar a sessão.

PAYMENT API

POST

/payments/charge

Headers

x-api-key

Body

{
    "amount":1000,

    "currency":"EUR",

    "payment_method_types":[

        "card"

    ],

    "metadata":{

        "order_id":"ORDER-1"

    }

}

Response

Stripe PaymentIntent.
