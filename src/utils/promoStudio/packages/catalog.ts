import prisma from '../../../config/database';
import { purchaseTotals } from '../money';
import { getPromoStudioPackageSettings } from '../settings';

export type PackageDto = {
  id: number;
  slug: string;
  name: string;
  credits: number;
  net_price_agorot: number;
  net_price_ils: string;
  vat_rate_bps: number;
  vat_amount_agorot: number;
  vat_amount_ils: string;
  total_agorot: number;
  total_ils: string;
  is_most_popular: boolean;
  is_free_trial: boolean;
  is_active: boolean;
  sort_order: number;
  repurchasable: boolean;
};

function serializePackage(
  row: {
    id: bigint;
    slug: string;
    name: string;
    credits: number;
    net_price_agorot: number;
    is_most_popular: boolean;
    is_free_trial: boolean;
    is_active: boolean;
    sort_order: number;
  },
  vatRateBps: number
): PackageDto {
  const totals = purchaseTotals(row.net_price_agorot, vatRateBps);
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    credits: row.credits,
    net_price_agorot: totals.net_price_agorot,
    net_price_ils: (totals.net_price_agorot / 100).toFixed(2),
    vat_rate_bps: totals.vat_rate_bps,
    vat_amount_agorot: totals.vat_amount_agorot,
    vat_amount_ils: (totals.vat_amount_agorot / 100).toFixed(2),
    total_agorot: totals.total_agorot,
    total_ils: (totals.total_agorot / 100).toFixed(2),
    is_most_popular: row.is_most_popular,
    is_free_trial: row.is_free_trial,
    is_active: row.is_active,
    sort_order: row.sort_order,
    repurchasable: !row.is_free_trial,
  };
}

export async function listActivePackagesForVendor(): Promise<PackageDto[]> {
  const { vatRateBps } = await getPromoStudioPackageSettings();
  const rows = await prisma.promo_studio_ad_packages.findMany({
    where: { is_active: true },
    orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
  });
  return rows.map((r) => serializePackage(r, vatRateBps));
}

export async function listAllPackagesAdmin(): Promise<PackageDto[]> {
  const { vatRateBps } = await getPromoStudioPackageSettings();
  const rows = await prisma.promo_studio_ad_packages.findMany({
    orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
  });
  return rows.map((r) => serializePackage(r, vatRateBps));
}

export async function getPackageBySlug(slug: string) {
  return prisma.promo_studio_ad_packages.findUnique({ where: { slug } });
}

export async function updatePackageAdmin(
  packageId: number,
  data: {
    name?: string;
    credits?: number;
    net_price_agorot?: number;
    is_most_popular?: boolean;
    is_active?: boolean;
    sort_order?: number;
  }
) {
  const row = await prisma.promo_studio_ad_packages.update({
    where: { id: BigInt(packageId) },
    data: { ...data, updated_at: new Date() },
  });
  const { vatRateBps } = await getPromoStudioPackageSettings();
  return serializePackage(row, vatRateBps);
}