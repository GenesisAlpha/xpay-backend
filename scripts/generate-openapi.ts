import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

const project = resolve(__dirname, '..');
const routeMethods = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head']);
const sources = new Map<string, ts.SourceFile>();
const matches = new Map<string, { method: string; path: string; source: string }>();

function sourceFile(path: string) {
  const existing = sources.get(path);
  if (existing) return existing;
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  sources.set(path, file);
  return file;
}

function findRouter(file: ts.SourceFile, identifier: string) {
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const modulePath = statement.moduleSpecifier.text;
    if (!modulePath.startsWith('.') || !modulePath.endsWith('.routes')) continue;
    const clause = statement.importClause;
    const resolved = resolve(dirname(file.fileName), modulePath + '.ts');
    if (clause?.name?.text === identifier) {
      const imported = sourceFile(resolved);
      const exported = imported.statements.find(ts.isExportAssignment);
      if (exported && ts.isIdentifier(exported.expression)) {
        return { file: imported, name: exported.expression.text };
      }
      throw new Error(`Cannot resolve default router ${modulePath}`);
    }
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      const binding = clause.namedBindings.elements.find(element => element.name.text === identifier);
      if (binding) return { file: sourceFile(resolved), name: binding.propertyName?.text ?? identifier };
    }
  }
  return { file, name: identifier };
}

function walk(file: ts.SourceFile, name: string, prefix: string) {
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
    const { expression, arguments: args } = statement.expression;
    if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression)
      || expression.expression.text !== name || !args[0] || !ts.isStringLiteral(args[0])) continue;

    const method = expression.name.text;
    const rawPath = (prefix + args[0].text).replace(/\/$/, '') || '/';
    if (method === 'use') {
      for (const argument of args.slice(1)) {
        if (ts.isIdentifier(argument)) {
          const router = findRouter(file, argument.text);
          walk(router.file, router.name, rawPath === '/' ? '' : rawPath);
        }
      }
    } else if (routeMethods.has(method)) {
      const path = rawPath.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}');
      const key = `${method.toUpperCase()} ${path}`;
      const source = `${relative(project, file.fileName)}:${file.getLineAndCharacterOfPosition(statement.getStart()).line + 1}`;
      // Express dispatches the first registered handler for overlapping paths.
      if (!matches.has(key)) matches.set(key, { method, path, source });
    }
  }
}

type Details = { summary: string; description?: string; statuses?: Record<string, string> };
const details: Record<string, Details> = {
  'GET /api/health': {
    summary: 'Consultar disponibilidade da API e do banco',
    statuses: { 200: 'API e banco disponíveis.', 503: 'API ativa com banco indisponível.' }
  },
  'POST /api/v1/auth/login': {
    summary: 'Iniciar sessão de merchant ativo',
    description: 'Recebe email e password. A resposta retorna data.token e data.merchant.',
    statuses: { 200: 'Sessão criada.', 401: 'Credenciais inválidas ou conta indisponível.', 429: 'Limite de requisições.' }
  },
  'POST /api/v1/auth/register': {
    summary: 'Registrar merchant e wallet inicial',
    description: 'Recebe email, name, password e companyName opcional.',
    statuses: { 201: 'Merchant registrado.', 400: 'Dados inválidos ou e-mail indisponível.', 429: 'Limite de requisições.' }
  },
  'POST /api/v1/auth/refresh': {
    summary: 'Renovar JWT vigente',
    description: 'Recebe refreshToken com o JWT vigente da sessão.',
    statuses: { 200: 'JWT renovado.', 401: 'Sessão indisponível.' }
  },
  'POST /api/v1/checkout/session': {
    summary: 'Criar sessão da Store',
    description: 'O campo amount usa unidade monetária mínima inteira. Idempotency-Key é escopado à Store e ambiente. A sessão mantém-se após expiração. Armazene a checkoutUrl retornada no servidor.',
    statuses: { 201: 'Sessão criada.', 200: 'Repetição idempotente.', 400: 'Valor, moeda ou parâmetros inválidos.', 401: 'Chave da Store inválida.', 403: 'Store indisponível.', 409: 'Conflito de idempotência.' }
  },
  'GET /api/v1/checkout/session/{sessionId}': {
    summary: 'Consultar sessão pública de checkout',
    description: 'Retorna o estado, o valor de apresentação e os métodos disponíveis para a sessão.',
    statuses: { 200: 'Sessão encontrada.', 404: 'Sessão indisponível.' }
  },
  'POST /api/v1/checkout/initiate': {
    summary: 'Iniciar pagamento de uma sessão',
    description: 'Recebe sessionId e paymentMethod. A sessão persistida determina montante e Store.',
    statuses: { 200: 'Ação de pagamento devolvida.', 400: 'Parâmetros ou método inválidos.', 404: 'Sessão ausente.', 409: 'Conflito de estado.', 410: 'Sessão expirada.' }
  },
  'GET /api/v1/payment-links/{code}': {
    summary: 'Consultar link público de pagamento',
    statuses: { 200: 'Link encontrado.', 404: 'Link indisponível.' }
  },
  'POST /api/v1/payment-links/{code}/redeem': {
    summary: 'Resgatar link para criar sessão de checkout',
    description: 'O servidor aplica moeda, montante e limites do link. Idempotency-Key identifica a repetição de um resgate.',
    statuses: { 200: 'Repetição idempotente.', 201: 'Sessão criada.', 400: 'Requisição inválida.', 404: 'Link indisponível.', 409: 'Conflito de resgate.' }
  },
  'POST /api/v1/payments/webhooks/stripe': {
    summary: 'Receber evento Stripe assinado',
    description: 'O corpo original da requisição faz parte da assinatura.',
    statuses: { 200: 'Evento recebido ou ignorado pelo handler.', 400: 'Assinatura ou evento inválido.' }
  },
  'GET /api/v1/commercial/entitlements': {
    summary: 'Consultar licenças e recursos efetivos',
    description: 'Aceita storeId opcional. Consulta de conta considera apenas licenças de merchant e o Free.',
    statuses: { 200: 'Recursos comerciais efetivos.', 400: 'Âmbito inválido.', 403: 'Conta ou Store indisponível.', 404: 'Store não encontrada.' }
  },
  'GET /api/v1/commercial/catalog-export': {
    summary: 'Exportar produtos do merchant em JSON',
    description: 'Exige commerce.catalog-export na conta. Preços são strings decimais.',
    statuses: { 200: 'Página de produtos.', 403: 'Recurso indisponível para esta conta.' }
  },
  'GET /api/v1/observer/observations': {
    summary: 'Consultar observações sintéticas da Store',
    description: 'storeId é obrigatório. Disponível com a flag do Observer demo.',
    statuses: { 200: 'Observações demo.', 400: 'Store inválida.', 404: 'Store não encontrada.', 503: 'Demo desabilitada.' }
  },
  'POST /api/v1/observer/import': {
    summary: 'Importar observações sintéticas de CSV',
    description: 'Recebe storeId e csv. Disponível com a flag do Observer demo.',
    statuses: { 200: 'Nenhuma observação nova.', 201: 'Importação persistida.', 400: 'Dados inválidos.', 404: 'Store indisponível.', 409: 'Conflito ou capacidade.', 503: 'Demo desabilitada.' }
  },
  'GET /api/v1/stores/{storeId}/routing-preview': {
    summary: 'Simular routing de checkout',
    description: 'Explica a elegibilidade no escopo da Store. A simulação não inicia pagamentos.'
  },
  'GET /api/v1/invoices': { summary: 'Listar invoices', description: 'Placeholder que devolve uma lista vazia.' },
  'GET /api/v1/subscriptions': { summary: 'Listar subscriptions', description: 'Placeholder que devolve uma lista vazia.' },
};

function classify(method: string, path: string) {
  if (path === '/api/health') return { tag: 'Health', security: [] };
  if (path.startsWith('/api/v1/auth/')) {
    const sessionOnly = path.endsWith('/me') || path.endsWith('/change-password');
    return { tag: 'Auth', security: sessionOnly ? [{ merchantBearer: [] }] : [] };
  }
  if (path === '/api/v1/payments/webhooks/stripe') return { tag: 'Webhooks', security: [{ stripeSignature: [] }] };
  if (path.startsWith('/api/stripe/v1/')) {
    return { tag: 'Stripe-compatible', security: [{ storeKey: [] }, { storeKeyBearer: [] }] };
  }
  if (path.startsWith('/api/v1/payments/') || (path === '/api/v1/checkout/session' && method === 'post')) {
    return { tag: path.includes('/checkout/') ? 'Checkout' : 'Payments', security: [{ storeKey: [] }, { storeKeyBearer: [] }] };
  }
  if (path.startsWith('/api/v1/checkout/')) return { tag: 'Checkout', security: [] };
  if (path.startsWith('/api/v1/ai/')) return { tag: 'XpIA', security: [] };
  if (path.startsWith('/api/v1/payment-links/{code}')) return { tag: 'Payment links', security: [] };
  const area = path.split('/')[3];
  const tags: Record<string, string> = {
    admin: 'Admin', commercial: 'Commercial', observer: 'Observer', merchant: 'Merchant',
    stores: 'Stores', 'store-control': 'Stores', 'payment-links': 'Payment links',
    'api-keys': 'Developer', developer: 'Developer', 'gateway-vault': 'Developer',
    webhooks: 'Webhooks', analytics: 'Analytics', transactions: 'Transactions', risk: 'Risk',
    finance: 'Finance', treasury: 'Finance', wallets: 'Finance', 'payout-requests': 'Finance',
    'payout-statements': 'Finance'
  };
  return { tag: tags[area] ?? 'Commerce', security: [{ merchantBearer: [] }] };
}

walk(sourceFile(resolve(project, 'src/core/app.ts')), 'app', '');

const paths: Record<string, Record<string, unknown>> = {};
for (const [key, { method, path, source }] of [...matches.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const { tag, security } = classify(method, path);
  const annotation: Details | undefined = details[key];
  const parameters = [...path.matchAll(/\{([\w]+)\}/g)].map(match => ({
    name: match[1], in: 'path', required: true, schema: { type: 'string' }
  }));
  const responseStatus = { default: 'Resposta conforme o handler registrado.', ...annotation?.statuses };
  (paths[path] ??= {})[method] = {
    operationId: key.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/_$/, ''),
    summary: annotation?.summary ?? key,
    description: annotation?.description,
    tags: [tag],
    security,
    parameters: parameters.length ? parameters : undefined,
    responses: Object.fromEntries(Object.entries(responseStatus).map(([code, description]) => [code, { description }])),
    'x-source': source,
    ...(tag === 'Admin' ? { 'x-required-role': 'active platform administrator' } : {})
  };
}

for (const key of Object.keys(details)) {
  if (!matches.has(key)) throw new Error(`API documentation references an unmounted operation: ${key}`);
}

writeFileSync(resolve(project, 'openapi.json'), JSON.stringify({
  openapi: '3.1.0',
  info: {
    title: 'XPAY API',
    version: '3.1.0',
    description: 'Catálogo de rotas Express e contratos comentados. Status e schemas ausentes remetem ao handler indicado em x-source e ao docs/API-REFERENCE.md.'
  },
  servers: [{ url: '/' }],
  paths,
  components: {
    securitySchemes: {
      merchantBearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      storeKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
      storeKeyBearer: { type: 'http', scheme: 'bearer', description: 'Chave da Store em Authorization.' },
      stripeSignature: { type: 'apiKey', in: 'header', name: 'Stripe-Signature' }
    }
  }
}, null, 2) + '\n');

console.log(`OpenAPI catalogue generated with ${matches.size} mounted operations across ${Object.keys(paths).length} paths.`);
