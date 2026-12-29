export const categories = ['mixer_grinder', 'kettle', 'home'] as const;
export class CommerceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

export interface PublishedOffer {
  id: string;
  title: string;
  category: typeof categories[number];
  label: string;
  power_w: number | null;
  merchant: string;
  price_paise: number;
  stock: number;
  pin_min: number;
  pin_max: number;
  delivery_paise: number;
  delivery_days: number;
  return_policy: string;
  updated_at: Date;
  stock_as_of: Date;
  reliability_score: number;
  free_delivery_from_paise: number | null;
  return_cost_paise: number;
  catalogue_product_id: string | null;
  power_confirmed: boolean;
}

export function stockFreshness(now: Date, updated: Date) {
  const hours = (now.getTime() - updated.getTime()) / 3600000;
  if (hours <= 4) return { stock_status: 'fresh', freshness_value: 1, stock_message: null } as const;
  if (hours <= 24) return { stock_status: 'getting_old', freshness_value: 0.5, stock_message: 'Stock to be confirmed' } as const;
  return { stock_status: 'old', freshness_value: 0.2, stock_message: 'Older stock update' } as const;
}
