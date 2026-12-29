import pg from 'pg';
import { createApp } from './app.js';
import { startQuoteExpiry } from './quote-expiry.js';
import { startFulfilmentWorker } from './fulfilment.js';
import { runningClock } from './clock.js';
import { returnMedia } from './return-media.js';
import { startFeedWorker } from './merchant-feed.js';
import { fetchRemoteFeed } from './feed-remote.js';
import { configuredBuyerModel } from './buyer-interpreter.js';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const { DEMO_CLOCK_START, SIMULATED_PAYMENT_SECRET } = process.env;
if (DEMO_CLOCK_START && process.env.NODE_ENV === 'production') {
  throw new Error('DEMO_CLOCK_START is only supported with an ISO timestamp outside production');
}
if (SIMULATED_PAYMENT_SECRET && SIMULATED_PAYMENT_SECRET.length < 32) {
  throw new Error('SIMULATED_PAYMENT_SECRET must contain at least 32 characters');
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const now = runningClock(DEMO_CLOCK_START || undefined);
const mediaOrigin = process.env.RETURN_MEDIA_ORIGIN;
if (mediaOrigin && process.env.NODE_ENV==='production' && new URL(mediaOrigin).protocol!=='https:') {
  throw new Error('RETURN_MEDIA_ORIGIN must use HTTPS in production');
}
const media = mediaOrigin ? returnMedia(pool,now,mediaOrigin) : undefined;
if (media) media.app.listen(Number(process.env.RETURN_MEDIA_PORT ?? 3001),'127.0.0.1');
createApp(pool, {
  returnPhotoLink: media?.link,
  deliverMerchantCode: process.env.NODE_ENV !== 'production' && process.env.DEMO_MERCHANT_CODES === '1'
    ? (channel,_destination,code) => { console.log('Merchant demo verification ('+channel+'): '+code); }
    : undefined,
  verifyMerchantSettlementToken: process.env.NODE_ENV !== 'production' && process.env.DEMO_MERCHANT_CODES === '1'
    ? token => token.startsWith('demo_') : undefined,
  now,
  buyerModel: configuredBuyerModel(process.env),
  paymentSecret: SIMULATED_PAYMENT_SECRET,
  deliverLimitCode: process.env.NODE_ENV !== 'production' && process.env.DEMO_LIMIT_CODES === '1' ?
    (_buyer, code) => { console.log('ShopSherpa demo limit code:', code); } : undefined,
}).listen(Number(process.env.PORT ?? 3000), () => {
  startQuoteExpiry(pool, now);
  startFulfilmentWorker(pool,now);
  startFeedWorker(pool, now, fetchRemoteFeed);
});
