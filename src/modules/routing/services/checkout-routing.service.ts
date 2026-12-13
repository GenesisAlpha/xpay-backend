import prisma from '../../../core/prisma';

type CheckoutRoutingStore = { id: string; merchantId: string; routingRules: unknown };

type RouteVault = { id: string; provider: string; storeId: string | null };
type VaultMatch<Vault extends RouteVault> = {
  vault: Vault;
  source: 'store' | 'merchant' | 'platform';
} | null;

const stripeCheckoutMethods = new Set([
  'card', 'multibanco', 'mb_way', 'bizum', 'apple_pay', 'google_pay',
  'pix', 'klarna', 'bancontact', 'blik', 'eps', 'amazon_pay'
]);

export function isCheckoutMethodSupported(method: string): boolean {
  return stripeCheckoutMethods.has(method);
}

export function isCheckoutProviderSupported(provider: string): boolean {
  return provider.toLowerCase().startsWith('stripe');
}

export function getCheckoutProvider(rules: unknown, method: string): string {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return '';
  const configured = (rules as Record<string, unknown>)[method];
  return typeof configured === 'string' ? configured.trim() : '';
}

export function findCheckoutVault(store: CheckoutRoutingStore, provider: string): Promise<VaultMatch<RouteVault>>;
export function findCheckoutVault(
  store: CheckoutRoutingStore,
  provider: string,
  includeCredentials: true
): Promise<VaultMatch<RouteVault & { credentialsCipher: string }>>;
export async function findCheckoutVault(
  store: CheckoutRoutingStore,
  configuredProvider: string,
  includeCredentials = false
): Promise<VaultMatch<RouteVault>> {
  const provider = configuredProvider.toLowerCase();
  const select = { id: true, provider: true, storeId: true, credentialsCipher: includeCredentials };
  const merchantVaults = await prisma.gatewayVault.findMany({
    where: {
      merchantId: store.merchantId,
      isActive: true,
      OR: [{ storeId: store.id }, { storeId: null }]
    },
    orderBy: { createdAt: 'desc' },
    select
  });

  const matching = merchantVaults.filter(vault => vault.provider.toLowerCase() === provider);
  const storeVault = matching.find(vault => vault.storeId === store.id);
  if (storeVault) return { vault: storeVault, source: 'store' as const };
  if (matching[0]) return { vault: matching[0], source: 'merchant' as const };

  if (provider === 'stripe_platform') {
    const vault = await prisma.gatewayVault.findFirst({
      where: {
        provider: 'stripe_platform',
        isActive: true,
        merchant: { tier: 'TIER_A_PLATFORM', status: 'active' }
      },
      orderBy: { createdAt: 'desc' },
      select
    });
    if (vault) return { vault, source: 'platform' as const };
  }

  return null;
}
