export const MIN_FASTEST_DELIVERY_DISTANCE_KM = 0.5;
export const MIN_FASTEST_DURATION_SECONDS = 60;
export const MAX_FASTEST_DURATION_SECONDS = 6 * 60 * 60;

export const HIGHLIGHT_BROADCAST_STATUS = {
  calculated: 'calculated',
  published: 'published',
  broadcast_sent: 'broadcast_sent',
} as const;

export const FCM_TYPE_WEEKLY_HIGHLIGHTS = 'driver_weekly_highlights';