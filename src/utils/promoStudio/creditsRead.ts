import prisma from '../../config/database';
import { publicMediaUrl } from '../mediaStorage';

export async function getRestaurantAdCreditSnapshot(restaurantId: number) {
  const account = await prisma.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: BigInt(restaurantId) },
  });

  const transactions = await prisma.restaurant_ad_credit_transactions.findMany({
    where: { restaurant_id: BigInt(restaurantId) },
    orderBy: { id: 'desc' },
    take: 50,
  });

  return {
    available_credits: account?.available_credits ?? 0,
    reserved_credits: account?.reserved_credits ?? 0,
    free_trial_granted: account?.free_trial_granted ?? false,
    transactions: transactions.map((row) => ({
      id: Number(row.id),
      kind: row.kind,
      amount: row.amount,
      available_after: row.available_after,
      reserved_after: row.reserved_after,
      campaign_reference: row.campaign_reference,
      note: row.note,
      created_at: row.created_at,
    })),
  };
}

export function formatCampaignImages(row: {
  dish_image: string | null;
  banner_image: string | null;
}) {
  return {
    dish_image: row.dish_image,
    dish_image_full_url: publicMediaUrl(row.dish_image),
    banner_image: row.banner_image,
    banner_image_full_url: publicMediaUrl(row.banner_image),
  };
}