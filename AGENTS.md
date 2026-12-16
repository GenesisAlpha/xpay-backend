# XPAY backend

Valide migrations apenas em PostgreSQL isolado, com nome xpay_test_* para os ensaios HTTP. Conserve os contratos usados por Stores e integrações externas. Use valores em unidades mínimas na entrada, decimal no armazenamento financeiro e a moeda de origem em cada agregado. Documente mudanças de contrato em APIContract.md e regere openapi.json. Consulte docs/DEPLOYMENT-AND-ROLLBACK.md antes de publicar.
