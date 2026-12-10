import type { Prisma } from '@prisma/client';

/** Allocate the whole seller group while holding the same order-number lock for COD and prepaid. */
export async function nextOrderNumbers(tx: Prisma.TransactionClient, count: number): Promise<string[]> {
  const year = new Date().getFullYear();
  const prefix = `SHP-${year}-`;
  let last = 0;
  if (process.env.DATABASE_URL?.startsWith('file:')) {
    // The isolated SQLite harness serializes writers itself.
    const row = await tx.order.findFirst({where:{orderNumber:{startsWith:prefix}},orderBy:{orderNumber:'desc'}});
    last = Number(row?.orderNumber.split('-')[2]) || 0;
  } else {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(713829, ${year}::int)`;
    // Handle older retry suffixes and sequences that grew past six digits.
    const [row] = await tx.$queryRaw<{last:number}[]>`
      SELECT COALESCE(MAX(substring("orderNumber" from ${'^' + prefix + '([0-9]+)(?:-|$)'})::int), 0) AS last
      FROM "Order" WHERE "orderNumber" LIKE ${prefix + '%'}`;
    last = row.last;
  }
  return Array.from({length:count}, (_, i) => prefix + String(last + i + 1).padStart(6, '0'));
}
