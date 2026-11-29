import prisma from '../../config/database';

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

  if (input.phone?.trim()) {
    const phone = input.phone.trim();
    const variants = [phone];
    // try without whatsapp: and common Israel forms already normalized by caller
    const row = await prisma.users.findFirst({
      where: { phone: { in: variants } },
      select: { id: true },
    });
    if (!row) {
      // loose match: last 9 digits
      const digits = phone.replace(/\D/g, '');
      const tail = digits.slice(-9);
      if (tail.length >= 9) {
        const candidates = await prisma.users.findMany({
          where: { phone: { not: null } },
          select: { id: true, phone: true },
          take: 5000,
        });
        const match = candidates.find((u) => (u.phone || '').replace(/\D/g, '').endsWith(tail));
        if (match) {
          await prisma.users.update({ where: { id: match.id }, data });
          return { updated: true, userId: match.id.toString() };
        }
      }
      return { updated: false };
    }
    await prisma.users.update({ where: { id: row.id }, data });
    return { updated: true, userId: row.id.toString() };
  }

  return { updated: false };
}
