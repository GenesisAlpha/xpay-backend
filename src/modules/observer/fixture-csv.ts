import { z } from 'zod';

const header = 'provider,external_id,status,amount_minor,currency,occurred_at';
const rowSchema = z.tuple([
  z.enum(['demo_card', 'demo_bank']),
  z.string().regex(/^DEMO-[A-Z0-9][A-Z0-9_-]{0,58}$/),
  z.enum(['pending', 'succeeded', 'failed', 'refunded']),
  z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().int().max(2_147_483_647)),
  z.enum(['EUR', 'USD', 'GBP', 'BRL', 'JPY']),
  z.iso.datetime({ precision: 0 }).transform(value => new Date(value))
]);

export const fixtureImportSchema = z.strictObject({
  storeId: z.uuid(),
  csv: z.string().min(1).max(16_384)
});

export type FixtureRow = {
  provider: string;
  externalId: string;
  status: string;
  amountMinor: number;
  currency: string;
  occurredAt: Date;
};

export function fixtureIdentity(row: Pick<FixtureRow, 'provider' | 'externalId'>) {
  return `${row.provider}/${row.externalId}`;
}

export function sameObservation(a: FixtureRow, b: FixtureRow) {
  return a.status === b.status && a.amountMinor === b.amountMinor &&
    a.currency === b.currency && a.occurredAt.getTime() === b.occurredAt.getTime();
}

export function readFixtureCsv(csv: string) {
  const [first, ...lines] = csv.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  if (first !== header || lines.length === 0 || lines.length > 100) {
    return { error: 'Use the template header and include 1–100 demo rows.' } as const;
  }

  const rows: FixtureRow[] = [];
  for (const [index, line] of lines.entries()) {
    const parsed = rowSchema.safeParse(line.split(',').map(field => field.trim()));
    if (!parsed.success) return { error: `Invalid demo data on CSV line ${index + 2}.` } as const;
    const [provider, externalId, status, amountMinor, currency, occurredAt] = parsed.data;
    rows.push({ provider, externalId, status, amountMinor, currency, occurredAt });
  }
  return { rows } as const;
}
