import prisma from '../../config/database';
import { normalizePhoneE164 } from './phone';

export async function hasWhatsappMarketingOptIn(userId: bigint | number): Promise<boolean> {
  const id = typeof userId === 'bigint' ? userId : BigInt(userId);
  const user = await prisma.users.findUnique({
    where: { id },
    select: { whatsapp_marketing_opt_in: true },
  });
  return Boolean(user?.whatsapp_marketing_opt_in);
}

export async function setWhatsappMarketingOptIn(input: {
  userId?: bigint | number | null;
  phone?: string | null;
  optIn: boolean;
  source: string;
}): Promise<{ updated: boolean; userId?: string }> {
  const now = new Date();
  const data = {
    whatsapp_marketing_opt_in: input.optIn,
    whatsapp_marketing_opt_in_at: now,
    whatsapp_marketing_opt_in_source: input.source.slice(0, 64),
    updated_at: now,
  };

  if (input.userId != null) {
    const id = typeof input.userId === 'bigint' ? input.userId : BigInt(input.userId);
    await prisma.users.update({ where: { id }, data });
    return { updated: true, userId: id.toString() };
  }

  const target = normalizePhoneE164(input.phone);
  if (target) {
    // Stored formats vary (054…, 972…, dashes), so match on the last 9 digits
    const tail = target.replace(/\D/g, '').slice(-9);
    const candidates = await prisma.$queryRaw<Array<{ id: bigint; phone: string }>>`
      SELECT id, phone FROM users
      WHERE phone IS NOT NULL
        AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 9) = ${tail}
    `;
    // Opt-out covers every possible match; opt-in needs the exact same number
    const ids = candidates
      .filter((u) => !input.optIn || normalizePhoneE164(u.phone) === target)
      .map((u) => u.id);
    if (ids.length > 0) {
      await prisma.users.updateMany({ where: { id: { in: ids } }, data });
      return { updated: true, userId: ids[0].toString() };
    }
  }

  return { updated: false };
}
