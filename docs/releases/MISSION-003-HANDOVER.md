# XPAY · Handover técnico para AtlasDesk-AWS

**13 de dezembro de 2026 · Infrastructure Update 001 · Mission 003**

Este documento fixa os SHAs de código validados inicialmente. Os commits posteriores de consolidação estão na mesma branch. Consulte o [relatório final](FINAL-MISSION-003-REPORT.md) para os gates de integração e publicação.

## Decisão operacional

A próxima etapa é validar a versão candidata **em staging na AtlasDesk-AWS**, com PostgreSQL separado, dados sintéticos e provedores simulados ou contas de teste autorizadas. A promoção da release financeira, o merge dos PRs e alterações à produção ficam suspensos até essa validação. MBWAY.PRO, PiXBrasil e os restantes produtos ficam fora da intervenção.

## Revisões candidatas

Todos os repositórios canónicos estão na GenesisAlpha. A branch `mission-003-gold` preserva as revisões abaixo e o histórico de consolidação.

| Componente | SHA candidato em `mission-003-gold` | SHA atual de `main` no GitHub | PR transferido |
| --- | --- | --- | --- |
| Backend | `e5b4f89fc4a379600c3dcad8afa27dc16da974fb` | `34554c5695c5a49a6b8a313a3b63750591144e13` | [GenesisAlpha/xpay-backend #2](https://github.com/GenesisAlpha/xpay-backend/pull/2) |
| Frontend | `db40866b2be1f3bbea04d814de73f54eb35c2483` | `c55bec38acff2ed5418316ad0629c215cd4144b1` | [GenesisAlpha/xpay-frontend #1](https://github.com/GenesisAlpha/xpay-frontend/pull/1) |
| Checkout | `85772733ceeece501352ea5f0e1ebe23daa18e09` | `ca3d75874729d144a299ed4427e32c62beb2c107` | [GenesisAlpha/xpay-checkout #1](https://github.com/GenesisAlpha/xpay-checkout/pull/1) |

Os PRs estão abertos em rascunho, com destino `main`. Cada candidato descende da `main` do respetivo repositório. Os SHAs de `main` identificam os commits remotos, cuja correspondência com os deployments ativos ainda precisa de confirmação no ambiente de operação.

Segundo a atualização de infraestrutura, frontend e checkout foram recriados na [equipa ORBIA da Vercel](https://vercel.com/orbia7), com produção a seguir `main`. Os PRs transferidos ainda mostram o check Vercel histórico “Account is blocked”. A API de deployments do GitHub não devolveu registos da `main` para os repositórios transferidos. Confirme na ORBIA que os projetos estão ligados aos repositórios GenesisAlpha, valide o SHA dos deployments atuais e verifique os novos previews apenas quando existir uma API de staging. O proxy do Cloud devolveu HTTP 403 ao tentar estabelecer a ligação HTTPS aos domínios públicos, inclusive na repetição fora do sandbox. Esse resultado é do proxy. O Cloud também não apresenta uma ligação Tailscale configurada para a AtlasDesk-AWS.

## Estado da validação

| Área | Evidência confirmada para os SHAs candidatos | Em falta |
| --- | --- | --- |
| Backend | GitHub Actions passou a compilação TypeScript, geração Prisma nativa, migrations em PostgreSQL isolado, smoke tests, integração e build Docker. A execução local anterior registou 19 smoke tests e 28 casos de integração e regressão. | Instalação e teste na AtlasDesk-AWS, schema efetivo, reverse proxy, secrets e serviços externos. |
| Frontend | Build e testes de sessão passaram no GitHub Actions. O Chromium local verificou a landing, a DEMO, teclado e pausa de movimento. O axe local não apresentou violações automáticas nas três abas nas larguras ensaiadas. | Preview da ORBIA apontado ao backend de staging e teste dos utilizadores em toda a pilha. |
| Checkout | Build e sete testes passaram no GitHub Actions. O navegador local cobriu checkout hospedado e incorporado, confirmação pela API e resgates de links em PostgreSQL isolado. | Validação de TLS, CORS e origens autorizadas nas URLs de staging e homologação de provedores por Store. |
| Segurança e dependências | As auditorias npm e Bun da entrega anterior devolveram zero alertas nas dependências de produção. | Rever segredos, logs, acessos e isolamento no ambiente definitivo. |

Os ensaios anteriores usaram dados sintéticos e gateways simulados. A construção Docker no GitHub Actions validou o Prisma nativo. O Cloud local usa o Prisma WebAssembly para trabalho de desenvolvimento. Use a imagem nativa validada para staging. Preserve a verificação de certificados e checksums.

[Execução backend](https://github.com/GenesisAlpha/xpay-backend/actions/runs/49154689450) · [Execução frontend](https://github.com/GenesisAlpha/xpay-frontend/actions/runs/49154392311) · [Execução checkout](https://github.com/GenesisAlpha/xpay-checkout/actions/runs/49154391738)

## PostgreSQL e migrations

Valide a identidade das ligações de aplicação e de migração antes de qualquer comando de escrita. Compare a base, o servidor PostgreSQL e o estado de `_prisma_migrations` com o inventário do ambiente de staging. A `DIRECT_URL` tem de apontar ao mesmo destino lógico de `DATABASE_URL` e oferecer ligação direta para DDL.

| Ordem | Migration nova face à `main` | Efeito e verificação |
| --- | --- | --- |
| 1 | `20261208_bind_checkout_transaction` | Adiciona `transactions.checkout_session_id`, associação opcional e única. Preserve transações anteriores e reconcilie associações ambíguas antes de repetir cobranças. |
| 2 | `20261213_add_commercial_licenses` | Cria planos versionados, licenças, histórico e índice composto de ownership da Store. Regista a versão inicial de XPAY Free. Verifique permissões de DDL, constraints e triggers. |
| 3 | `20261213_add_observer_fixtures` | Cria a tabela de observações CSV sintéticas e deduplicação por Store, provedor e ID externo. |
| 4 | `20261213_add_payment_links` | Cria links de pagamento e associação opcional às sessões. Acrescenta a chave única de resgate. As URLs existentes dependem do endereço do checkout. |
| 5 | `20261213_checkout_idempotency` | Acrescenta o ambiente da API key e o hash de idempotência à sessão. O índice único usa Store, ambiente e hash. |

`0_init` e `20261207_add_must_change_password` já constam na `main`. Numa base nova, a ferramenta aplica as sete migrations versionadas em ordem. Numa base existente, deixe o Prisma determinar o conjunto pendente. Se uma base preenchida não tiver histórico, apresentar drift ou tiver uma migration incompleta, pare e reconcilie o histórico com o DBA antes de avançar. Preserve o backup e o resultado do ensaio de restauro. Não faça baseline por suposição. Uma staging baseada em dados migrados exige cópia sanitizada e autorização de acesso a esses dados.

[SQL e esquema Prisma no SHA candidato](https://github.com/GenesisAlpha/xpay-backend/tree/e5b4f89fc4a379600c3dcad8afa27dc16da974fb/prisma)

## Variáveis de ambiente

### Novas na Mission 003 em relação à `main`

| Nome | Finalidade |
| --- | --- |
| `XPAYMENTS_PAYMENT_LINKS_ENABLED` | Habilita gestão, consulta pública e resgate de links. Manter desligada na produção atual. Em staging, ativar apenas durante o teste de integração dos três componentes. |
| `XPAYMENTS_OBSERVER_DEMO_ENABLED` | Habilita importação e consulta de CSV sintético por Store. Manter desligada fora do ambiente de demonstração. |

### Variáveis existentes a validar no destino

| Componente | Nomes | Finalidade |
| --- | --- | --- |
| Backend | `DATABASE_URL`, `DIRECT_URL` | Ligação de runtime e ligação direta de migrations ao PostgreSQL de staging. |
| Backend | `JWT_SECRET`, `ENCRYPTION_MASTER_KEY` | Assinatura de sessões e cifragem do cofre. Use chaves próprias de staging e credenciais de gateway preparadas para esse cofre. |
| Backend | `CHECKOUT_BASE_URL`, `XPAYMENTS_APP_URL`, `CORS_ORIGINS` | Endereço usado nas sessões e links, endereço dos fluxos de conta e origens web autorizadas. Defina explicitamente as origens de staging na API. |
| Backend | `NODE_ENV`, `PORT` | Modo do processo e porta interna da API. A imagem usa o modo de produção e inclui health check. |
| Backend | `XPAYMENTS_SETTLEMENT_CRON_ENABLED`, `XPIA_ENABLED` | Liquidação automática e chat generativo opcionais. Manter desligados no ensaio inicial. |
| Backend | `STRIPE_WEBHOOK_SECRET`, `STRIPE_API_BASE` | Verificação do webhook de teste e endereço opcional do simulador Stripe. Fora de simulação, o endereço artificial deve ficar ausente. Sem credenciais live. |
| Backend | `RESEND_API_KEY`, `XPAYMENTS_MAIL_FROM` | Entrega de mensagens de recuperação. Use integração de teste controlada quando esse fluxo for validado. |
| Frontend | `NEXT_PUBLIC_API_URL` | URL da API de staging usada no build do preview. |
| Checkout | `NEXT_PUBLIC_API_URL`, `API_URL`, `NEXT_PUBLIC_SITE_URL` | Endereços da API para navegador e servidor Next e endereço canónico do checkout de staging. |
| Apenas testes | `XPAY_TEST_DATABASE_URL` | Banco descartável e migrado para os testes de integração. |

Separe as configurações Preview e Production na ORBIA. Aponte os dois previews à mesma API de staging, incluindo chamadas do servidor Next. Preserve os valores de produção. Use um hostname HTTPS estável para o checkout de staging durante o ensaio, de forma a validar links, mensagens de iframe e recuperação.

## Alterações de API e compatibilidade

Os caminhos abaixo estão sob `/api/v1`, exceto onde indicado.

| Fluxo | Alteração de contrato e efeito operacional |
| --- | --- |
| Autenticação e refresh | JWTs agora estão vinculados à credencial atual e o backend relê estado e tier da conta. Sessões emitidas antes da atualização exigem novo login. Senhas provisórias só podem consultar a conta e iniciar a alteração da senha. Valide recuperação, suspensão e primeiro acesso com os dois clientes. |
| `POST /checkout/session` | Recebe inteiro em unidades mínimas com API key de Store e escopo de escrita. Nova sessão devolve 201. Repetição idêntica com `Idempotency-Key` devolve a mesma sessão com 200, mesmo após expirar. Divergência de campos devolve 409. O escopo inclui Store e ambiente. A API key de teste ou live deve corresponder ao ambiente do gateway. |
| `GET /checkout/session/{sessionId}` e início de pagamento | A API entrega o valor para apresentação na unidade principal. O checkout usa o estado confirmado pela API. Uma sessão própria liga-se a uma única transação. A seleção do gateway continua condicionada à Store e aos métodos disponíveis. |
| `POST /payments/charge`, `GET /payments/transactions/{id}` | Valor de criação em unidades mínimas. A reconciliação por ID exige a API key da Store. Repetições incompatíveis e casos ambíguos podem devolver 409. Consulte a tentativa original antes de iniciar outro pedido perante timeout. Analise valores históricos por moeda, especialmente JPY. |
| `POST /payments/webhooks/stripe` | Verifica assinatura, identidade da tentativa, provedor, moeda e valor. O crédito depende da transição válida e do vínculo à transação. O webhook de saída inclui `merchant_reference`, mantém `x-xpay-signature` e pode manter o cabeçalho legado para integração. Valide os dois lados com eventos assinados sintéticos. |
| `/payment-links` | Gestão autenticada e resgate público idempotente mediante flag. Inclui `GET /payment-links/{code}` e `POST /payment-links/{code}/redeem`. O checkout candidato hospeda `/l/{code}` e `/l/{code}/qr`. O resgate cria sessão sem iniciar uma cobrança. |
| `/commercial`, `/admin/commercial`, `/observer` | Planos Free, direitos por merchant ou Store, operações de licença com auditoria e Observer isolado para CSV sintético. A flag do Observer protege `POST /observer/import` e `GET /observer/observations`. |
| `/stores/{storeId}/routing-preview`, `/analytics/overview?currency=...` | A simulação inspeciona a rota configurada e o escopo do cofre. A consulta filtrada usa uma moeda, montante nativo e comissões registadas. Preserve o formato legado quando a moeda não for pedida. |
| `/admin/settlements/release`, `/payout-requests` | Liberação atómica de movimentos elegíveis. A submissão `POST /payout-requests/{id}/request-manager` reserva disponível. O cancelamento devolve a reserva marcada uma vez. Submissão é revisão interna e não ordena transferência bancária. |

**Compatibilidade.** Valide primeiro a API candidata com clientes `main` em ambientes temporários, se a publicação futura exigir uma janela com versões mistas. Em seguida, valide a combinação dos três SHAs da tabela. O frontend candidato usa os novos contratos de analytics, routing, licenças, Observer e links. O checkout candidato depende do estado da sessão, da nova associação financeira e dos endpoints de resgate quando a flag está ativa. Publicar apenas os clientes com a API antiga deixa essas funcionalidades indisponíveis. Publicar apenas a API também exige confirmar que as chaves dos clientes legados têm escopo e ambiente válidos. Preserve a versão web anterior e os fluxos de checkout existentes até conciliar as sessões em curso.

[Contrato detalhado](https://github.com/GenesisAlpha/xpay-backend/blob/e5b4f89fc4a379600c3dcad8afa27dc16da974fb/APIContract.md) · [OpenAPI](https://github.com/GenesisAlpha/xpay-backend/blob/e5b4f89fc4a379600c3dcad8afa27dc16da974fb/openapi.json) · [Modelo de autenticação](https://github.com/GenesisAlpha/xpay-backend/blob/e5b4f89fc4a379600c3dcad8afa27dc16da974fb/docs/SECURITY-MODEL.md)

## Deployment de staging na AtlasDesk-AWS

1. **Inventariar os destinos.** Aceda pelo Tailscale autorizado. Identifique a aplicação, os containers, as portas, o reverse proxy, os domínios, o PostgreSQL e os backups em uso. Registe o SHA e o digest da imagem em execução e os IDs dos deployments web. Reserve porta e nome de container distintos para staging. Mantenha o staging acessível apenas aos operadores e à infraestrutura autorizada. Confira a origem dos backups e a separação de outros produtos no host.
2. **Fixar a revisão.** Prepare um checkout dedicado à validação no repositório canónico. Use o SHA completo do backend. Verifique o SHA antes de construir. Selecione a imagem aprovada pelo CI ou reconstrua com o Dockerfile versionado e registe o ID e digest disponível. Evite o procedimento histórico `scripts/deploy-vps.sh` nesta etapa. Ele ainda referencia o owner antigo, segue a `main` e pode fazer seed no primeiro boot.
3. **Preparar a base.** Use uma base distinta. Verifique o destino de `DATABASE_URL` e `DIRECT_URL`, credenciais com âmbito do ambiente, espaço e backup restaurável. Use a mesma versão principal de PostgreSQL prevista para o serviço quando possível. Em caso de restauro de base sanitizada, compare o schema e o histórico antes de aplicar migrations.
4. **Migrar em operação única.** Com a imagem candidata e o ficheiro privado do ambiente de staging, execute `./node_modules/.bin/prisma migrate status`. Confirme que o resultado lista apenas migrations esperadas como pendentes. Execute `./node_modules/.bin/prisma migrate deploy` uma única vez e repita `migrate status`. Use a ligação direta. Sem seed do ambiente definitivo, sem `migrate reset` e sem `db push`. Num banco novo, crie apenas fixtures e acessos de teste autorizados.
5. **Iniciar a API candidata.** Ligue a API isolada à base de staging e faça bind do host em loopback através do runtime, numa porta distinta da API ativa. Se houver reverse proxy de staging, valide TLS e bloqueio de acesso indevido. Confira `GET /api/health` com HTTP 200 e `checks.database.status=up`. Examine os logs sanitizados. Mantenha desligados cron, provedores live e envios externos até ao teste aplicável.
6. **Construir e verificar os previews na ORBIA.** Crie os previews a partir dos SHAs candidatos após preparar as variáveis Preview. Confirme o SHA e o projeto de cada deployment. Evite ligar a versão candidata aos serviços financeiros de produção. Teste HTTPS, CORS, origem do iframe e geração de links para o hostname de staging.
7. **Executar os ensaios abaixo.** Publique uma nota de validação com SHAs, digest, migrations, destino confirmado sem segredos, horas, resultados e plano de recuperação ensaiado. Aguarde autorização antes de marcar os PRs como prontos ou promover qualquer versão para produção.

### Comandos de referência para a VPS

Execute no diretório dedicado ao backend de staging. As variáveis de operação abaixo só identificam a revisão, a imagem, o container, a porta e um ficheiro de configuração privado. Escolha um nome e uma porta livres no inventário. O bloco de migração só deve ser executado depois de validar o destino da base e o backup.

```bash
xpay_staging_sha=e5b4f89fc4a379600c3dcad8afa27dc16da974fb
xpay_staging_image="xpay-backend-staging:${xpay_staging_sha}"
git fetch --no-tags origin mission-003-gold &&
  test "$(git rev-parse FETCH_HEAD)" = "$xpay_staging_sha" &&
  git checkout --detach "$xpay_staging_sha" &&
  docker build --label "org.opencontainers.image.revision=$xpay_staging_sha" \
    --tag "$xpay_staging_image" . &&
  docker image inspect --format '{{.Id}}' "$xpay_staging_image"
```

Defina `xpay_staging_env_file` com o caminho do ficheiro privado de staging e confirme o conteúdo por um canal seguro. Leia primeiro o estado das migrations. O Prisma pode devolver um código diferente de zero quando tem migrations pendentes.

```bash
test -f "${xpay_staging_env_file:?ficheiro privado de staging}"
docker run --rm --env-file "$xpay_staging_env_file" "$xpay_staging_image" \
  ./node_modules/.bin/prisma migrate status
```

Se o estado corresponder ao plano e a base for exclusivamente de staging, aplique e verifique.

```bash
docker run --rm --env-file "$xpay_staging_env_file" "$xpay_staging_image" \
  ./node_modules/.bin/prisma migrate deploy &&
docker run --rm --env-file "$xpay_staging_env_file" "$xpay_staging_image" \
  ./node_modules/.bin/prisma migrate status
```

Inicie a API com a porta interna da imagem e a porta de loopback reservada. Use a rede Docker de staging quando o PostgreSQL ou simulador estiver em outro container. Ajuste essas opções de rede antes de executar o comando. Se já existir um container com o nome escolhido, o Docker recusa o arranque. Inspecione-o antes de qualquer substituição.

```bash
docker run -d --name "${xpay_staging_container:?nome do container de staging}" \
  --env-file "$xpay_staging_env_file" \
  --publish "127.0.0.1:${xpay_staging_port:?porta de staging}:8084" \
  "$xpay_staging_image"
curl --fail --silent --show-error --max-time 10 \
  "http://127.0.0.1:$xpay_staging_port/api/health" |
  jq -e '.checks.database.status == "up"'
```

Confirme que a configuração privada usa a porta interna da imagem ou adapte o mapeamento e o health check em conjunto. Os comandos são referência para o agente da VPS e não foram executados contra a AtlasDesk-AWS neste ciclo.

### Checklist de aceitação em staging

- Login, registo, sessão antiga a pedir novo login, suspensão, troca da senha provisória e recuperação com destino de teste.
- Isolamento de Stores com duas contas de teste. API key de teste aceite na Store certa, escopo inválido e ambiente incompatível rejeitados. Repetições concorrentes preservam a sessão e divergências devolvem 409.
- Checkout direto e incorporado. Confirme EUR e JPY, método elegível, estado de API, origem do iframe, recusa de webhook de teste incompatível e um único crédito sob repetição do evento previsto.
- Links fixos e dinâmicos. Com a flag ativa apenas em staging, valide resgate, QR, repetição, limite de utilizações, montante fora da faixa e inativação. Confira o comportamento com a flag desligada.
- Free/licenças e Observer. Verifique autorização por merchant/Store, histórico de licença e deduplicação de CSV sintético sem alterações de carteira.
- Financeiro. Com fixtures, confirme diferença entre saldo contabilizado, pendente, disponível e reservado. Valide liberação concorrente, submissão/cancelamento de payout e reconciliação de uma tentativa em curso com a mesma identificação.
- Compare dados e logs depois dos ensaios. Registe diferenças antes de considerar a candidata aprovada.

### Produção futura, condicionada à aprovação

Prepare o restauro testado, a revisão anterior da API e os IDs dos deployments web. Alinhe o corte de tráfego de escrita, a reconciliação de sessões e a entrega de webhooks. Evite executar duas versões financeiras com a mesma base e o mesmo tráfego de escrita. Aplique as migrations autorizadas uma vez e valide a API. Só depois promova as versões web coordenadas na ORBIA. Confirme as três revisões, health, autenticação, CORS e smoke tests acordados. Ative flags de forma separada após validar a combinação que as usa.

## Rollback e reconciliação

1. Guarde a versão, os logs sanitizados, o último backup verificável e a janela de alterações. Em staging, restaure a imagem e os previews anteriores. Em produção, aplique o plano de reversão autorizado e desligue as funcionalidades ativadas no rollout.
2. As novas tabelas e colunas são aditivas. Reverter código é diferente de reverter operações registadas. Preserve o schema migrado enquanto for compatível e mantenha os dados. Evite executar DDL reverso em produção como resposta inicial.
3. Se o corte já tiver recebido pagamentos, sessões, webhooks de sucesso, liberações ou pedidos de saque, interrompa novas operações afetadas e reconcilie antes de permitir que uma versão anterior escreva sobre o mesmo estado. Associe referências, sessão, Store, moeda, identidade do provedor, movimentos e reservas. A revisão antiga desconhece alguns vínculos e reservas novos.
4. Se precisar validar uma restauração ou recuperação para um ponto no tempo, faça-o numa base separada primeiro. Compare esse estado com os eventos ocorridos após o backup. O restauro por cima da base ativa exige aprovação e um plano para as operações confirmadas no intervalo.
5. Confirme health, TLS, origens, login, acesso a Stores e leituras financeiras após a reversão. Prepare acesso para novo login. As regras de troca de senha e validade da sessão dependem da revisão ativa.

## Limites e pendências

- Validação na AtlasDesk-AWS, inventário de DNS, proxy e TLS, destino PostgreSQL, gestão de segredos, backups restauráveis, logs e alertas.
- Confirmação dos projetos e dos previews da nova ORBIA com o backend de staging. Os checks Vercel transferidos não demonstram o estado atual da equipa.
- Homologação por Store, método, provedor e moeda. Falhas ambíguas e caminhos de reembolso e chargeback precisam de reconciliação operacional. O roteamento alternativo automático e a integração do resolvedor experimental seguem em aberto.
- Payouts têm reserva e cancelamento locais. Execução bancária, beneficiários e conciliação de extratos seguem pendentes. O cron legado usa dias corridos, enquanto a indicação da interface considera dias úteis. Manter o cron desligado até validar a política com a operação.
- Contabilização em partidas dobradas, reconciliação de tarifas e tratamento histórico de moedas fora da escala prevista ainda exigem trabalho. Observer nesta revisão é demonstrativo. Faturação, renovação e medição comercial ainda não estão integradas.
- Nenhuma alteração foi aplicada à VPS, à Vercel, aos deployments de produção ou ao código dos restantes produtos nesta etapa.

## Critérios GO / NO GO

| Gate | GO | NO GO |
| --- | --- | --- |
| Integrar backend em main | CI aprovado, versão inspecionada e confirmação operacional de que escrever em main não dispara deployment ou migrations na AtlasDesk-AWS. | Qualquer automação de produção desconhecida ou ativa sem isolamento. O CI versionado usa PostgreSQL descartável. A listagem dos webhooks externos devolveu 403 à integração GitHub. |
| Avaliação visual ORBIA | Projeto e equipa confirmados, Preview ligado explicitamente à API autorizada de staging ou a endpoints sintéticos isolados, URL verificada no navegador. | Conta ou destino da Vercel por confirmar. Defaults de URLs dos clientes podem apontar à API pública caso Preview não seja configurado. |
| Promover frontend | Login, registo e operações existentes verificados contra o backend publicado. Features dependentes do backend candidato ficam explicitamente indisponíveis ou em DEMO isolada. | Qualquer regressão de autenticação, operações reais ou dados financeiros. |
| Promover checkout | Compatibilidade integral com a API publicada e validação de sessão, métodos, iframe, confirmação, origem e integrações. | Compatibilidade parcial ou desconhecida. A main do backend anterior não expõe o resgate de links requerido pelo checkout candidato. |
| Promover release financeira | Staging na AtlasDesk-AWS aprovado com backup/restauro ensaiado, conciliação e rollback verificados e autorização de promoção. | Staging pendente, dúvidas de dados, gateway ou reconciliação, ou risco para produtos fora do escopo. |
