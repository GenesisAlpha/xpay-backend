# XPAY Backend

API Express e PostgreSQL para autenticação, Stores, checkout, pagamentos e gestão operacional. Os clientes são os repositórios xpay-frontend e xpay-checkout.

Use Node 20, npm ci e npm run prisma:generate. Em ambiente local, prepare a conexão PostgreSQL e as chaves próprias de desenvolvimento com base em .env.example. Execute npm run db:migrate:deploy para aplicar migrations e npm run dev para iniciar a API. GET /api/health verifica a ligação ao banco. O Cloud pode usar o fluxo de instalação WebAssembly local documentado na entrega.

- [Contrato da API](docs/API-REFERENCE.md)
- [Arquitetura](docs/ARCHITECTURE.md)
- [Relatório de entrega](docs/FINAL-PLATFORM-REPORT.md)
- [Publicação](docs/DEPLOYMENT-AND-ROLLBACK.md)

## Release Mission 003

A avaliação visual e a homologação financeira têm gates separados. Consulte o [relatório final](docs/releases/FINAL-MISSION-003-REPORT.md) e o [handover técnico para a AtlasDesk-AWS](docs/releases/MISSION-003-HANDOVER.md).
