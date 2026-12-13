# Testes da Mission Evolution 003

| Área | Evidência |
| --- | --- |
| Backend | Compilação TypeScript e 19 smoke tests. |
| Banco | Aplicação de todas as migrations num PostgreSQL 17.12 isolado. |
| Autenticação | HTTP real com banco para registo, status, primeiro acesso e recuperação. Resend simulado. |
| Pagamentos | Testes de sessão, concorrência e replays, precisão de moeda, isolamento de Store, configuração de ambiente e webhooks. Stripe simulado localmente. |
| Finance | Liquidação concorrente e reserva/cancelamento de payouts concorrentes em PostgreSQL. |
| Commerce | Criação, resgate, limite e desativação de links via HTTP real. Criação e QR no navegador. |
| Observer | Importação CSV sintética concorrente, deduplicação, Store e ausência de efeitos financeiros em PostgreSQL. |
| Licenças | Free, escopo de Store, versionamento, revogação e exportação sob licença em PostgreSQL. Exercício de administração e merchant no navegador. |
| Frontend e checkout | Builds de produção e 3 testes de sessão e 7 de checkout em Bun. |
| Navegador | Landing em cinco tamanhos, controlo da animação, navegação por teclado, ausência de chamadas financeiras na DEMO e axe automático em duas larguras. Checkout com API sintética, autenticação, painéis e XpIA contextual exercitados. |

Os ensaios PostgreSQL neste Cloud usaram o motor Prisma WebAssembly oficial do pacote npm e o adaptador PostgreSQL. O CI tem uma execução equivalente com motor nativo e Prisma Migrate. O download do checksum nativo foi recusado pelo proxy durante o ensaio do Docker. Os provedores e a infraestrutura de produção exigem validação separada.
