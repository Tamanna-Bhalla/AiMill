export type RuntimePolicy = { production: boolean; origin?: string; trustedProxyHops: number };

export function runtimePolicy(env: NodeJS.ProcessEnv): RuntimePolicy {
  const production=env.NODE_ENV==='production';
  const hops=env.TRUST_PROXY_HOPS ?? '0';
  if (!/^[0-5]$/.test(hops)) throw new Error('TRUST_PROXY_HOPS must be an integer from 0 through 5.');
  if (!production) return {production,trustedProxyHops:Number(hops)};
  if (env.DEMO_CLOCK_START || env.DEMO_MERCHANT_CODES==='1' || env.DEMO_LIMIT_CODES==='1') {
    throw new Error('The demonstration clock and code delivery are disabled in production.');
  }
  if (!env.APP_ORIGIN) throw new Error('APP_ORIGIN must be the HTTPS origin of the app in production.');
  const origin=new URL(env.APP_ORIGIN);
  if (origin.protocol!=='https:' || origin.origin!==env.APP_ORIGIN) {
    throw new Error('APP_ORIGIN must be an HTTPS origin without a trailing slash or credentials.');
  }
  return {production,origin:origin.origin,trustedProxyHops:Number(hops)};
}
