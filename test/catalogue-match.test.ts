
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchDecision, matchPoints, validGtin } from '../src/catalogue-match.js';

const product = {
  title: 'Vayu Mixer Grinder with Red Three Jar Set',
  category: 'mixer_grinder',
  brand: 'vayu',
  model: 'mg750',
  gtin: null,
  variant: 'red3jars',
  power_w: 750,
} satisfies Parameters<typeof matchPoints>[0];
const unrelated = {
  title: 'Different item with unmatched words',
  category: product.category,
  brand: null,
  model: null,
  gtin: null,
  variant: 'standard',
  power_w: null,
} satisfies Parameters<typeof matchPoints>[0];

test('M2 scores the catalogue signals independently, with an exact barcode worth 100', () => {
  assert.equal(matchPoints({ ...unrelated, brand: product.brand }, product).points, 30);
  assert.equal(matchPoints({ ...unrelated, model: product.model }, product).points, 40);
  assert.equal(matchPoints({ ...unrelated, power_w: product.power_w }, product).points, 15);
  assert.equal(matchPoints({ ...unrelated, variant: product.variant }, product).points, 10);
  assert.equal(matchPoints({ ...unrelated, title: product.title }, product).points, 5);
  const gtin = '08900000012343';
  assert.equal(validGtin(gtin), true);
  assert.equal(validGtin('08900000012344'), false);
  assert.deepEqual(matchPoints({ ...unrelated, gtin }, { ...product, gtin }), { points: 100, conflict: false });
  const conflicting = matchPoints({ ...unrelated, gtin, category: 'kettle' }, { ...product, gtin });
  assert.equal(conflicting.points, 100);
  assert.equal(matchDecision(conflicting.points, conflicting.conflict), 'review');
});

test('M2 title similarity uses a strict cutoff and bands include their lower boundaries', () => {
  const terms = Array.from({ length: 20 }, (_, i) => 'word' + i);
  const target = { ...product, title: terms.join(' ') };
  const alternate = (shared: number) =>
    ({ ...unrelated, title: terms.map((term, i) => i < shared ? term : 'different' + i).join(' ') });
  assert.equal(matchPoints(alternate(17), target).points, 0);
  assert.equal(matchPoints(alternate(18), target).points, 5);
  assert.deepEqual([69, 70, 89, 90].map(points => matchDecision(points)), ['new', 'review', 'review', 'joined']);
});
