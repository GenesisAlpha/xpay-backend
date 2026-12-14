# XpIA

O assistente contextual cobre integração, onboarding, checkout e operações. A opção XPIA_ENABLED controla o chat generativo via OpenRouter. O corpo de chat é validado e tem limite de taxa e de tamanho. O gateway recebe apenas a pergunta e a orientação de produto definida pelo servidor. A interface dá acesso aos guias mesmo com geração desligada.

```mermaid
flowchart LR
    UI[Ajuda contextual] --> G[Guia determinístico]
    UI --> API[API de chat limitada]
    API -. se habilitada .-> LLM[OpenRouter]
    LLM --> API
```

A configuração de chaves do provedor e políticas de transferência permanece a cargo da operação. Ferramentas autenticadas, acesso a dados do merchant e alteração de estado financeiro pelo assistente aguardam escopo e aprovação separados.
