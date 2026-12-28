export const RANKING_VERSION = 'rank-5';

export interface RankingInput {
  offer_id: string;
  landed_paise: number;
  attr_match: number;
  freshness_value: number;
  reliability: number;
  arrives_by_date: boolean;
}

export function rankOffers<T extends RankingInput>(offers: readonly T[]) {
  const lowest = offers.reduce((price, offer) => Math.min(price, offer.landed_paise), Infinity);
  return offers.map(offer => {
    const score_parts = {
      attributes: 40 * offer.attr_match,
      price: 25 * lowest / offer.landed_paise,
      freshness: 15 * offer.freshness_value,
      reliability: 10 * (offer.reliability / 100),
      arrival: 10 * Number(offer.arrives_by_date),
    };
    const rawScore = Object.values(score_parts).reduce((total, points) => total + points, 0);
    return { offer, score_parts, rawScore };
  }).sort((a, b) => b.rawScore - a.rawScore || a.offer.landed_paise - b.offer.landed_paise ||
    a.offer.offer_id.localeCompare(b.offer.offer_id))
    .map(({ offer, score_parts, rawScore }) => ({ ...offer, score_parts, score: Math.round(rawScore * 10) / 10 }));
}
