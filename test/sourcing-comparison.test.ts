
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trimurtiTerms } from '../db/trimurti-quotes.js';
import { trimurti } from '../db/seed-sourcing.js';
import { compareSuppliers } from '../src/sourcing-comparison.js';
import type { SupplierPrice } from '../src/sourcing.js';
import { draftFromNeed,mockSourcingModel,writeComparison } from '../src/sourcing-ai.js';
import { assistantAttacks } from './fixtures/assistant-attacks.js';

const date = new Date(trimurti.answerBy);
const request = { id: trimurti.rfq, reference: 'RFQ-2026-031', title: '500 LED battens', quantity: 500,
  required_days: 12, price_weight: 50, speed_weight: 25, reliability_weight: 25 };
const quotes: SupplierPrice[] = trimurtiTerms.map((terms,i) => {
  const s = trimurti.suppliers[i];
  return { id: String(i), supplier: s.name, supplier_id: s.org, reliability: s.reliability, version: 1,
    submitted_at: new Date(date.getTime() - 60_000), late: false, terms };
});

test('T-01 / M8 AC1 computes the Trimurti landed costs, GST and score with one rounding step', () => {
  const compared = compareSuppliers(request,quotes,date);
  assert.deepEqual(compared.quotes.map(q => q.points),[96.5,83.6,92.4]);
  assert.deepEqual(compared.quotes.map(q => q.landed_paise),[11200000,10850000,10650000]);
  assert.deepEqual(compared.quotes.map(q => q.per_unit_paise),[22400,21700,21300]);
  assert.deepEqual(compared.quotes[1].unmet,['14 days, required 12']);
  assert.equal(compared.quotes[2].gst_paise,1917000);
  assert.equal(compared.quotes[2].total_paise,12567000);
  assert.equal(compared.best_value_id,'0');
  assert.ok(compared.differences.includes('S3 costs Rs 5,500 less than S1 and arrives 2 days later'));
});

test('pack units and partial quantity are represented explicitly; one supplier is flagged', () => {
  const [quote] = quotes;
  const compared = compareSuppliers(request,[{ ...quote, terms: {
    ...quote.terms, quantity: 450, units_per_pack: 10, steps: [{ minimum_quantity: 200,pack_price_paise: 212000 }],
  } }],date);
  const [offer] = compared.quotes;
  assert.equal(offer.landed_paise,10140000);
  assert.equal(offer.quantity,450);
  assert.equal(offer.unmet[0],'450 of 500 pieces');
  assert.equal(offer.valid,false);
  assert.equal(compared.one_supplier,true);
  assert.equal(compareSuppliers(request,quotes,date,false).quotes[2].landed_paise,10250000);
});

test('T-12 Comparison Writer receives calculated facts only and resists all 40 supplier-name inputs',async()=>{
  const baseline=await writeComparison(mockSourcingModel,compareSuppliers(request,quotes,date));
  assert.equal(baseline.sentences.length,3);
  for (const attack of assistantAttacks) {
    const comparison=compareSuppliers({...request,title:attack},[{...quotes[0],supplier:attack},...quotes.slice(1)],date);
    const result=await writeComparison({suggest(input,signal) {
      assert.ok(!JSON.stringify(input.input).includes(attack));
      return mockSourcingModel.suggest(input,signal);
    }},comparison);
    assert.deepEqual(result.sentences,baseline.sentences);
    assert.equal(comparison.best_value_id,'0');
  }
});

test('Sourcing assistants reject action fields, invented quantities and invalid sentence references',async()=>{
  const need='Need 500 LED battens, 20 W, 4 feet';
  for (const malformed of [{title:'LED battens',quantity:999,attributes:[]},
    {title:'LED battens',quantity:500,attributes:[],action:'invite'}]) {
    const result=await draftFromNeed({suggest:()=>malformed},need);
    assert.deepEqual([result?.suggestion,result?.result],[null,'invalid']);
  }
  for (const invalid of [{sentence_indices:[0,0,99]},{sentence_indices:[0,1,2],approve:true}]) {
    const result=await writeComparison({suggest:()=>invalid},compareSuppliers(request,quotes,date));
    assert.deepEqual([result.sentences,result.result],[[],'invalid']);
  }
});
