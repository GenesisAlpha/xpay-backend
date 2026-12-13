# Operação XPAY

| Sinal | Verificação e resposta |
| --- | --- |
| API indisponível | Consulte /api/health e confirme conectividade PostgreSQL. 503 representa dependência indisponível. Compare com o digest da última imagem saudável. |
| Sessão expirada | Repetições com a chave original recuperam a sessão original. Para uma nova tentativa de compra use uma nova chave após confirmar a tentativa anterior. |
| Resposta de provedor ambígua | Preserve o identificador da tentativa. Consulte o mesmo provedor e concilie sem abrir outra cobrança. |
| Saldo indisponível | Compare moeda, WalletMovement e estado de liquidação. Confirme tranche elegível, reserva e agenda antes de qualquer intervenção. |
| Falha de webhook | Verifique assinatura usando o corpo recebido e o resultado das tentativas. Agrupe eventos por transação e estado para evitar processamento repetido. |
| JWT inválido após rollout | Faça novo login. Confirme conta ativa e a obrigação de trocar senha provisória. |
| Falha de portal Cloud | Confirme portas configuradas e verifique os logs localmente. A ligação à AWS exige Tailscale com a identidade autorizada do ambiente. |

Os logs de HTTP guardam método, padrão da rota, duração e código de estado. Acompanhe health degradado, aumento de 5xx, atrasos de webhooks e reconciliações em aberto. Sensores e alertas da infraestrutura real dependem da auditoria do ambiente de produção.

```mermaid
flowchart LR
    A[API] --> H[Health check]
    A --> L[Logs estruturados]
    H --> M[Operação]
    L --> M
    M --> R[Reconciliação ou rollback]
```
