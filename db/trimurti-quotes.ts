
import type { SupplierTerms } from '../src/sourcing.js';

const common = {
  quantity: 500, units_per_pack: 1, valid_until: '2026-12-30T17:00:00+05:30', meets_specification: true,
};

export const trimurtiTerms: SupplierTerms[] = [
  { ...common, minimum_quantity: 200, freight_paise: 600000, delivery_days: 7,
    steps: [{ minimum_quantity: 200, pack_price_paise: 21200 }] },
  { ...common, minimum_quantity: 500, freight_paise: 950000, delivery_days: 14,
    steps: [{ minimum_quantity: 500, pack_price_paise: 19800 }] },
  { ...common, minimum_quantity: 100, freight_paise: 400000, delivery_days: 9,
    steps: [{ minimum_quantity: 1, pack_price_paise: 21900 },{ minimum_quantity: 100, pack_price_paise: 21100 },
      { minimum_quantity: 500, pack_price_paise: 20500 }] },
];
