/**
 * SGI 2.0 — Standards-Compliant Web Push Encryption (RFC 8291 / RFC 8188 `aes128gcm`)
 * & VAPID Request Signing (RFC 8292 ES256) via Standard Web Crypto API.
 *
 * Compatible with Deno Edge Runtime (`Deno.serve`) and Node 20+/26 (Vitest) without
 * external runtime dependencies or hardcoded keys.
 */

export const MAX_PUSH_PLAINTEXT_BYTES = 3072; // Safely fits inside 4096-byte push payload ceiling
export const DEFAULT_VAPID_TTL_SECONDS = 12 * 3600;
export const DEFAULT_PUSH_TTL_SECONDS = 24 * 3600;
export const DEFAULT_MAX_DELIVERY_ATTEMPTS = 5;
export const MAX_RETRY_BACKOFF_SECONDS = 3600;
export const DEFAULT_PUSH_REQUEST_TIMEOUT_MS = 5000;

export const DEFAULT_ALLOWED_PUSH_HOST_PATTERNS: readonly string[] = [
  "fcm.googleapis.com",
  "*.fcm.googleapis.com",
  "updates.googleapis.com",
  "android.googleapis.com",
  "push.services.mozilla.com",
  "*.push.services.mozilla.com",
  "web.push.apple.com",
  "*.push.apple.com",
  "*.notify.windows.com",
];

export type PushDnsResolver = (
  hostname: string,
  recordType: "A" | "AAAA"
) => Promise<readonly string[]>;

export interface VapidConfig {
  publicKeyBase64Url: string;
  privateKeyBase64Url: string;
  subject: string;
  publicKeyBytes: Uint8Array<ArrayBuffer>;
  privateKeyBytes: Uint8Array<ArrayBuffer>;
}

export interface PushSubscriptionMaterial {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface SanitizedPushNotificationPayload {
  title: string;
  body: string;
  category: string;
  notificationId: string;
  relatedRecordId?: string;
  targetPath: string;
  timestamp: string;
}

export type DeliveryOutcomeClassification =
  | "SENT"
  | "EXPIRED_ENDPOINT"
  | "RETRY"
  | "TERMINAL_FAILED";

const textEncoder = new TextEncoder();

export function readEnvValue(
  key: string,
  envGet?: (k: string) => string | undefined
): string {
  if (envGet) return String(envGet(key) ?? "").trim();
  const denoGlobal = (
    globalThis as { Deno?: { env?: { get: (k: string) => string | undefined } } }
  ).Deno;
  return String(denoGlobal?.env?.get(key) ?? "").trim();
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const clean = String(input ?? "").trim();
  if (!clean || !/^[A-Za-z0-9\-_]+={0,2}$/.test(clean)) {
    throw new Error("Invalid base64url encoding.");
  }
  const normalized = clean.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as [
    number,
    number,
    number,
    number,
  ];
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return null;
  return octets;
}

function isBlockedIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast (224/4), Reserved (240/4), Broadcast
  return false;
}

function parseIpv6GroupSlice(parts: string[]): number[] | null {
  const out: number[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) return null;
    if (part.includes(".")) {
      // Embedded dotted IPv4 is only valid as the final token
      if (i !== parts.length - 1) return null;
      const ipv4 = parseIpv4Octets(part);
      if (!ipv4) return null;
      out.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
    } else {
      if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
      out.push(Number.parseInt(part, 16));
    }
  }
  return out;
}

function parseIpv6Hextets(rawHost: string): number[] | null {
  const host = normalizeHost(rawHost);
  if (!host || !host.includes(":") || host.includes("%")) return null;
  const doubleColonParts = host.split("::");
  if (doubleColonParts.length > 2) return null;

  if (doubleColonParts.length === 1) {
    const hextets = parseIpv6GroupSlice(host.split(":"));
    return hextets && hextets.length === 8 ? hextets : null;
  }

  const left = doubleColonParts[0] ? parseIpv6GroupSlice(doubleColonParts[0].split(":")) : [];
  const right = doubleColonParts[1] ? parseIpv6GroupSlice(doubleColonParts[1].split(":")) : [];
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6Hextets(h: number[]): boolean {
  const allZeroPrefix6 =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
  // Unspecified (::/128) & Loopback (::1/128) & IPv4-compatible (::/96)
  if (allZeroPrefix6) return true;

  // IPv4-mapped IPv6 (::ffff:0:0/96, dotted or hex like ::ffff:7f00:1 / ::ffff:127.0.0.1)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return true;
  }

  // IPv4-translated (::ffff:0:0:0/96)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
    return true;
  }

  // NAT64 (64:ff9b::/96 & 64:ff9b:1::/48)
  if (h[0] === 0x0064 && h[1] === 0xff9b && ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 0x0001)) {
    return true;
  }

  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // Discard 100::/64
  if (h[0] === 0x2001 && h[1] === 0) return true; // Teredo 2001::/32
  if (h[0] === 0x2001 && h[1] === 0x0002 && h[2] === 0) return true; // BMWG 2001:2::/48
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // Documentation 2001:db8::/32
  if (h[0] === 0x2002) {
    // 6to4: block if embedded IPv4 is reserved/private
    return isBlockedIpv4Octets(h[1] >> 8, h[1] & 0xff, h[2] >> 8, h[2] & 0xff);
  }
  if ((h[0] & 0xfe00) === 0xfc00) return true; // Unique Local fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return true; // Link-Local fe80::/10
  if ((h[0] & 0xffc0) === 0xfec0) return true; // Deprecated Site-Local fec0::/10
  if ((h[0] & 0xff00) === 0xff00) return true; // Multicast ff00::/8
  return false;
}

export function isBlockedInternalHostname(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!host || host.includes("%")) return true;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".localdomain")
  ) {
    return true;
  }

  if (host.includes(":")) {
    const hextets = parseIpv6Hextets(host);
    return !hextets || isBlockedIpv6Hextets(hextets);
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    return isBlockedIpv4Octets(...ipv4);
  }

  // Reject single-label internal DNS names (e.g. "redis", "metadata", "postgres")
  if (!host.includes(".")) {
    return true;
  }

  return false;
}

function getAllowedPushHostPatterns(options?: {
  envGet?: (k: string) => string | undefined;
  allowedHostPatterns?: readonly string[];
}): string[] {
  const extraRaw = readEnvValue("WEB_PUSH_ALLOWED_ENDPOINT_HOSTS", options?.envGet);
  // Operator-supplied host overrides permit exact non-internal hostnames only;
  // reject all wildcards (`*`, `*.com`, `*.co.uk`, `*.github.io`, etc.) to prevent public-suffix broadening.
  const envExtras = extraRaw
    ? extraRaw
        .split(/[\s,;]+/)
        .map((p) => normalizeHost(p))
        .filter((p) => p.length > 0 && !p.includes("*") && !isBlockedInternalHostname(p))
    : [];
  const base = options?.allowedHostPatterns ?? DEFAULT_ALLOWED_PUSH_HOST_PATTERNS;
  return Array.from(new Set([...base.map(normalizeHost), ...envExtras])).filter(Boolean);
}

export function isAllowedWebPushHostname(
  hostname: string,
  options?: {
    envGet?: (k: string) => string | undefined;
    allowedHostPatterns?: readonly string[];
  }
): boolean {
  const host = normalizeHost(hostname);
  if (!host || isBlockedInternalHostname(host)) return false;
  if (parseIpv4Octets(host) !== null || host.includes(":")) return false;

  const patterns = getAllowedPushHostPatterns(options);
  return patterns.some((pattern) => {
    if (pattern.startsWith("*.")) {
      const base = pattern.slice(2);
      // Require >= 3 labels (e.g. `push.apple.com`) so two-label public suffixes like `*.co.uk` or `*.github.io` are rejected
      const labels = base.split(".").filter(Boolean);
      if (labels.length < 3 || base.includes("*")) return false;
      const suffix = `.${base}`;
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    if (pattern.includes("*")) return false;
    return host === pattern;
  });
}

function getDefaultDnsResolver(): PushDnsResolver | null {
  const denoGlobal = (
    globalThis as {
      Deno?: {
        resolveDns?: (query: string, recordType: "A" | "AAAA") => Promise<string[]>;
      };
    }
  ).Deno;
  if (typeof denoGlobal?.resolveDns === "function") {
    return (hostname, recordType) => denoGlobal.resolveDns!(hostname, recordType);
  }
  return null;
}

/**
 * Verifies DNS A/AAAA resolution (when available in Deno or injected in tests)
 * does not resolve a push endpoint hostname to loopback, link-local, ULA, multicast, or private IPs.
 */
export async function verifyPushEndpointNetworkSafety(
  hostname: string,
  deps?: {
    resolveDns?: PushDnsResolver;
    envGet?: (k: string) => string | undefined;
    allowedHostPatterns?: readonly string[];
  }
): Promise<{ safe: true } | { safe: false; error: string }> {
  const cleanHost = normalizeHost(hostname);
  if (!isAllowedWebPushHostname(cleanHost, deps)) {
    return { safe: false, error: "Push endpoint hostname is not in the permitted Web Push allowlist." };
  }

  const resolver = deps?.resolveDns ?? getDefaultDnsResolver();
  if (!resolver) {
    return { safe: true };
  }

  const resolvedIps: string[] = [];
  for (const recordType of ["A", "AAAA"] as const) {
    try {
      const records = await resolver(cleanHost, recordType);
      if (Array.isArray(records)) {
        for (const ip of records) {
          const cleanIp = normalizeHost(String(ip ?? ""));
          if (!cleanIp) continue;
          if (isBlockedInternalHostname(cleanIp)) {
            return {
              safe: false,
              error: "Push endpoint resolved to a restricted or non-public network address.",
            };
          }
          resolvedIps.push(cleanIp);
        }
      }
    } catch {
      // One address family (e.g. AAAA) may legitimately return NXDOMAIN/NODATA while A succeeds
    }
  }

  if (resolvedIps.length === 0) {
    return {
      safe: false,
      error: "Unable to resolve a safe public IP address for the push endpoint host.",
    };
  }

  return { safe: true };
}

/**
 * Validates a Web Push subscription endpoint URL:
 * requires strict HTTPS, length 16..2048, no credentials/control chars/non-443 ports,
 * rejects internal/reserved/IPv4-mapped addresses, and enforces trusted Web Push provider hosts.
 */
export function validatePushEndpointUrl(
  rawEndpoint: unknown,
  options?: {
    envGet?: (k: string) => string | undefined;
    allowedHostPatterns?: readonly string[];
  }
): {
  valid: true;
  endpoint: string;
  origin: string;
  host: string;
  hostname: string;
} | {
  valid: false;
  error: string;
} {
  const raw = String(rawEndpoint ?? "").trim();
  if (!raw || raw.length < 16 || raw.length > 2048) {
    return { valid: false, error: "Push endpoint URL must be between 16 and 2048 characters." };
  }
  if (/[\s\r\n\0]/.test(raw)) {
    return { valid: false, error: "Push endpoint URL must not contain whitespace or control characters." };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { valid: false, error: "Push endpoint is not a valid URL." };
  }

  if (parsed.protocol !== "https:") {
    return { valid: false, error: "Push endpoint must use the HTTPS protocol." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: "Push endpoint must not embed credentials." };
  }
  if (parsed.port && parsed.port !== "443") {
    return { valid: false, error: "Push endpoint must use default HTTPS port 443." };
  }
  const hostname = normalizeHost(parsed.hostname);
  if (isBlockedInternalHostname(hostname)) {
    return { valid: false, error: "Push endpoint hostname is not permitted." };
  }
  if (!isAllowedWebPushHostname(hostname, options)) {
    return { valid: false, error: "Push endpoint host is not a supported Web Push provider." };
  }

  return {
    valid: true,
    endpoint: parsed.toString(),
    origin: parsed.origin,
    host: parsed.host,
    hostname,
  };
}

/**
 * Validates subscriber P-256 ECDH public key (`p256dh`, 65 bytes uncompressed `0x04 || x || y`)
 * and 16-byte Web Push authentication secret (`auth`).
 */
export function validateSubscriberKeyMaterial(
  rawP256dh: unknown,
  rawAuth: unknown
): {
  valid: true;
  p256dh: string;
  auth: string;
  p256dhBytes: Uint8Array<ArrayBuffer>;
  authBytes: Uint8Array<ArrayBuffer>;
} | {
  valid: false;
  error: string;
} {
  const p256dhClean = String(rawP256dh ?? "").trim();
  const authClean = String(rawAuth ?? "").trim();
  if (!p256dhClean || !authClean) {
    return { valid: false, error: "Both p256dh and auth subscription keys are required." };
  }

  let p256dhBytes: Uint8Array<ArrayBuffer>;
  let authBytes: Uint8Array<ArrayBuffer>;
  try {
    p256dhBytes = base64UrlDecode(p256dhClean);
    authBytes = base64UrlDecode(authClean);
  } catch {
    return { valid: false, error: "Subscription keys must be valid base64url strings." };
  }

  if (p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04) {
    return {
      valid: false,
      error: "Invalid p256dh key: expected 65-byte uncompressed P-256 public point.",
    };
  }
  if (authBytes.length !== 16) {
    return {
      valid: false,
      error: "Invalid auth secret: expected 16-byte Web Push authentication secret.",
    };
  }

  return {
    valid: true,
    p256dh: base64UrlEncode(p256dhBytes),
    auth: base64UrlEncode(authBytes),
    p256dhBytes,
    authBytes,
  };
}

/**
 * Cryptographically verifies via Web Crypto ECDH P-256 import that a decoded 65-byte
 * `p256dh` public key lies on the NIST P-256 elliptic curve.
 */
export async function validateSubscriberCurvePoint(
  p256dhBytes: Uint8Array<ArrayBuffer>
): Promise<{ valid: true } | { valid: false; error: string }> {
  try {
    await crypto.subtle.importKey(
      "raw",
      p256dhBytes,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      []
    );
    return { valid: true };
  } catch {
    return {
      valid: false,
      error: "Invalid p256dh key: public point does not lie on the P-256 curve.",
    };
  }
}

export async function validateSubscriberKeyMaterialAsync(
  rawP256dh: unknown,
  rawAuth: unknown
): Promise<
  | {
      valid: true;
      p256dh: string;
      auth: string;
      p256dhBytes: Uint8Array<ArrayBuffer>;
      authBytes: Uint8Array<ArrayBuffer>;
    }
  | { valid: false; error: string }
> {
  const syncRes = validateSubscriberKeyMaterial(rawP256dh, rawAuth);
  if (!syncRes.valid) return syncRes;

  const curveRes = await validateSubscriberCurvePoint(syncRes.p256dhBytes);
  if (!curveRes.valid) return curveRes;

  return syncRes;
}

export function validateVapidSubject(rawSubject: string): void {
  const subject = String(rawSubject ?? "").trim();
  if (!subject || /[\s\r\n\0]/.test(subject)) {
    throw new Error("VAPID_SUBJECT must not be empty or contain whitespace or control characters.");
  }

  if (subject.startsWith("mailto:")) {
    const email = subject.slice("mailto:".length);
    if (/[<>?,:;]/.test(email) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(email)) {
      throw new Error("VAPID_SUBJECT mailto: address must be a valid email address.");
    }
    const domain = email.slice(email.lastIndexOf("@") + 1);
    if (isBlockedInternalHostname(domain)) {
      throw new Error("VAPID_SUBJECT mailto: domain must not reference internal or loopback hosts.");
    }
    return;
  }

  if (subject.startsWith("https://")) {
    let parsed: URL;
    try {
      parsed = new URL(subject);
    } catch {
      throw new Error("VAPID_SUBJECT https:// value must be a valid URL.");
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      throw new Error("VAPID_SUBJECT https:// URL must not embed credentials.");
    }
    if (parsed.port && parsed.port !== "443") {
      throw new Error("VAPID_SUBJECT https:// URL must use default HTTPS port 443.");
    }
    if (isBlockedInternalHostname(parsed.hostname)) {
      throw new Error("VAPID_SUBJECT https:// URL must not point to an internal or loopback host.");
    }
    return;
  }

  throw new Error("VAPID_SUBJECT must be a valid mailto: email or public https:// URL per RFC 8292.");
}

/**
 * Reads and validates VAPID environment configuration (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`).
 * Throws explicitly when missing or malformed; never falls back to hardcoded keys.
 */
export function readVapidConfig(envGet?: (key: string) => string | undefined): VapidConfig {
  const pubRaw = readEnvValue("VAPID_PUBLIC_KEY", envGet);
  const privRaw = readEnvValue("VAPID_PRIVATE_KEY", envGet);
  const subject = readEnvValue("VAPID_SUBJECT", envGet);

  if (!pubRaw || !privRaw || !subject) {
    throw new Error(
      "Missing required VAPID environment secrets (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT)."
    );
  }

  validateVapidSubject(subject);

  let publicKeyBytes: Uint8Array<ArrayBuffer>;
  let privateKeyBytes: Uint8Array<ArrayBuffer>;
  try {
    publicKeyBytes = base64UrlDecode(pubRaw);
    privateKeyBytes = base64UrlDecode(privRaw);
  } catch {
    throw new Error("VAPID keys must be valid base64url-encoded values.");
  }

  if (publicKeyBytes.length !== 65 || publicKeyBytes[0] !== 0x04) {
    throw new Error("VAPID_PUBLIC_KEY must decode to an uncompressed 65-byte P-256 public key.");
  }
  if (privateKeyBytes.length !== 32) {
    throw new Error("VAPID_PRIVATE_KEY must decode to a 32-byte P-256 private scalar.");
  }

  return {
    publicKeyBase64Url: base64UrlEncode(publicKeyBytes),
    privateKeyBase64Url: base64UrlEncode(privateKeyBytes),
    subject,
    publicKeyBytes,
    privateKeyBytes,
  };
}

async function importVapidSigningKey(vapid: VapidConfig): Promise<CryptoKey> {
  const x = base64UrlEncode(vapid.publicKeyBytes.subarray(1, 33));
  const y = base64UrlEncode(vapid.publicKeyBytes.subarray(33, 65));
  const d = base64UrlEncode(vapid.privateKeyBytes);

  return crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d, ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
}

/**
 * Verifies that `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` form a valid, matching
 * NIST P-256 ECDSA keypair by signing and verifying a fixed domain-separated challenge.
 */
export async function verifyVapidKeyPairCorrespondence(vapid: VapidConfig): Promise<void> {
  const challenge = textEncoder.encode("sgi-vapid-keypair-selfcheck-v1");
  try {
    const [signingKey, verifyKey] = await Promise.all([
      importVapidSigningKey(vapid),
      crypto.subtle.importKey(
        "raw",
        vapid.publicKeyBytes,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"]
      ),
    ]);
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signingKey,
      challenge
    );
    const matches = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifyKey,
      signature,
      challenge
    );
    if (!matches) {
      throw new Error("Signature verification mismatch.");
    }
  } catch {
    throw new Error(
      "Invalid VAPID keypair: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY do not form a matching P-256 ECDSA pair."
    );
  }
}

export async function loadValidatedVapidConfig(
  envGet?: (key: string) => string | undefined
): Promise<VapidConfig> {
  const config = readVapidConfig(envGet);
  await verifyVapidKeyPairCorrespondence(config);
  return config;
}

/**
 * Generates an RFC 8292 ES256 VAPID `Authorization` header (`vapid t=<jwt>, k=<public_key>`).
 */
export async function buildVapidAuthorizationHeader(params: {
  endpointOrigin: string;
  vapid: VapidConfig;
  nowSeconds?: number;
  ttlSeconds?: number;
}): Promise<string> {
  const nowSec = Math.floor(params.nowSeconds ?? Date.now() / 1000);
  const ttl = Math.min(Math.max(Math.floor(params.ttlSeconds ?? DEFAULT_VAPID_TTL_SECONDS), 60), 24 * 3600);
  const exp = nowSec + ttl;

  const headerB64 = base64UrlEncode(
    textEncoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))
  );
  const payloadB64 = base64UrlEncode(
    textEncoder.encode(
      JSON.stringify({
        aud: params.endpointOrigin,
        exp,
        sub: params.vapid.subject,
      })
    )
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const signingKey = await importVapidSigningKey(params.vapid);

  const rawSig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signingKey,
      textEncoder.encode(signingInput)
    )
  );

  if (rawSig.length !== 64) {
    throw new Error(`Unexpected ES256 signature length (${rawSig.length}).`);
  }

  const jwt = `${signingInput}.${base64UrlEncode(rawSig)}`;
  return `vapid t=${jwt}, k=${params.vapid.publicKeyBase64Url}`;
}

/**
 * Encrypts a Web Push payload according to RFC 8291 & RFC 8188 (`aes128gcm`).
 */
export async function encryptWebPushPayload(params: {
  plaintext: Uint8Array<ArrayBuffer>;
  p256dh: string;
  auth: string;
  saltOverride?: Uint8Array<ArrayBuffer>;
  ephemeralKeyPairOverride?: CryptoKeyPair;
}): Promise<Uint8Array<ArrayBuffer>> {
  if (params.plaintext.length > MAX_PUSH_PLAINTEXT_BYTES) {
    throw new Error(
      `Web Push plaintext exceeds ${MAX_PUSH_PLAINTEXT_BYTES} bytes (${params.plaintext.length} bytes).`
    );
  }

  const keyCheck = validateSubscriberKeyMaterial(params.p256dh, params.auth);
  if (!keyCheck.valid) {
    throw new Error(keyCheck.error);
  }

  const uaPublicBytes = keyCheck.p256dhBytes;
  const authSecretBytes = keyCheck.authBytes;

  const salt =
    params.saltOverride ??
    (() => {
      const s = new Uint8Array(new ArrayBuffer(16));
      crypto.getRandomValues(s);
      return s;
    })();
  if (salt.length !== 16) {
    throw new Error("RFC 8291 salt must be exactly 16 bytes.");
  }

  const asKeyPair =
    params.ephemeralKeyPairOverride ??
    ((await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"]
    )) as CryptoKeyPair);

  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey("raw", asKeyPair.publicKey)
  );
  if (asPublicBytes.length !== 65 || asPublicBytes[0] !== 0x04) {
    throw new Error("Failed to export 65-byte ephemeral ECDH public key.");
  }

  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    uaPublicBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );

  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublicKey },
      asKeyPair.privateKey,
      256
    )
  );

  // Step 1 (RFC 8291 Section 3.3): IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, 32)
  const webPushInfo = concatBytes(
    textEncoder.encode("WebPush: info\u0000"),
    uaPublicBytes,
    asPublicBytes
  );
  const ecdhHkdfKey = await crypto.subtle.importKey("raw", ecdhSecret, "HKDF", false, [
    "deriveBits",
  ]);
  const ikmBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: authSecretBytes, info: webPushInfo },
      ecdhHkdfKey,
      256
    )
  );

  // Step 2 (RFC 8188 Section 2.2-2.3): CEK (16 bytes) + Nonce (12 bytes)
  const ikmHkdfKey = await crypto.subtle.importKey("raw", ikmBytes, "HKDF", false, [
    "deriveBits",
  ]);
  const cekBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: textEncoder.encode("Content-Encoding: aes128gcm\u0000"),
      },
      ikmHkdfKey,
      128
    )
  );
  const nonceBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: textEncoder.encode("Content-Encoding: nonce\u0000"),
      },
      ikmHkdfKey,
      96
    )
  );

  const cekKey = await crypto.subtle.importKey("raw", cekBytes, { name: "AES-GCM" }, false, [
    "encrypt",
  ]);

  // Single final record delimiter 0x02 per RFC 8188
  const paddedPlaintext = concatBytes(params.plaintext, new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonceBytes, tagLength: 128 },
      cekKey,
      paddedPlaintext
    )
  );

  // Header: salt (16) || rs uint32 BE (4, 4096) || idlen uint8 (1, 65) || keyid (asPublic, 65)
  const headerMeta = new Uint8Array(new ArrayBuffer(5));
  const dv = new DataView(headerMeta.buffer);
  dv.setUint32(0, 4096, false);
  headerMeta[4] = asPublicBytes.length;

  return concatBytes(salt, headerMeta, asPublicBytes, ciphertext);
}

/**
 * Validates internal notification `target_path` before placing into push payload so a Service Worker
 * never navigates outside SGI or into unexpected schemes/paths.
 */
export function validatePushTargetPath(rawPath: unknown): string {
  const candidate = String(rawPath ?? "").trim();
  if (!candidate || !candidate.startsWith("/") || candidate.startsWith("//")) {
    return "/notifications";
  }
  if (candidate.includes("\\") || candidate.includes("..") || /[\u0000-\u001F\u007F]/.test(candidate)) {
    return "/notifications";
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate, "https://sgi.internal");
  } catch {
    return "/notifications";
  }
  if (parsed.origin !== "https://sgi.internal") {
    return "/notifications";
  }

  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  const validRoutePatterns = [
    /^\/notifications$/,
    /^\/legal$/,
    /^\/dashboard$/,
    /^\/academics$/,
    /^\/academics\/semester\/[1-8]$/,
    /^\/sgi-growth$/,
    /^\/attendance$/,
    /^\/achievements$/,
    /^\/sap$/,
    /^\/leap$/,
    /^\/calendar$/,
    /^\/announcements$/,
    /^\/reports$/,
    /^\/about$/,
    /^\/contact$/,
    /^\/profile$/,
    /^\/mentor\/(dashboard|students|approvals|attendance|coding-profiles|sap|leap|calendar|announcements|profile|about|contact)$/,
    /^\/admin\/(dashboard|users|academics|attendance|coding-profiles|sap|leap|announcements|reports|audit-logs|settings|profile)$/,
  ];

  if (!validRoutePatterns.some((re) => re.test(pathname))) {
    return "/notifications";
  }
  return `${pathname}${parsed.search}${parsed.hash}`;
}

function clampUtf8Text(input: string, maxChars: number): string {
  const cleaned = String(input ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 3))}...`;
}

/**
 * Builds a bounded UTF-8 JSON push notification payload guaranteed <= MAX_PUSH_PLAINTEXT_BYTES.
 */
export function buildSanitizedPushPayloadBytes(input: {
  notificationId: string;
  title: string;
  messagePlain: string;
  category: string;
  targetPath: string;
  relatedRecordId?: string | null;
  createdAt?: string | null;
}): {
  payload: SanitizedPushNotificationPayload;
  bytes: Uint8Array<ArrayBuffer>;
} {
  const safeTargetPath = validatePushTargetPath(input.targetPath);
  const category = clampUtf8Text(input.category || "Notification", 64);
  const timestamp = String(input.createdAt || new Date().toISOString());

  let titleCap = 120;
  let bodyCap = 600;

  for (let i = 0; i < 4; i++) {
    const payload: SanitizedPushNotificationPayload = {
      title: clampUtf8Text(input.title || "SGI Notification", titleCap),
      body: clampUtf8Text(input.messagePlain || "", bodyCap),
      category,
      notificationId: String(input.notificationId),
      ...(input.relatedRecordId ? { relatedRecordId: clampUtf8Text(input.relatedRecordId, 80) } : {}),
      targetPath: safeTargetPath,
      timestamp,
    };

    const encoded = textEncoder.encode(JSON.stringify(payload));
    const copy = new Uint8Array(new ArrayBuffer(encoded.length));
    copy.set(encoded);
    if (copy.length <= MAX_PUSH_PLAINTEXT_BYTES) {
      return { payload, bytes: copy };
    }
    titleCap = Math.max(40, Math.floor(titleCap / 2));
    bodyCap = Math.max(80, Math.floor(bodyCap / 2));
  }

  const fallbackPayload: SanitizedPushNotificationPayload = {
    title: "SGI Notification",
    body: "You have a new institutional update in SGI.",
    category,
    notificationId: String(input.notificationId),
    targetPath: safeTargetPath,
    timestamp,
  };
  const encoded = textEncoder.encode(JSON.stringify(fallbackPayload));
  const copy = new Uint8Array(new ArrayBuffer(encoded.length));
  copy.set(encoded);
  return { payload: fallbackPayload, bytes: copy };
}

/**
 * Classifies HTTP status from Web Push services (FCM, Mozilla Autopush, Apple Web Push, etc.).
 */
export function classifyPushProviderStatus(httpStatus: number): DeliveryOutcomeClassification {
  if (httpStatus >= 200 && httpStatus < 300) {
    return "SENT";
  }
  if (httpStatus >= 300 && httpStatus < 400) {
    // Web Push endpoints must not redirect; treat any 3xx redirect response as terminal failure
    return "TERMINAL_FAILED";
  }
  if (httpStatus === 404 || httpStatus === 410) {
    return "EXPIRED_ENDPOINT";
  }
  if (httpStatus === 408 || httpStatus === 425 || httpStatus === 429 || httpStatus >= 500) {
    return "RETRY";
  }
  return "TERMINAL_FAILED";
}

/**
 * Bounded exponential backoff: 60s, 120s, 240s, 480s, ... capped at 3600s (1 hour).
 */
export function computeRetryBackoffSeconds(nextAttemptCount: number): number {
  const attempt = Math.max(1, Math.floor(nextAttemptCount));
  return Math.min(MAX_RETRY_BACKOFF_SECONDS, 60 * Math.pow(2, attempt - 1));
}

function createBoundedTimeoutSignal(timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timerId = setTimeout(() => {
    const timeoutErr =
      typeof DOMException !== "undefined"
        ? new DOMException("Push delivery request timed out.", "TimeoutError")
        : Object.assign(new Error("Push delivery request timed out."), { name: "TimeoutError" });
    controller.abort(timeoutErr);
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timerId),
  };
}

export async function sendEncryptedWebPush(params: {
  subscription: PushSubscriptionMaterial;
  plaintextBytes: Uint8Array<ArrayBuffer>;
  vapid: VapidConfig;
  ttlSeconds?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  nowSeconds?: number;
  envGet?: (key: string) => string | undefined;
  allowedHostPatterns?: readonly string[];
  resolveDns?: PushDnsResolver;
  onBeforeHttpRequest?: () => void;
}): Promise<{
  outcome: DeliveryOutcomeClassification;
  httpStatus: number | null;
  error: string | null;
}> {
  const endpointCheck = validatePushEndpointUrl(params.subscription.endpoint, {
    envGet: params.envGet,
    allowedHostPatterns: params.allowedHostPatterns,
  });
  if (!endpointCheck.valid) {
    return {
      outcome: "TERMINAL_FAILED",
      httpStatus: null,
      error: endpointCheck.error,
    };
  }

  const dnsCheck = await verifyPushEndpointNetworkSafety(endpointCheck.hostname, {
    resolveDns: params.resolveDns,
    envGet: params.envGet,
    allowedHostPatterns: params.allowedHostPatterns,
  });
  if (!dnsCheck.safe) {
    return {
      outcome: "TERMINAL_FAILED",
      httpStatus: null,
      error: dnsCheck.error,
    };
  }

  let bodyBytes: Uint8Array<ArrayBuffer>;
  let authHeader: string;
  try {
    bodyBytes = await encryptWebPushPayload({
      plaintext: params.plaintextBytes,
      p256dh: params.subscription.p256dh,
      auth: params.subscription.auth,
    });
    authHeader = await buildVapidAuthorizationHeader({
      endpointOrigin: endpointCheck.origin,
      vapid: params.vapid,
      nowSeconds: params.nowSeconds,
    });
  } catch (err) {
    return {
      outcome: "TERMINAL_FAILED",
      httpStatus: null,
      error: err instanceof Error ? err.message : "Failed to encrypt or sign push message.",
    };
  }

  const doFetch = params.fetchImpl ?? fetch;
  const ttl = Math.min(Math.max(Math.floor(params.ttlSeconds ?? DEFAULT_PUSH_TTL_SECONDS), 60), 2419200);
  const timeoutMs = Math.min(
    Math.max(Math.floor(params.timeoutMs ?? DEFAULT_PUSH_REQUEST_TIMEOUT_MS), 250),
    30000
  );
  const timeoutControl = createBoundedTimeoutSignal(timeoutMs);

  try {
    params.onBeforeHttpRequest?.();
    const res = await doFetch(endpointCheck.endpoint, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(ttl),
        Urgency: params.urgency ?? "normal",
      },
      body: bodyBytes,
      redirect: "error",
      signal: timeoutControl.signal,
    });

    if (res.type === "opaqueredirect") {
      return {
        outcome: "TERMINAL_FAILED",
        httpStatus: res.status || null,
        error: "Push provider attempted a forbidden HTTP redirect.",
      };
    }

    const outcome = classifyPushProviderStatus(res.status);
    if (outcome === "SENT") {
      return { outcome, httpStatus: res.status, error: null };
    }
    return {
      outcome,
      httpStatus: res.status,
      error: `Push provider responded with HTTP ${res.status}.`,
    };
  } catch (err) {
    const isTimeoutOrAbort =
      (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) ||
      timeoutControl.signal.aborted;
    if (isTimeoutOrAbort) {
      return {
        outcome: "RETRY",
        httpStatus: null,
        error: "Push delivery request timed out.",
      };
    }

    const msg = err instanceof Error ? err.message : "Push transport error.";
    if (/redirect/i.test(msg)) {
      return {
        outcome: "TERMINAL_FAILED",
        httpStatus: null,
        error: "Push provider redirect was rejected for SSRF protection.",
      };
    }

    return {
      outcome: "RETRY",
      httpStatus: null,
      error: `Push transport error: ${msg}`,
    };
  } finally {
    timeoutControl.cleanup();
  }
}
