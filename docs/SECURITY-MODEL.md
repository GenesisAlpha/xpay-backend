# Modelo de segurança da autenticação

## Identidade e autorização

A API normaliza o e-mail de novos cadastros, cria o merchant e a carteira inicial em uma transação e deriva o perfil do tier no PostgreSQL. Login, renovação e rotas privadas exigem uma conta ativa. A API verifica a condição da conta e o perfil administrativo em cada requisição autenticada. Um JWT emitido antes de uma suspensão ou rebaixamento de perfil perde o acesso assim que a nova condição é aplicada.

A sessão usa JWT HS256 com validade de 24 horas. A renovação exige um JWT válido e emite outro pelo mesmo contrato da API v3.1. Cada JWT traz uma impressão HMAC vinculada ao hash atual da senha. Trocar ou redefinir a senha invalida os JWTs anteriores para autenticação e renovação. JWTs de versões anteriores que não tenham essa impressão exigem novo login após o deploy.

Contas com senha provisória podem consultar `GET /api/v1/auth/me` e atualizar a senha. As demais rotas privadas retornam `PASSWORD_CHANGE_REQUIRED` até a troca. Aprovação cadastral, elegibilidade financeira, permissões de loja e licença continuam sujeitas aos controles dos módulos correspondentes.

## Senhas e recuperação

A API usa bcrypt e rejeita novas senhas acima de 72 bytes UTF-8 para evitar truncamento. Cadastro e redefinição exigem pelo menos oito caracteres. Troca autenticada e substituição de uma senha provisória exigem pelo menos dez caracteres na API.

A recuperação retorna uma confirmação genérica. O link tem validade de 30 minutos e seu token fica no fragmento da URL, que o navegador não envia na requisição inicial. O frontend também aceita links antigos com token na query, remove o token da barra de endereço e aplica `no-referrer`. A redefinição compara o hash anterior no momento da gravação, permitindo que somente uma requisição consuma o link. A entrega real depende de configuração válida de Resend e de `XPAYMENTS_APP_URL` para o frontend publicado.

## Sessão no navegador

O frontend verifica `/auth/me` após recarregar e bloqueia o painel enquanto a sessão não puder ser verificada. A opção de lembrar o dispositivo usa armazenamento persistente. A escolha padrão dura enquanto a aba mantiver a sessão do navegador. Logout limpa a sessão do navegador. O endpoint de logout é stateless e um JWT previamente copiado permanece válido até expirar, até a troca de senha ou até a conta deixar de estar ativa.

## Evidência local

`scripts/auth.integration.test.ts` exercita o backend com PostgreSQL isolado. Os casos cobrem validação de cadastro, perfil e suspensão da conta, primeiro acesso, renovação invalidada após troca de senha e consumo concorrente de um link de recuperação. O envio externo de e-mail é substituído por uma captura em memória no teste.
