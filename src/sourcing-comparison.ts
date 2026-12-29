
import type { SupplierPrice } from './sourcing.js';

export type ComparisonRequest = {
  id: string; reference: string; title: string; quantity: number; required_days: number;
  price_weight: number; speed_weight: number; reliability_weight: number;
};

const roundedRatio = (numerator: bigint, denominator: bigint) => Number((2n * numerator + denominator) / (2n * denominator));
const roundPoints = (value: number) => Math.round(value * 10) / 10;

export function compareSuppliers(request: ComparisonRequest, quotes: SupplierPrice[], now: Date, includeFreight = true) {
  const latest = new Map<string, SupplierPrice>();
  for (const quote of quotes) {
    const previous = latest.get(quote.supplier_id);
    if (!previous || quote.version > previous.version) latest.set(quote.supplier_id,quote);
  }

  const offers = [...latest.values()].map(quote => {
    const terms = quote.terms;
    const quantity = Math.min(request.quantity, terms.quantity);
    const step = terms.steps.slice().reverse().find(step => step.minimum_quantity <= quantity);
    const freight = includeFreight ? terms.freight_paise : 0;
    const packPrice = (step ?? terms.steps[0]).pack_price_paise;
    const landed = roundedRatio(BigInt(quantity) * BigInt(packPrice), BigInt(terms.units_per_pack)) + freight;
    const gst = roundedRatio(BigInt(landed) * 18n,100n);
    const reasons: string[] = [];
    if (quantity < request.quantity) reasons.push(quantity + ' of ' + request.quantity + ' pieces');
    if (terms.delivery_days > request.required_days) reasons.push(terms.delivery_days + ' days, required ' + request.required_days);
    if (!terms.meets_specification) reasons.push('Does not meet all specifications');
    if (quantity < terms.minimum_quantity || !step) reasons.push('Does not meet the supplier minimum quantity');
    if (quantity % terms.units_per_pack !== 0) reasons.push('Requested quantity is outside the pack multiple');
    if (new Date(terms.valid_until) <= now) reasons.push('Quotation expired');
    if (quote.late) reasons.push('Quotation submitted after the deadline');
    return {
      id: quote.id, supplier: quote.supplier, supplier_id: quote.supplier_id, version: quote.version,
      quantity, landed_paise: landed, freight_paise: freight, per_unit_paise: roundedRatio(BigInt(landed),BigInt(quantity)),
      pack_price_paise: packPrice, units_per_pack: terms.units_per_pack, gst_paise: gst, total_paise: landed + gst,
      days: terms.delivery_days, reliability: quote.reliability, valid_until: terms.valid_until, late: quote.late,
      meets_date: terms.delivery_days <= request.required_days, unmet: reasons, valid: reasons.length === 0,
      comparable_landed_paise: (landed || quantity * packPrice / terms.units_per_pack) * request.quantity / quantity,
    };
  });

  const lowest = Math.min(...offers.map(offer => offer.comparable_landed_paise));
  const shortest = Math.min(...offers.map(offer => offer.days));
  const scored = offers.map(offer => {
    const price = request.price_weight * lowest / offer.comparable_landed_paise;
    const speed = request.speed_weight * shortest / offer.days;
    const reliability = request.reliability_weight * offer.reliability / 100;
    return { ...offer, points: roundPoints(price + speed + reliability) };
  });
  const best = scored.filter(offer => offer.valid).sort((a,b) =>
    b.points - a.points || a.landed_paise - b.landed_paise || a.id.localeCompare(b.id))[0];
  return {
    ...request, quotes: scored, best_value_id: best?.id ?? null, one_supplier: scored.length === 1,
    differences: scored.flatMap((offer,index) => scored.slice(0,index).flatMap((other,otherIndex) => {
      if (offer.quantity !== other.quantity) return [];
      const diff = offer.landed_paise - other.landed_paise;
      const delay = offer.days - other.days;
      if (!diff || !delay) return [];
      const amount = new Intl.NumberFormat('en-IN',{ maximumFractionDigits: 2 }).format(Math.abs(diff) / 100);
      return ['S' + (index + 1) + ' costs Rs ' + amount + (diff < 0 ? ' less' : ' more') + ' than S' +
        (otherIndex + 1) + ' and arrives ' + Math.abs(delay) + (Math.abs(delay) === 1 ? ' day ' : ' days ') +
        (delay > 0 ? 'later' : 'earlier')];
    })),
  };
}

export type SourcingComparison = ReturnType<typeof compareSuppliers>;
export type ComparedOffer = SourcingComparison['quotes'][number];
