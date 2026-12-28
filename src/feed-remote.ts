import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { CommerceError } from './catalogue.js';
import { FEED_MAX_BYTES } from './feed-format.js';

const privateAddresses = new BlockList();
for (const [address, mask] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16], ['172.16.0.0',12],
  ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24], ['192.168.0.0',16],
  ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',3],
] as const) privateAddresses.addSubnet(address, mask, 'ipv4');

export function feedUrl(value: string) {
  const invalid = () => new CommerceError(422, 'INVALID_FEED_URL', 'Use a public HTTPS URL without credentials or a custom port.');
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw invalid(); }
  if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password || parsed.hash ||
      !parsed.hostname.includes('.') || isIP(parsed.hostname) || /\.(?:localhost|local|internal|home\.arpa)\.?$/i.test(parsed.hostname)) {
    throw invalid();
  }
  return parsed;
}

export type FetchFeed = (url: URL) => Promise<Buffer>;
const unavailable = () => new CommerceError(503, 'FEED_UNREACHABLE', 'The feed URL could not be reached.');

export const fetchRemoteFeed: FetchFeed = async url => {
  const resolver = new Resolver({ timeout: 1900, tries: 2 });
  let addresses: string[];
  try { addresses = await resolver.resolve4(url.hostname); } catch { throw unavailable(); }
  if (!addresses.length || addresses.some(address => privateAddresses.check(address, 'ipv4'))) {
    throw new CommerceError(422, 'INVALID_FEED_URL', 'The feed must resolve to a public HTTPS host.');
  }
  return new Promise((resolve, reject) => {
    // Pin the checked address for the connection and verify TLS against the original hostname.
    const req = request({ hostname: addresses[0], servername: url.hostname, method: 'GET',
      path: url.pathname + url.search, headers: { Host: url.host, 'Accept-Encoding': 'identity' },
      checkServerIdentity: (_host, cert) => checkServerIdentity(url.hostname, cert), signal: AbortSignal.timeout(8000),
    }, response => {
      if (response.statusCode !== 200) {
        reject(unavailable());
        response.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > FEED_MAX_BYTES) {
          reject(new CommerceError(413, 'FEED_TOO_LARGE', 'Feed files are limited to 10 MB.'));
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks)));
      response.on('error', () => reject(unavailable()));
    });
    req.on('error', () => reject(unavailable()));
    req.end();
  });
};
