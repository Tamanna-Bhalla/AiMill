interface DeliveryRule {
  pin_min: number;
  pin_max: number;
}

interface PriceRule extends DeliveryRule {
  price_paise: number;
  delivery_paise: number;
  delivery_days: number;
  free_delivery_from_paise: number | null;
}

export function servesPin(rule: DeliveryRule, pin: number) {
  return pin >= rule.pin_min && pin <= rule.pin_max;
}

export function indiaDate(time: Date) {
  return new Date(time.getTime() + 19800000).toISOString().slice(0, 10);
}

export function consumerPrice(rule: PriceRule, quantity: number, now: Date) {
  const item_subtotal_paise = rule.price_paise * quantity;
  const delivery_paise = rule.free_delivery_from_paise !== null && item_subtotal_paise >= rule.free_delivery_from_paise ?
    0 : rule.delivery_paise;
  return {
    unit_price_paise: rule.price_paise,
    item_subtotal_paise,
    delivery_paise,
    landed_paise: item_subtotal_paise + delivery_paise,
    arrival_date: indiaDate(new Date(now.getTime() + rule.delivery_days * 86400000)),
  };
}
