import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consumerPrice, servesPin } from '../src/pricing.js';

test('consumer pricing applies free delivery from Rs 999 and India-local arrival', () => {
  const now = new Date('2026-12-15T19:30:00Z');
  const rule = { price_paise: 99900, delivery_paise: 14900, free_delivery_from_paise: 99900,
    delivery_days: 2, pin_min: 411001, pin_max: 411062 };
  assert.equal(consumerPrice(rule, 1, now).delivery_paise, 0);
  assert.equal(consumerPrice({ ...rule, price_paise: 99899 }, 1, now).landed_paise, 114799);
  assert.equal(consumerPrice({ ...rule, free_delivery_from_paise: null }, 1, now).landed_paise, 114800);
  assert.equal(consumerPrice({ ...rule, price_paise: 50000 }, 2, now).landed_paise, 100000);
  assert.equal(consumerPrice(rule, 1, now).arrival_date, '2026-12-18');
  assert.equal(servesPin(rule, 411062), true);
  assert.equal(servesPin(rule, 411063), false);
});
