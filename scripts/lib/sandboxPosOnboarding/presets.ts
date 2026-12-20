import type { SandboxPosPartnerPreset } from './types';

export type { SandboxPosPartnerPreset };

export const SANDBOX_POS_PARTNER_PRESETS: Record<string, SandboxPosPartnerPreset> = {
  hataboon: {
    slug: 'hataboon',
    restaurantId: 11,
    zoneId: 8,
    expectedName: 'הטאבון קריית ארבע חברון',
    provider: 'generic',
    externalMerchantId: 'HATABOON-SBX-11',
    credentialName: 'HaTaboon Sandbox POS',
    placeholderWebhookUrl: 'https://pending.hataboon-partner.invalid/webhooks/gizra',
    apiBaseDefault: 'https://backend-dev.gizra.app',
  },
};

export function resolvePartnerPreset(slug: string): SandboxPosPartnerPreset {
  const preset = SANDBOX_POS_PARTNER_PRESETS[slug.toLowerCase()];
  if (!preset) {
    const known = Object.keys(SANDBOX_POS_PARTNER_PRESETS).join(', ');
    throw new Error(`Unknown partner preset "${slug}". Known: ${known}`);
  }
  return preset;
}