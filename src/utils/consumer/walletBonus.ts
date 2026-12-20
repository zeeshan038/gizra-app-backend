import prisma from '../../config/database';

export async function calculateWalletBonus(addAmount: number): Promise<number> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const bonuses = await prisma.wallet_bonuses.findMany({
    where: {
      status: true,
      minimum_add_amount: { lte: addAmount },
      OR: [{ start_date: null }, { start_date: { lte: today } }],
    },
  });

  let percentBonus = 0;
  let amountBonus = 0;

  for (const bonus of bonuses) {
    if (bonus.end_date && bonus.end_date < today) continue;
    if (bonus.bonus_type === 'percentage') {
      const raw = (addAmount * Number(bonus.bonus_amount)) / 100;
      const capped =
        Number(bonus.maximum_bonus_amount) > 0
          ? Math.min(raw, Number(bonus.maximum_bonus_amount))
          : raw;
      percentBonus = Math.max(percentBonus, capped);
    } else if (bonus.bonus_type === 'amount') {
      amountBonus = Math.max(amountBonus, Number(bonus.bonus_amount));
    }
  }

  return Math.max(percentBonus, amountBonus);
}