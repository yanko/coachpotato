/**
 * Fetching a rate source (SPEC §4.15 RS-5). Only https; every hop's host is resolved and each
 * address checked against private, loopback, link-local and reserved ranges, and the connection
 * goes to the address that was checked (no second lookup, so DNS rebinding can't swap it).
 * No cookies, no credentials, and nothing about the user or the instance in the request.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { join } from "node:path";

export interface Address {
  address: string;
  family: 4 | 6;
}
export interface RateResponse {
  status: number;
  location?: string;
  contentType: string;
  body: Buffer;
}
export type Resolver = (host: string) => Promise<Address[]>;
/** Makes one request to `url`, connecting to `to`; never follows redirects itself. */
export type Transport = (
  url: URL,
  to: Address,
  limits: { signal: AbortSignal; maxBytes: number },
) => Promise<RateResponse>;

export interface FetchOptions {
  resolve?: Resolver;
  transport?: Transport;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export interface Fetched {
  url: string;
  contentType: string;
  body: Buffer;
}

export class FetchRefused extends Error {}

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(net, bits, "ipv6");

/** Why an address may not be fetched, or null when it may. */
export function addressProblem(ip: string): string | null {
  const v = isIP(ip);
  if (!v) return `“${ip}” isn't an IP address`;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return addressProblem(mapped[1] as string);
  return blocked.check(ip, v === 4 ? "ipv4" : "ipv6")
    ? `${ip} is a private, loopback, link-local or reserved address`
    : null;
}

const systemResolve: Resolver = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => ({
    address: a.address,
    family: a.family === 6 ? 6 : 4,
  }));

const HEADERS = {
  "User-Agent": "CoachPotato-RateCheck",
  Accept: "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.1",
  "Accept-Encoding": "identity",
};

const httpsTransport: Transport = (url, to, { signal, maxBytes }) =>
  new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: HEADERS,
        signal,
        agent: false,
        // Connect to the checked address; TLS still verifies the certificate for the host name.
        lookup: (_host, opts, cb) =>
          (opts as { all?: boolean }).all
            ? (cb as (e: null, a: Address[]) => void)(null, [to])
            : (cb as (e: null, a: string, f: number) => void)(null, to.address, to.family),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy(new FetchRefused(`the page is larger than ${maxBytes / 1024 / 1024} MB`));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            location: res.headers.location,
            contentType: String(res.headers["content-type"] ?? ""),
            body: Buffer.concat(chunks),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
  });

/**
 * Test-only (COACHPOTATO_RATE_FIXTURES, set by the e2e server): answers from files named after
 * the URL instead of the network, e.g. `www.oeb.ca_consumer-information-and-protection_electricity-rates.html`.
 * The address checks still run; every host "resolves" to a fixed public address and nothing is contacted.
 */
export function fixtureFetch(dir: string): { resolve: Resolver; transport: Transport } {
  const file = (u: URL) => `${u.hostname}${u.pathname.replace(/\/+$/, "").replaceAll("/", "_")}`;
  return {
    resolve: async () => [{ address: "93.184.215.14", family: 4 }],
    transport: async (url) => {
      for (const [ext, type] of [
        [".html", "text/html; charset=utf-8"],
        [".pdf", "application/pdf"],
      ] as const) {
        const body = await readFile(join(dir, file(url) + ext)).catch(() => null);
        if (body) return { status: 200, contentType: type, body };
      }
      return { status: 404, contentType: "text/plain", body: Buffer.from("not found") };
    },
  };
}

/** Fetches `start`, following up to `maxRedirects` redirects, checking every hop. */
export async function safeFetch(start: string, o: FetchOptions = {}): Promise<Fetched> {
  const resolve = o.resolve ?? systemResolve;
  const transport = o.transport ?? httpsTransport;
  const maxBytes = o.maxBytes ?? 5 * 1024 * 1024;
  const signal = AbortSignal.timeout(o.timeoutMs ?? 20_000);
  let url: URL;
  try {
    url = new URL(start);
  } catch {
    throw new FetchRefused(`“${start}” isn't a web address`);
  }
  for (let hop = 0; ; hop++) {
    if (url.protocol !== "https:")
      throw new FetchRefused(
        `only https:// addresses are fetched (got ${url.protocol}//${url.host})`,
      );
    if (url.username || url.password)
      throw new FetchRefused("addresses with a user name or password aren't fetched");
    if (url.port && url.port !== "443")
      throw new FetchRefused(`only the standard https port is used (got :${url.port})`);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let addresses: Address[];
    if (isIP(host)) addresses = [{ address: host, family: isIP(host) === 6 ? 6 : 4 }];
    else {
      try {
        addresses = await resolve(host);
      } catch {
        throw new FetchRefused(`${host} couldn't be found (DNS)`);
      }
    }
    if (!addresses.length) throw new FetchRefused(`${host} has no address`);
    for (const a of addresses) {
      const problem = addressProblem(a.address);
      if (problem) throw new FetchRefused(`${host}: ${problem}${hop ? " (after a redirect)" : ""}`);
    }
    let res: RateResponse;
    try {
      res = await transport(url, addresses[0] as Address, { signal, maxBytes });
    } catch (e) {
      if (e instanceof FetchRefused) throw e;
      throw new FetchRefused(
        signal.aborted
          ? "the page took longer than the time limit"
          : `${host}: ${(e as Error).message}`,
      );
    }
    if (res.status >= 300 && res.status < 400 && res.location) {
      if (hop >= (o.maxRedirects ?? 5)) throw new FetchRefused("too many redirects");
      url = new URL(res.location, url);
      continue;
    }
    if (res.status < 200 || res.status >= 300)
      throw new FetchRefused(`${url.href} answered HTTP ${res.status}`);
    return { url: url.href, contentType: res.contentType, body: res.body };
  }
}
