# Planos, licenças e acesso comercial

Todo merchant ativo recebe o plano **XPAY Free** automaticamente. A primeira versão inclui os recursos `platform.explore` e `demo.payment-intelligence`. O catálogo comercial, as versões e as concessões pertencem a um domínio independente dos tiers administrativos e de risco. A avaliação comercial informa acesso a recursos. KYC/KYB, Store, permissões e provider continuam a determinar a autorização financeira nos pontos de execução existentes.

## Catálogo e vigência

Cada publicação de plano cria uma versão imutável. Uma licença concedida mantém a versão original. O plano Free acompanha a sua versão mais recente. Tipos de comercialização registrados no catálogo incluem Free, trial, compra única, permanente, mensal, anual e por uso. Cobrança, renovação automática, limites medidos e UI de administração permanecem em aberto.

Um merchant pode reunir várias licenças ativas. A avaliação de conta considera o Free e licenças com escopo de merchant. Para avaliar uma Store, inclui também as licenças daquela Store. Stores e merchants precisam estar ativos no escopo consultado. Uma Store de outro merchant responde da mesma forma que uma Store inexistente.

O início da vigência é inclusivo e o fim é exclusivo. Licenças trial exigem data de fim. Uma suspensão pode ser revertida. Uma revogação é definitiva. A publicação, a concessão e cada mudança de estado são registradas na mesma transação que a operação, com autor, alvo, momento e detalhes. O banco rejeita alterações nas versões e no histórico.

## API REST

Todas as rotas exigem JWT. As rotas administrativas verificam no banco se o solicitante é um administrador ativo. Prefixo `/api/v1`.

| Método e caminho | Parâmetros e resultado |
| --- | --- |
| `GET /commercial/plans` | Versão atual de cada plano para o merchant ativo. |
| `GET /commercial/entitlements` | Com `storeId` opcional, devolve `merchantId`, `storeId`, `featureCodes` efetivos e suas fontes em `sources`. |
| `GET /commercial/entitlements/:featureCode` | Com `storeId` opcional, devolve 200 quando o acesso é concedido ou 403 com `FEATURE_NOT_ENTITLED`. |
| `GET /commercial/catalog-export` | Exige `commerce.catalog-export` no escopo do merchant. Exporta produtos desse merchant em JSON e preço como texto decimal. |
| `GET /admin/commercial/plans` | Lista todas as versões publicadas. |
| `POST /admin/commercial/plans` | Publica com `code`, `name`, `billingKind` e `featureCodes`. Devolve 201. |
| `GET /admin/commercial/licenses` | Lista licenças para `merchantId`. |
| `POST /admin/commercial/licenses` | Concede com `merchantId`, `planCode`, `planVersion`, `storeId` opcional e `validFrom` e `validUntil` em ISO 8601 opcionais. Devolve 201. |
| `PATCH /admin/commercial/licenses/:id/status` | Recebe `status` igual a `ACTIVE`, `SUSPENDED` ou `REVOKED`. Reativar licença revogada devolve 409. |
| `GET /admin/commercial/audit` | Lista eventos mais recentes primeiro. |

Listas e exportação aceitam `offset` e devolvem até 100 registros por chamada. Os códigos de feature administráveis nesta versão são `platform.explore`, `demo.payment-intelligence` e `commerce.catalog-export`.

### Publicar uma versão de plano

```json
{
  "code": "COMMERCE_TRIAL",
  "name": "Commerce Trial",
  "billingKind": "TRIAL",
  "featureCodes": ["commerce.catalog-export"]
}
```

### Conceder uma licença

```json
{
  "merchantId": "5dd67c09-326a-4c8b-9c26-fbe529ade779",
  "planCode": "COMMERCE_TRIAL",
  "planVersion": 1,
  "validUntil": "2027-01-31T23:59:59Z"
}
```

## Validação em PostgreSQL

Aplique as migrações em um banco de teste. Com a configuração local de Prisma e JWT para esse banco, rode `npx tsx --test scripts/commercial-access.test.ts`. A suíte usa fixtures sintéticas e cobre Free, autorização de admin, versionamento concorrente, escopos e isolamento, vigência, suspensão, revogação, exportação e imutabilidade do histórico.
