import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseStudyTime } from '../src/clock.js';
import { interpretBuyerQuery, mockBuyerModel, type ModelRequest } from '../src/buyer-interpreter.js';

const tuesday = caseStudyTime();
const nehaQuery = 'I need a 750 watt mixer grinder under 4000, delivered by Saturday';

test('M4 AC1 parses Neha’s price, power, PIN and next Saturday on the injected Tuesday', async () => {
  const result = await interpretBuyerQuery(nehaQuery, tuesday, '411038', mockBuyerModel);
  assert.deepEqual(result.filters, { category: 'mixer_grinder', deliver_to: '411038', deliver_by: '2026-12-19',
    power_w: 750, max_landed_paise: 400000 });
  assert.equal(result.clarification, null);
  assert.deepEqual(result.calls, []);
});

test('model output is checked, repaired once, and cannot overwrite fixed filters', async () => {
  const requests: ModelRequest[] = [];
  const result = await interpretBuyerQuery('quiet 750 watt mixer under 4000 PIN 411038', tuesday, undefined, {
    async extract(request) {
      requests.push({ ...request });
      return requests.length === 1 ? { category: 'invented' } :
        { category: 'kettle', power_w: 600, max_landed_paise: 999999, clarify: 'power_w' };
    },
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].repair, ['invalid_value']);
  assert.equal(result.filters.category, 'mixer_grinder');
  assert.equal(result.filters.power_w, 750);
  assert.equal(result.filters.max_landed_paise, 400000);
  assert.equal(result.filters.deliver_to, '411038');
  assert.equal(result.clarification, null);
  assert.deepEqual(result.calls.map(call => call.result), ['invalid','valid']);
  assert.ok(result.calls.every(call => call.prompt_version === 'buyer-filters-1' && call.latency_ms >= 0));
});

test('unknown attributes, numeric range and malformed providers are rejected without changing validated terms', async () => {
  for (const reply of [{ speed_rpm: 100 }, { power_w: 999999 }, '{broken']) {
    const result = await interpretBuyerQuery('mixer 750', tuesday, undefined, { async extract() { return reply; } });
    assert.deepEqual(result.filters, { category: 'mixer_grinder', q: '750' });
    assert.deepEqual(result.calls.map(call => call.result), ['invalid','invalid']);
  }
});
