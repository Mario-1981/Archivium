import crypto from 'node:crypto';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { assertSafeExternalUrl } from './security.ts';

export const POST_QUANTUM_OIDC_ALGORITHMS = ['ML-DSA-65', 'ML-DSA-87', 'ML-DSA-44'] as const;

export const CLASSICAL_OIDC_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
] as const;

export const SUPPORTED_OIDC_ALGORITHMS = [
  ...POST_QUANTUM_OIDC_ALGORITHMS,
  ...CLASSICAL_OIDC_ALGORITHMS,
] as const;

export type PostQuantumOidcAlg = (typeof POST_QUANTUM_OIDC_ALGORITHMS)[number];
export type ClassicalOidcAlg = (typeof CLASSICAL_OIDC_ALGORITHMS)[number];
export type SupportedOidcAlg = (typeof SUPPORTED_OIDC_ALGORITHMS)[number];

const SUPPORTED_ALG_SET = new Set<string>(SUPPORTED_OIDC_ALGORITHMS);
const PQC_ALG_SET = new Set<string>(POST_QUANTUM_OIDC_ALGORITHMS);

const ML_DSA_SPECS: Record<
  PostQuantumOidcAlg,
  {
    verifier: typeof ml_dsa65;
    publicKeyBytes: number;
    signatureBytes: number;
    nistLevel: number;
  }
> = {
  'ML-DSA-44': {
    verifier: ml_dsa44,
    publicKeyBytes: ml_dsa44.lengths.publicKey ?? 1312,
    signatureBytes: ml_dsa44.lengths.signature ?? 2420,
    nistLevel: 2,
  },
  'ML-DSA-65': {
    verifier: ml_dsa65,
    publicKeyBytes: ml_dsa65.lengths.publicKey ?? 1952,
    signatureBytes: ml_dsa65.lengths.signature ?? 3309,
    nistLevel: 3,
  },
  'ML-DSA-87': {
    verifier: ml_dsa87,
    publicKeyBytes: ml_dsa87.lengths.publicKey ?? 2592,
    signatureBytes: ml_dsa87.lengths.signature ?? 4627,
    nistLevel: 5,
  },
};

export interface OidcJwk {
  kty: string;
  alg?: string;
  use?: string;
  kid?: string;
  key_ops?: string[];
  /** RFC 9864 / JOSE AKP raw public key (base64url) for ML-DSA-44 / ML-DSA-65 / ML-DSA-87 */
  pub?: string;
  /** RSA parameters */
  n?: string;
  e?: string;
  /** EC / OKP parameters */
  crv?: string;
  x?: string;
  y?: string;
}

export interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
  id_token_signing_alg_values_supported?: string[];
  code_challenge_methods_supported?: string[];
  scopes_supported?: string[];
}

export interface VerifiedIdTokenResult {
  header: {
    alg: SupportedOidcAlg;
    kid?: string;
    typ?: string;
  };
  claims: Record<string, unknown> & {
    iss: string;
    sub: string;
    aud: string | string[];
    exp: number;
    iat?: number;
    nbf?: number;
    nonce?: string;
    email?: string;
    email_verified?: boolean;
    preferred_username?: string;
    name?: string;
    given_name?: string;
    family_name?: string;
  };
  signingAlg: SupportedOidcAlg;
  postQuantum: boolean;
  keyId: string | null;
}

export interface OidcProviderTestReport {
  ok: true;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  userinfoEndpoint: string | null;
  endSessionEndpoint: string | null;
  pkceS256Supported: boolean;
  advertisedAlgorithms: string[];
  compatibleAlgorithms: string[];
  postQuantumAlgorithms: string[];
  postQuantumReady: boolean;
  jwksKeyCount: number;
  jwksKeys: Array<{
    kid: string | null;
    kty: string;
    alg: string | null;
    use: string | null;
    postQuantum: boolean;
    supported: boolean;
  }>;
  supportedByArchivium: readonly string[];
  latencyMs: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_ID_TOKEN_LENGTH = 32_768; // ML-DSA-87 JWTs are typically ~6.5 KB; 32 KB gives generous headroom
const CLOCK_SKEW_SECONDS = 60;

const discoveryCache = new Map<string, CacheEntry<OidcDiscoveryDocument>>();
const jwksCache = new Map<string, CacheEntry<OidcJwk[]>>();

export function normalizeIssuerUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function isPostQuantumOidcAlgorithm(alg: string | null | undefined): boolean {
  return typeof alg === 'string' && PQC_ALG_SET.has(alg);
}

export function isSupportedOidcAlgorithm(alg: string | null | undefined): alg is SupportedOidcAlg {
  return typeof alg === 'string' && SUPPORTED_ALG_SET.has(alg);
}

function decodeBase64UrlToBuffer(segment: string): Buffer {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new Error('Ungültige Base64URL-Kodierung im OIDC-Token oder JWK.');
  }
  const padded = segment + '='.repeat((4 - (segment.length % 4)) % 4);
  return Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function parseJsonSegment<T>(segment: string, label: string): T {
  try {
    const raw = decodeBase64UrlToBuffer(segment).toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Kein JSON-Objekt');
    }
    return parsed as T;
  } catch {
    throw new Error(`Ungültiger OIDC-JWT-${label}.`);
  }
}

async function fetchJsonWithSafety<T>(url: string): Promise<T> {
  assertSafeExternalUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Archivium-OIDC/1.0',
      },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`OIDC-Endpunkt antwortete mit HTTP ${res.status}.`);
    }
    const text = await res.text();
    if (text.length > 512_000) {
      throw new Error('OIDC-Antwort überschreitet das zulässige Größenlimit.');
    }
    return JSON.parse(text) as T;
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Zeitüberschreitung beim Verbinden mit dem OIDC-Anbieter.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverOidcProvider(
  issuerUrl: string,
  forceRefresh = false
): Promise<OidcDiscoveryDocument> {
  const normalized = normalizeIssuerUrl(issuerUrl);
  assertSafeExternalUrl(normalized);

  const cached = discoveryCache.get(normalized);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const discoveryUrl = `${normalized}/.well-known/openid-configuration`;
  const doc = await fetchJsonWithSafety<Partial<OidcDiscoveryDocument>>(discoveryUrl);

  if (
    !doc ||
    typeof doc.issuer !== 'string' ||
    typeof doc.authorization_endpoint !== 'string' ||
    typeof doc.token_endpoint !== 'string' ||
    typeof doc.jwks_uri !== 'string'
  ) {
    throw new Error(
      'OIDC Discovery-Dokument (/.well-known/openid-configuration) ist unvollständig.'
    );
  }

  // Prevent OIDC issuer mix-up attacks
  if (normalizeIssuerUrl(doc.issuer) !== normalized) {
    throw new Error(
      `OIDC Issuer-Abweichung: Konfiguriert „${normalized}“, gemeldet „${normalizeIssuerUrl(doc.issuer)}“.`
    );
  }

  assertSafeExternalUrl(doc.authorization_endpoint);
  assertSafeExternalUrl(doc.token_endpoint);
  assertSafeExternalUrl(doc.jwks_uri);
  if (doc.userinfo_endpoint) {
    assertSafeExternalUrl(doc.userinfo_endpoint);
  }
  let verifiedEndSessionEndpoint: string | undefined;
  if (typeof doc.end_session_endpoint === 'string' && doc.end_session_endpoint.trim().length > 0) {
    const candidate = doc.end_session_endpoint.trim();
    assertSafeExternalUrl(candidate);
    verifiedEndSessionEndpoint = candidate;
  }

  const verifiedDoc: OidcDiscoveryDocument = {
    issuer: doc.issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    jwks_uri: doc.jwks_uri,
    userinfo_endpoint: doc.userinfo_endpoint,
    end_session_endpoint: verifiedEndSessionEndpoint,
    id_token_signing_alg_values_supported: Array.isArray(doc.id_token_signing_alg_values_supported)
      ? doc.id_token_signing_alg_values_supported.filter((a): a is string => typeof a === 'string')
      : undefined,
    code_challenge_methods_supported: Array.isArray(doc.code_challenge_methods_supported)
      ? doc.code_challenge_methods_supported.filter((a): a is string => typeof a === 'string')
      : undefined,
    scopes_supported: Array.isArray(doc.scopes_supported)
      ? doc.scopes_supported.filter((a): a is string => typeof a === 'string')
      : undefined,
  };

  discoveryCache.set(normalized, {
    value: verifiedDoc,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });

  return verifiedDoc;
}

export async function fetchProviderJwks(
  jwksUri: string,
  forceRefresh = false
): Promise<OidcJwk[]> {
  assertSafeExternalUrl(jwksUri);

  const cached = jwksCache.get(jwksUri);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const data = await fetchJsonWithSafety<{ keys?: unknown }>(jwksUri);
  if (!data || !Array.isArray(data.keys)) {
    throw new Error('Ungültige JWKS-Antwort des OIDC-Anbieters (Schlüsselliste fehlt).');
  }

  const keys = data.keys.filter(
    (k): k is OidcJwk => Boolean(k && typeof k === 'object' && typeof (k as OidcJwk).kty === 'string')
  );

  jwksCache.set(jwksUri, {
    value: keys,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });

  return keys;
}

function isJwkAllowedForSigning(jwk: OidcJwk): boolean {
  if (jwk.use && jwk.use !== 'sig') return false;
  if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes('verify')) return false;
  return true;
}

function extractMlDsaPublicKey(jwk: OidcJwk, alg: PostQuantumOidcAlg): Uint8Array | null {
  if (!isJwkAllowedForSigning(jwk)) return null;
  if (jwk.alg && jwk.alg !== alg) return null;

  const spec = ML_DSA_SPECS[alg];
  let rawKeyB64: string | null = null;

  // Standard RFC 9864 / JOSE PQC / Pocket ID format: kty="AKP", alg="ML-DSA-65"|"ML-DSA-87", pub="<base64url>"
  if (jwk.kty === 'AKP' && typeof jwk.pub === 'string' && jwk.pub.length > 0) {
    rawKeyB64 = jwk.pub;
  } else if (
    // Compatibility fallback for early-draft providers emitting kty="OKP", crv="ML-DSA-65"|"ML-DSA-87", x="<base64url>"
    jwk.kty === 'OKP' &&
    jwk.crv === alg &&
    typeof jwk.x === 'string' &&
    jwk.x.length > 0
  ) {
    rawKeyB64 = jwk.x;
  }

  if (!rawKeyB64) return null;

  try {
    const buf = decodeBase64UrlToBuffer(rawKeyB64);
    if (buf.length !== spec.publicKeyBytes) {
      return null;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

function verifyMlDsaSignature(
  alg: PostQuantumOidcAlg,
  signingInput: Uint8Array,
  signature: Uint8Array,
  jwk: OidcJwk
): boolean {
  const spec = ML_DSA_SPECS[alg];
  if (signature.length !== spec.signatureBytes) {
    return false;
  }
  const pubKey = extractMlDsaPublicKey(jwk, alg);
  if (!pubKey) {
    return false;
  }
  try {
    // Pure ML-DSA verification (FIPS 204, empty context string per IETF JOSE ML-DSA spec)
    return spec.verifier.verify(signature, signingInput, pubKey);
  } catch {
    return false;
  }
}

function verifyClassicalSignature(
  alg: ClassicalOidcAlg,
  signingInput: Buffer,
  signature: Buffer,
  jwk: OidcJwk
): boolean {
  if (!isJwkAllowedForSigning(jwk)) return false;
  if (jwk.alg && jwk.alg !== alg) return false;

  try {
    if (alg === 'RS256' || alg === 'RS384' || alg === 'RS512') {
      if (jwk.kty !== 'RSA') return false;
      const hashAlg = alg === 'RS256' ? 'sha256' : alg === 'RS384' ? 'sha384' : 'sha512';
      const keyObj = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
      return crypto.verify(hashAlg, signingInput, keyObj, signature);
    }

    if (alg === 'PS256' || alg === 'PS384' || alg === 'PS512') {
      if (jwk.kty !== 'RSA') return false;
      const hashAlg = alg === 'PS256' ? 'sha256' : alg === 'PS384' ? 'sha384' : 'sha512';
      const saltLength = alg === 'PS256' ? 32 : alg === 'PS384' ? 48 : 64;
      const keyObj = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
      return crypto.verify(
        hashAlg,
        signingInput,
        {
          key: keyObj,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength,
        },
        signature
      );
    }

    if (alg === 'ES256' || alg === 'ES384' || alg === 'ES512') {
      if (jwk.kty !== 'EC') return false;
      const expectedCrv = alg === 'ES256' ? 'P-256' : alg === 'ES384' ? 'P-384' : 'P-521';
      if (jwk.crv !== expectedCrv) return false;
      const hashAlg = alg === 'ES256' ? 'sha256' : alg === 'ES384' ? 'sha384' : 'sha512';
      const keyObj = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
      return crypto.verify(
        hashAlg,
        signingInput,
        { key: keyObj, dsaEncoding: 'ieee-p1363' },
        signature
      );
    }

    if (alg === 'EdDSA') {
      if (jwk.kty !== 'OKP' || (jwk.crv !== 'Ed25519' && jwk.crv !== 'Ed448')) return false;
      const keyObj = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
      return crypto.verify(null, signingInput, keyObj, signature);
    }

    return false;
  } catch {
    return false;
  }
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Cryptographically verifies an OIDC ID Token against a JWKS key set.
 * Supports Post-Quantum FIPS 204 ML-DSA-65, ML-DSA-87, ML-DSA-44 (RFC 9864 AKP JWK)
 * as well as classical RS256/384/512, PS256/384/512, ES256/384/512, and EdDSA.
 */
export function verifyOidcIdTokenAgainstJwks(options: {
  idToken: string;
  jwks: OidcJwk[];
  expectedIssuer: string;
  expectedClientId: string;
  expectedNonce?: string | null;
  nowSeconds?: number;
}): VerifiedIdTokenResult {
  const { idToken, jwks, expectedIssuer, expectedClientId, expectedNonce } = options;

  if (!idToken || typeof idToken !== 'string' || idToken.length > MAX_ID_TOKEN_LENGTH) {
    throw new Error('Ungültiges oder zu großes OIDC ID-Token.');
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('OIDC ID-Token entspricht nicht dem JWS-Kompaktformat (3 Segmente).');
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = parseJsonSegment<{ alg?: unknown; kid?: unknown; typ?: unknown }>(
    headerSeg,
    'Header'
  );
  const payload = parseJsonSegment<Record<string, unknown>>(payloadSeg, 'Payload');

  if (typeof header.alg !== 'string' || !header.alg) {
    throw new Error('Signaturalgorithmus (alg) fehlt im OIDC ID-Token.');
  }

  if (header.alg.toLowerCase() === 'none' || header.alg.startsWith('HS')) {
    throw new Error(
      `Unsicherer bzw. nicht erlaubter ID-Token-Algorithmus „${header.alg}“ wurde abgelehnt.`
    );
  }

  if (!isSupportedOidcAlgorithm(header.alg)) {
    throw new Error(
      `Signaturalgorithmus „${header.alg}“ wird nicht unterstützt. Unterstützt: ${SUPPORTED_OIDC_ALGORITHMS.join(', ')}.`
    );
  }

  const alg: SupportedOidcAlg = header.alg;
  const kid = typeof header.kid === 'string' && header.kid.length > 0 ? header.kid : undefined;

  const signingInputBuf = Buffer.from(`${headerSeg}.${payloadSeg}`, 'ascii');
  const signingInputBytes = new Uint8Array(
    signingInputBuf.buffer,
    signingInputBuf.byteOffset,
    signingInputBuf.byteLength
  );
  const sigBuf = decodeBase64UrlToBuffer(sigSeg);
  const sigBytes = new Uint8Array(sigBuf.buffer, sigBuf.byteOffset, sigBuf.byteLength);

  // Filter candidate JWKs strictly by kid if specified
  const candidates = kid ? jwks.filter((k) => k.kid === kid) : jwks;
  if (candidates.length === 0) {
    const err = new Error(
      kid
        ? `Kein passender Signaturschlüssel (kid „${kid}“) im JWKS des Anbieters gefunden.`
        : 'Keine Signaturschlüssel im JWKS des Anbieters gefunden.'
    );
    (err as Error & { code?: string }).code = 'JWKS_KEY_NOT_FOUND';
    throw err;
  }

  const isPqc = isPostQuantumOidcAlgorithm(alg);
  let matchedKey: OidcJwk | null = null;
  for (const jwk of candidates) {
    const ok = isPqc
      ? verifyMlDsaSignature(alg as PostQuantumOidcAlg, signingInputBytes, sigBytes, jwk)
      : verifyClassicalSignature(alg as ClassicalOidcAlg, signingInputBuf, sigBuf, jwk);
    if (ok) {
      matchedKey = jwk;
      break;
    }
  }

  if (!matchedKey) {
    throw new Error(
      `Signaturprüfung des OIDC ID-Tokens (${alg}) ist fehlgeschlagen.`
    );
  }

  // --- Standard OIDC Core 1.0 Claims Validation ---
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (typeof payload.iss !== 'string' || normalizeIssuerUrl(payload.iss) !== normalizeIssuerUrl(expectedIssuer)) {
    throw new Error('OIDC ID-Token Issuer (iss) stimmt nicht mit dem konfigurierten Anbieter überein.');
  }

  if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
    throw new Error('OIDC ID-Token enthält keine gültige Benutzerkennung (sub).');
  }

  const aud = payload.aud;
  let audValid = false;
  if (typeof aud === 'string') {
    audValid = aud === expectedClientId;
  } else if (Array.isArray(aud)) {
    audValid = aud.includes(expectedClientId);
    if (audValid && aud.length > 1) {
      if (typeof payload.azp !== 'string' || payload.azp !== expectedClientId) {
        audValid = false;
      }
    }
  }
  if (!audValid) {
    throw new Error('OIDC ID-Token Audience (aud/azp) stimmt nicht mit der Client-ID überein.');
  }

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new Error('OIDC ID-Token enthält keinen gültigen Ablaufzeitpunkt (exp).');
  }
  if (now > payload.exp + CLOCK_SKEW_SECONDS) {
    throw new Error('Das OIDC ID-Token ist abgelaufen.');
  }

  if (typeof payload.nbf === 'number' && Number.isFinite(payload.nbf)) {
    if (now + CLOCK_SKEW_SECONDS < payload.nbf) {
      throw new Error('Das OIDC ID-Token ist noch nicht gültig (nbf).');
    }
  }

  if (expectedNonce) {
    if (typeof payload.nonce !== 'string' || !timingSafeEqualStrings(payload.nonce, expectedNonce)) {
      throw new Error('OIDC Nonce-Prüfung fehlgeschlagen (möglicher Replay-Versuch).');
    }
  }

  return {
    header: {
      alg,
      kid,
      typ: typeof header.typ === 'string' ? header.typ : undefined,
    },
    claims: payload as VerifiedIdTokenResult['claims'],
    signingAlg: alg,
    postQuantum: isPqc,
    keyId: matchedKey.kid ?? kid ?? null,
  };
}

/**
 * Verifies an OIDC ID Token using the provider's JWKS URI, with automatic single cache refresh
 * when an unknown key ID (kid) is encountered during key rotation.
 */
export async function verifyOidcIdToken(options: {
  idToken: string;
  jwksUri: string;
  expectedIssuer: string;
  expectedClientId: string;
  expectedNonce?: string | null;
}): Promise<VerifiedIdTokenResult> {
  const jwks = await fetchProviderJwks(options.jwksUri, false);
  try {
    return verifyOidcIdTokenAgainstJwks({
      idToken: options.idToken,
      jwks,
      expectedIssuer: options.expectedIssuer,
      expectedClientId: options.expectedClientId,
      expectedNonce: options.expectedNonce,
    });
  } catch (err: unknown) {
    const code = (err as Error & { code?: string })?.code;
    if (code === 'JWKS_KEY_NOT_FOUND') {
      const refreshedJwks = await fetchProviderJwks(options.jwksUri, true);
      return verifyOidcIdTokenAgainstJwks({
        idToken: options.idToken,
        jwks: refreshedJwks,
        expectedIssuer: options.expectedIssuer,
        expectedClientId: options.expectedClientId,
        expectedNonce: options.expectedNonce,
      });
    }
    throw err;
  }
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export async function exchangeOidcAuthorizationCode(options: {
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string | null;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<{
  id_token: string;
  access_token?: string;
  token_type?: string;
}> {
  assertSafeExternalUrl(options.tokenEndpoint);

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: options.code,
    redirect_uri: options.redirectUri,
    client_id: options.clientId,
    code_verifier: options.codeVerifier,
  });
  if (options.clientSecret && options.clientSecret.trim().length > 0) {
    form.set('client_secret', options.clientSecret.trim());
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(options.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'Archivium-OIDC/1.0',
      },
      body: form.toString(),
      redirect: 'error',
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // ignore non-json error
    }
    if (!res.ok) {
      const desc =
        typeof parsed.error_description === 'string'
          ? parsed.error_description
          : typeof parsed.error === 'string'
            ? parsed.error
            : `HTTP ${res.status}`;
      throw new Error(`OIDC Token-Austausch fehlgeschlagen: ${desc}`);
    }
    if (typeof parsed.id_token !== 'string' || !parsed.id_token) {
      throw new Error('OIDC-Anbieter hat kein id_token zurückgegeben.');
    }
    return {
      id_token: parsed.id_token,
      access_token: typeof parsed.access_token === 'string' ? parsed.access_token : undefined,
      token_type: typeof parsed.token_type === 'string' ? parsed.token_type : undefined,
    };
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Zeitüberschreitung beim OIDC Token-Austausch.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOidcUserInfo(
  userinfoEndpoint: string,
  accessToken: string
): Promise<Record<string, unknown> | null> {
  try {
    assertSafeExternalUrl(userinfoEndpoint);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(userinfoEndpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          'User-Agent': 'Archivium-OIDC/1.0',
        },
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json && typeof json === 'object' && !Array.isArray(json)
        ? (json as Record<string, unknown>)
        : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

function classifyJwkSupport(jwk: OidcJwk): { alg: string | null; postQuantum: boolean; supported: boolean } {
  const alg = jwk.alg || (jwk.kty === 'OKP' && jwk.crv && PQC_ALG_SET.has(jwk.crv) ? jwk.crv : null);
  if (alg && isPostQuantumOidcAlgorithm(alg)) {
    const ok = extractMlDsaPublicKey(jwk, alg as PostQuantumOidcAlg) !== null;
    return { alg, postQuantum: true, supported: ok };
  }
  if (alg && isSupportedOidcAlgorithm(alg)) {
    return { alg, postQuantum: false, supported: true };
  }
  if (jwk.kty === 'RSA' || jwk.kty === 'EC' || (jwk.kty === 'OKP' && (jwk.crv === 'Ed25519' || jwk.crv === 'Ed448'))) {
    return { alg, postQuantum: false, supported: true };
  }
  return { alg, postQuantum: false, supported: false };
}

export async function testOidcProviderConnection(issuerUrl: string): Promise<OidcProviderTestReport> {
  const started = Date.now();
  const discovery = await discoverOidcProvider(issuerUrl, true);
  const jwks = await fetchProviderJwks(discovery.jwks_uri, true);

  const advertisedAlgorithms = discovery.id_token_signing_alg_values_supported || [];
  const jwksKeys = jwks.map((k) => {
    const info = classifyJwkSupport(k);
    return {
      kid: k.kid || null,
      kty: k.kty,
      alg: info.alg,
      use: k.use || null,
      postQuantum: info.postQuantum,
      supported: info.supported,
    };
  });

  const algoSet = new Set<string>(advertisedAlgorithms);
  for (const key of jwksKeys) {
    if (key.alg) algoSet.add(key.alg);
  }
  const allSeenAlgs = Array.from(algoSet);
  const compatibleAlgorithms = allSeenAlgs.filter((a) => isSupportedOidcAlgorithm(a));
  const postQuantumAlgorithms = allSeenAlgs.filter((a) => isPostQuantumOidcAlgorithm(a));

  return {
    ok: true,
    issuer: discovery.issuer,
    authorizationEndpoint: discovery.authorization_endpoint,
    tokenEndpoint: discovery.token_endpoint,
    jwksUri: discovery.jwks_uri,
    userinfoEndpoint: discovery.userinfo_endpoint || null,
    endSessionEndpoint: discovery.end_session_endpoint || null,
    pkceS256Supported:
      !discovery.code_challenge_methods_supported ||
      discovery.code_challenge_methods_supported.includes('S256'),
    advertisedAlgorithms,
    compatibleAlgorithms,
    postQuantumAlgorithms,
    postQuantumReady: postQuantumAlgorithms.length > 0 || jwksKeys.some((k) => k.postQuantum && k.supported),
    jwksKeyCount: jwksKeys.length,
    jwksKeys,
    supportedByArchivium: SUPPORTED_OIDC_ALGORITHMS,
    latencyMs: Date.now() - started,
  };
}

export interface OidcRpLogoutRequest {
  providerName: string;
  method: 'GET' | 'POST';
  url: string;
  params: Record<string, string>;
}

const MAX_OIDC_LOGOUT_GET_URL_LEN = 6144;

/**
 * Builds an OIDC RP-Initiated Logout 1.0 request for the provider's `end_session_endpoint`
 * (e.g. Pocket ID `/api/oidc/end-session`). Uses GET when the full URL fits comfortably within
 * reverse-proxy URI limits, and falls back to form-POST for very large PQC ML-DSA ID tokens.
 */
export function buildOidcLogoutRequest(options: {
  providerName: string;
  endSessionEndpoint: string;
  clientId: string;
  postLogoutRedirectUri: string;
  idTokenHint?: string | null;
}): OidcRpLogoutRequest {
  assertSafeExternalUrl(options.endSessionEndpoint);
  const parsedPostLogout = new URL(options.postLogoutRedirectUri);
  if (parsedPostLogout.protocol !== 'https:' && parsedPostLogout.protocol !== 'http:') {
    throw new Error('Ungültige post_logout_redirect_uri.');
  }

  const endpointUrl = new URL(options.endSessionEndpoint);
  const params: Record<string, string> = {};
  if (options.clientId.trim()) {
    params.client_id = options.clientId.trim();
  }
  params.post_logout_redirect_uri = parsedPostLogout.toString();
  if (options.idTokenHint && options.idTokenHint.trim().length > 0) {
    params.id_token_hint = options.idTokenHint.trim();
  }

  const getUrl = new URL(endpointUrl.toString());
  for (const [k, v] of Object.entries(params)) {
    getUrl.searchParams.set(k, v);
  }
  const fullGetUrl = getUrl.toString();

  if (fullGetUrl.length <= MAX_OIDC_LOGOUT_GET_URL_LEN) {
    return {
      providerName: options.providerName,
      method: 'GET',
      url: fullGetUrl,
      params,
    };
  }

  return {
    providerName: options.providerName,
    method: 'POST',
    url: endpointUrl.toString(),
    params,
  };
}
