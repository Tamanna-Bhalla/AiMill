import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RANKING_VERSION, rankOffers } from '../src/ranking.js';

test('T-02 / M4 AC2 rank-5 gives A 98.6 and C 87.0 and places A first', () => {
  const a = { offer_id: 'A', landed_paise: 349900, attr_match: 1, freshness_value: 1, reliability: 86, arrives_by_date: true };
  const c = { offer_id: 'C', landed_paise: 349800, attr_match: 1, freshness_value: 0.2, reliability: 90, arrives_by_date: true };
  const ranked = rankOffers([Object.freeze(c), Object.freeze(a)]);
  assert.equal(RANKING_VERSION, 'rank-5');
  assert.deepEqual(ranked.map(hit => [hit.offer_id, hit.score]), [['A',98.6], ['C',87]]);
  assert.equal(ranked[0].score_parts.price, 25 * 349800 / 349900);
  assert.deepEqual(rankOffers([]), []);
});
