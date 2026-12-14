# XPAY Mission Evolution 003

## Resultado

Este ciclo preparou o ambiente Cloud e entregou uma primeira revisão da landing, da sessão do painel, do checkout, das liquidações e do XpIA. O frontend e o checkout passaram pelo build de produção e por verificações no Chromium com dados sintéticos. A API foi compilada com o cliente Prisma sem motor nativo. As migrations e o SQL de liquidação foram exercitados diretamente em PostgreSQL isolado. A avaliação da API contra o banco via Prisma e a publicação ainda dependem das condições descritas abaixo.

O [inventário inicial](MISSION-003-BASELINE.md) identifica os commits de origem, rotas montadas, módulos, dependências e cinco diagramas. Os três commits iniciais correspondiam à `main` remota. O blueprint público consultado estava em `cda6dd2`. A branch backend `feat/mbway-license-accounts-payouts` em `5f4a439` contém um contrato de integração MBWAY.PRO. O contrato prevê chaves XPAY por Store mantidas no backend do integrador, credenciais de licença próprias do MBWAY.PRO e namespaces distintos para a integração. Ele descreve endpoints futuros e não comprova disponibilidade em produção. Nenhuma configuração dessa branch foi aplicada.

## Entregas

| Área | Estado | Evidência e limite |
| --- | --- | --- |
| Landing | Implementada e testada | Demonstração pública com cenários sintéticos, navegação por teclado e animação ASCII original. Foram verificados cinco tamanhos de tela, pausa manual, redução de movimento e suspensão fora da área visível. |
| Sessão do painel | Implementada e testada | Requisições concorrentes compartilham a renovação do JWT. A nova sessão é persistida e respostas atrasadas preservam a sessão vigente. O servidor ainda exige um token vigente para renovar. |
| Checkout hospedado e incorporado | Implementado e testado com API sintética | O resultado depende do estado confirmado pela API. O iframe usa origem explícita, o SDK valida a janela de origem e a consulta de estado termina em resultado definitivo. Stripe real e política dinâmica de `frame-ancestors` aguardam validação. |
| Links dinâmicos | Parcialmente implementados e verificados | Preservam montantes em unidades mínimas e rejeitam divergências no replay e operações de lojas inativas. Testes de unidade passaram. A deduplicação concorrente e a associação inequívoca entre sessão, transação e webhook seguem pendentes. |
| Links reutilizáveis, invoices e subscrições | Incompletos | Os endpoints e a interface atuais incluem placeholders. O fluxo público de código de link exige persistência, limites e associação segura com sessão e Store. |
| Finance e liquidações | Correção testada em PostgreSQL isolado | A liberação credita apenas movimentos reivindicados pela própria operação. O ensaio executou o SQL de produção com liberações concorrentes e verificou que três movimentos totalizaram €30,06. Também verificou repetição, elegibilidade e rollback. O teste nativo via Prisma fica no CI e aguarda execução. |
| Ledger e payouts | Incompletos | Mantêm-se a estrutura atual de carteiras e movimentos e os pedidos de payout. Permanecem lacunas de partidas dobradas, reserva atômica e confirmação de disponibilidade pelo provedor. |
| Observe e Orchestrate | Incompletos | Existem vistas, integrações e execução compatível com Stripe. O Routing V2 carece de integração com o fluxo financeiro e de tabelas nas migrations atuais. Capacidades de outros provedores e failover precisam de homologação. |
| Free, planos e licenças | Incompletos | O registro e os tiers atuais existem. Faltam catálogo independente, entitlements, licenças múltiplas e regras verificadas de elegibilidade por capacidade e Store. |
| Master Admin | Parcialmente implementado | Há operações persistidas e áreas sintéticas. O [inventário inicial](MISSION-003-BASELINE.md) descreve as fontes e os limites. |
| XpIA | Guia contextual testado. Geração depende do provedor. | O guia cobre onboarding, integração, checkout, pagamentos e operações. O chat exige habilitação explícita. O contrato foi testado com OpenRouter simulado, sem transmitir metadados de identidade. Ferramentas autenticadas e acesso operacional permanecem pendentes. |
| Produção | Aguarda validação | O proxy retornou 403 na leitura dos domínios públicos. Os commits dos deploys e as conexões Vercel, VPS e Supabase não foram verificados. Permanecem necessárias validação, publicação e smoke tests no ambiente autorizado. |

## Decisões de arquitetura

- A demonstração pública usa dados sintéticos e uma implementação ASCII original. A referência comercial exigia comprovação de licença e o vídeo não estava anexado. Os recursos de acessibilidade e desempenho são descritos no sistema de design.
- A liberação de liquidação usa uma única instrução PostgreSQL com `UPDATE ... RETURNING` e crédito agregado. A lógica foi compartilhada entre a liberação administrativa e o job. A ativação do job continua controlada pela configuração existente.
- O checkout mantém o formato histórico de armazenamento do montante durante a transição. O cálculo exato ocorre em unidades mínimas, com validação antes de executar. A reconciliação monetária precisa incluir os restantes endpoints, inclusive Direct S2S em moedas sem casas decimais.
- O bundle web hospeda localmente as fontes Geist licenciadas sob a OFL, provenientes do pacote oficial `geist@1.10.0`. Os dois lockfiles Bun passaram a usar o domínio canônico do npm. CI instala com lockfile congelado e roda os testes de regressão.
- O chat generativo é opcional e separado do guia contextual. A entrada enviada ao provedor consiste na mensagem do usuário e no contexto de produto controlado pelo servidor.

## Verificações

- Os dois builds Next.js e a compilação TypeScript do backend passaram. O backend usou geração sem motor nativo e sem acesso ao banco durante esses checks.
- Passaram 19 smoke tests existentes no backend, três casos de montante, cinco casos de XpIA, três regressões de sessão no frontend e quatro casos de checkout.
- Os dois arquivos SQL de migrations foram aplicados e verificados em transação revertida em PostgreSQL 17.12. Foram criadas 11 tabelas durante o ensaio. O teste de liquidação executado diretamente em PostgreSQL usou um banco isolado adicional.
- As três auditorias dos grafos de dependências de produção retornaram zero alertas para os lockfiles atualizados. A checagem por padrões de chaves Stripe live, OpenAI, OpenRouter, GitHub e PEM em 1.208 objetos textuais acessíveis no histórico local retornou zero candidatos. Essa varredura limitada não cobre outros formatos, dados pessoais, refs externas ou segredos de infraestrutura.
- As capturas da landing, do checkout e do XpIA ficam na área de downloads da tarefa. O checkout e o chat usaram serviços simulados.

## Bloqueios e condições para publicação

1. Revisar e salvar a configuração do Cloud. O domínio `binaries.prisma.sh` retornou 403 para o checksum verificado pelo Prisma. Revalidar o download e executar `prisma generate`, `prisma migrate deploy`, o teste de liquidação via Prisma e `GET /api/health` com banco `up`.
2. Validar os fluxos de usuário no conjunto completo com API e banco locais. No checkout, a próxima validação precisa cobrir a associação sessão-transação-webhook, replays concorrentes e as fronteiras entre Stores. Prover testes de sandbox autorizados antes de qualquer uso de credenciais de pagamento.
3. Confirmar o commit de cada deploy e a autorização das integrações. Somente após os gates de release, executar preview e validação, aprovar a combinação de revisões, publicar e observar smoke tests nos domínios. A publicação da configuração Cloud é separada do deploy das aplicações.
