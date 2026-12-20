export const POS_WEBHOOK_EVENTS = ['order.created', 'order.updated', 'order.cancelled'] as const;

export type SandboxPosPartnerPreset = {
  readonly slug: string;
  restaurantId: number;
  zoneId: number;
  expectedName: string;
  provider: string;
  externalMerchantId: string;
  credentialName: string;
  placeholderWebhookUrl: string;
  apiBaseDefault: string;
};

export type OnboardingPlanAction =
  | { type: 'noop'; detail: string }
  | { type: 'create_api_key' }
  | { type: 'reuse_api_key'; keyId: string; keyPrefix: string | null }
  | { type: 'create_connection' }
  | { type: 'update_connection'; connectionId: string; changes: string[] }
  | { type: 'reuse_connection'; connectionId: string };

export type OnboardingPlan = {
  partner: string;
  restaurantId: number;
  apiBase: string;
  actions: OnboardingPlanAction[];
  warnings: string[];
};

export type SideEffectAuditIssue = {
  code: string;
  message: string;
  severity: 'error' | 'warning';
};