import type { Prisma, PrismaClient } from '@prisma/client';

export const billingKinds = [
  'FREE', 'TRIAL', 'ONE_TIME', 'PERPETUAL', 'MONTHLY', 'ANNUAL', 'USAGE_BASED'
] as const;
export const featureCodes = [
  'platform.explore', 'demo.payment-intelligence', 'commerce.catalog-export'
] as const;
export const licenseStatuses = ['ACTIVE', 'SUSPENDED', 'REVOKED'] as const;

type BillingKind = typeof billingKinds[number];
type FeatureCode = typeof featureCodes[number];
type LicenseStatus = typeof licenseStatuses[number];
type Connection = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;
export type CommercialDatabase = Connection & Pick<PrismaClient, '$transaction'>;

type PublishInput = {
  code: string;
  name: string;
  billingKind: BillingKind;
  featureCodes: FeatureCode[];
};

type GrantInput = {
  planCode: string;
  planVersion: number;
  merchantId: string;
  storeId?: string;
  validFrom?: Date;
  validUntil?: Date;
};

type Plan = PublishInput & { version: number; publishedAt: Date };
type License = {
  id: string;
  merchantId: string;
  storeId: string | null;
  planCode: string;
  planVersion: number;
  status: LicenseStatus;
  validFrom: Date;
  validUntil: Date | null;
  createdAt: Date;
};
type Entitlement = { planCode: string; version: number; licenseId: string | null; featureCodes: FeatureCode[] };

export class CommercialError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const writeAudit = (
  tx: Connection,
  actorId: string,
  action: 'PLAN_PUBLISHED' | 'LICENSE_GRANTED' | 'LICENSE_STATUS_CHANGED',
  targetId: string,
  details: Record<string, unknown>
) => tx.$executeRaw`
  INSERT INTO commercial_audit_events (actor_id, action, target_id, details)
  VALUES (${actorId}::uuid, ${action}, ${targetId}, ${JSON.stringify(details)}::jsonb)
`;

export function commercialService(db: CommercialDatabase) {
  async function entitlements(merchantId: string, storeId?: string) {
    const [scope] = await db.$queryRaw<Array<{
      merchantStatus: string;
      matchingStore: string | null;
      storeStatus: string | null;
      sources: Entitlement[];
    }>>`
      SELECT m.status AS "merchantStatus", s.id AS "matchingStore", s.status AS "storeStatus",
        COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object('planCode', eligible.code, 'version', eligible.version,
              'licenseId', eligible.license_id, 'featureCodes', eligible.feature_codes)
            ORDER BY eligible.code, eligible.version, eligible.license_id
          )
          FROM (
            (
              SELECT code, version, NULL::uuid AS license_id, feature_codes
              FROM commercial_plan_versions
              WHERE code = 'FREE'
              ORDER BY version DESC LIMIT 1
            )
            UNION ALL
            SELECT p.code, p.version, l.id, p.feature_codes
            FROM commercial_licenses l
            JOIN commercial_plan_versions p ON (p.code, p.version) = (l.plan_code, l.plan_version)
            WHERE l.merchant_id = m.id
              AND (l.store_id IS NULL OR l.store_id = s.id)
              AND l.status = 'ACTIVE'
              AND l.valid_from <= now()
              AND (l.valid_until IS NULL OR now() < l.valid_until)
          ) eligible
        ), '[]'::jsonb) AS sources
      FROM merchants m
      LEFT JOIN stores s ON s.merchant_id = m.id AND s.id = ${storeId ?? null}::uuid
      WHERE m.id = ${merchantId}::uuid
    `;
    if (scope?.merchantStatus !== 'active') {
      throw new CommercialError(403, 'COMMERCIAL_ACCOUNT_INACTIVE', 'A conta comercial não está ativa.');
    }
    if (storeId && !scope.matchingStore) {
      throw new CommercialError(404, 'COMMERCIAL_STORE_NOT_FOUND', 'Store não encontrada.');
    }
    if (storeId && scope.storeStatus !== 'active') {
      throw new CommercialError(403, 'COMMERCIAL_STORE_INACTIVE', 'A Store não está ativa.');
    }
    return {
      merchantId,
      storeId: scope.matchingStore,
      featureCodes: [...new Set(scope.sources.flatMap(source => source.featureCodes))].sort(),
      sources: scope.sources
    };
  }

  async function requireFeature(merchantId: string, featureCode: FeatureCode, storeId?: string) {
    const access = await entitlements(merchantId, storeId);
    if (!access.featureCodes.includes(featureCode)) {
      throw new CommercialError(403, 'FEATURE_NOT_ENTITLED', 'O acesso comercial não inclui este recurso.');
    }
    return { featureCode, storeId: access.storeId };
  }

  return {
    entitlements,
    requireFeature,

    async listPlans(allVersions: boolean, offset: number) {
      return db.$queryRaw<Plan[]>`
        SELECT p.code, p.version, p.name, p.billing_kind AS "billingKind",
          p.feature_codes AS "featureCodes", p.published_at AS "publishedAt"
        FROM commercial_plan_versions p
        WHERE ${allVersions} OR p.version = (
          SELECT MAX(v.version) FROM commercial_plan_versions v WHERE v.code = p.code
        )
        ORDER BY p.code, p.version DESC LIMIT 100 OFFSET ${offset}
      `;
    },

    async publishPlan(actorId: string, input: PublishInput) {
      return db.$transaction(async tx => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('xpay-commercial-plan:' || ${input.code}))::text`;
        const [plan] = await tx.$queryRaw<Plan[]>`
          INSERT INTO commercial_plan_versions (code, version, name, billing_kind, feature_codes)
          SELECT ${input.code}, COALESCE(MAX(version), 0) + 1,
            ${input.name}, ${input.billingKind}, ${JSON.stringify(input.featureCodes)}::jsonb
          FROM commercial_plan_versions WHERE code = ${input.code}
          RETURNING code, version, name, billing_kind AS "billingKind",
            feature_codes AS "featureCodes", published_at AS "publishedAt"
        `;
        await writeAudit(tx, actorId, 'PLAN_PUBLISHED', `${plan.code}:${plan.version}`, plan);
        return plan;
      });
    },

    async grantLicense(actorId: string, input: GrantInput) {
      return db.$transaction(async tx => {
        const [scope] = await tx.$queryRaw<Array<{
          merchantExists: boolean;
          storeExists: boolean;
          billingKind: BillingKind | null;
        }>>`
          SELECT
            EXISTS (SELECT 1 FROM merchants WHERE id = ${input.merchantId}::uuid) AS "merchantExists",
            EXISTS (SELECT 1 FROM stores WHERE id = ${input.storeId ?? null}::uuid
              AND merchant_id = ${input.merchantId}::uuid) AS "storeExists",
            (SELECT billing_kind FROM commercial_plan_versions
              WHERE code = ${input.planCode} AND version = ${input.planVersion} AND code <> 'FREE') AS "billingKind"
        `;
        if (!scope.merchantExists || (input.storeId && !scope.storeExists)) {
          throw new CommercialError(404, 'COMMERCIAL_SCOPE_NOT_FOUND', 'Merchant ou Store não encontrado.');
        }
        if (!scope.billingKind) {
          throw new CommercialError(404, 'COMMERCIAL_PLAN_NOT_FOUND', 'Versão do plano não encontrada.');
        }
        if (scope.billingKind === 'TRIAL' && !input.validUntil) {
          throw new CommercialError(400, 'TRIAL_EXPIRY_REQUIRED', 'Defina o fim da licença de avaliação.');
        }
        const [license] = await tx.$queryRaw<License[]>`
          INSERT INTO commercial_licenses (merchant_id, store_id, plan_code, plan_version, valid_from, valid_until)
          VALUES (${input.merchantId}::uuid, ${input.storeId ?? null}::uuid, ${input.planCode}, ${input.planVersion},
            COALESCE(${input.validFrom ?? null}::timestamptz, now()), ${input.validUntil ?? null}::timestamptz)
          RETURNING id, merchant_id AS "merchantId", store_id AS "storeId", plan_code AS "planCode",
            plan_version AS "planVersion", status, valid_from AS "validFrom",
            valid_until AS "validUntil", created_at AS "createdAt"
        `;
        await writeAudit(tx, actorId, 'LICENSE_GRANTED', license.id, license);
        return license;
      });
    },

    async setLicenseStatus(actorId: string, id: string, status: LicenseStatus) {
      return db.$transaction(async tx => {
        const [license] = await tx.$queryRaw<License[]>`
          SELECT id, merchant_id AS "merchantId", store_id AS "storeId", plan_code AS "planCode",
            plan_version AS "planVersion", status, valid_from AS "validFrom",
            valid_until AS "validUntil", created_at AS "createdAt"
          FROM commercial_licenses WHERE id = ${id}::uuid FOR UPDATE
        `;
        if (!license) throw new CommercialError(404, 'COMMERCIAL_LICENSE_NOT_FOUND', 'Licença não encontrada.');
        if (license.status === status) return license;
        if (license.status === 'REVOKED') {
          throw new CommercialError(409, 'COMMERCIAL_LICENSE_REVOKED', 'A licença foi revogada.');
        }
        await tx.$executeRaw`UPDATE commercial_licenses SET status = ${status} WHERE id = ${id}::uuid`;
        await writeAudit(tx, actorId, 'LICENSE_STATUS_CHANGED', id, { previousStatus: license.status, status });
        return { ...license, status };
      });
    },

    listLicenses(merchantId: string, offset: number) {
      return db.$queryRaw<License[]>`
        SELECT id, merchant_id AS "merchantId", store_id AS "storeId", plan_code AS "planCode",
          plan_version AS "planVersion", status, valid_from AS "validFrom",
          valid_until AS "validUntil", created_at AS "createdAt"
        FROM commercial_licenses WHERE merchant_id = ${merchantId}::uuid
        ORDER BY created_at DESC, id DESC LIMIT 100 OFFSET ${offset}
      `;
    },

    listAudit(offset: number) {
      return db.$queryRaw`
        SELECT event.id::text, event.actor_id AS "actorId", event.action, event.target_id AS "targetId",
          event.details, event.occurred_at AS "occurredAt"
        FROM commercial_audit_events event ORDER BY event.id DESC LIMIT 100 OFFSET ${offset}
      `;
    },

    async exportCatalog(merchantId: string, offset: number) {
      await requireFeature(merchantId, 'commerce.catalog-export');
      return db.$queryRaw`
        SELECT id, name, description, price::text, currency, active, stock, created_at AS "createdAt"
        FROM products WHERE merchant_id = ${merchantId}::uuid
        ORDER BY id LIMIT 100 OFFSET ${offset}
      `;
    }
  };
}
