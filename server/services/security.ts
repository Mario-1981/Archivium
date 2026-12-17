import crypto from 'node:crypto';
import QRCode from 'qrcode';
import type { DbAdapter } from '../db/adapter.ts';

export const ALL_PERMISSIONS = [
  'documents.read',
  'documents.read_all',
  'documents.write',
  'documents.delete',
  'documents.share',
  'documents.assign',
  'documents.manage_all',
  'calendar.read',
  'calendar.write',
  'mail.configure',
  'users.manage',
  'groups.manage',
  'ai.manage',
  'settings.manage',
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

export interface AuthUser {
  id: number;
  username: string;
  email: string | null;
  display_name: string;
  permissions: Permission[];
  direct_permissions: Permission[];
  group_ids: number[];
  group_names: string[];
  totp_enabled: boolean;
  is_active: boolean;
  assigned_mail_accounts_count?: number;
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(raw: string): boolean {
  return /^[a-zA-Z0-9._-]{3,64}$/.test(raw.trim());
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function generateApiKey(): { rawKey: string; prefix: string; keyHash: string } {
  const rawKey = `arc_${crypto.randomBytes(24).toString('hex')}`;
  const prefix = rawKey.slice(0, 12);
  const keyHash = hashToken(rawKey);
  return { rawKey, prefix, keyHash };
}

// --- RFC 6238 TOTP (Base32 + HMAC-SHA1) ---

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(bytes = 20): string {
  const buf = crypto.randomBytes(bytes);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(encoded: string): Buffer {
  const cleaned = encoded.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function computeHotp(secretBase32: string, counter: number): string {
  const key = decodeBase32(secretBase32);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secretBase32: string, code: string, window = 1): boolean {
  const cleaned = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleaned)) return false;
  const step = Math.floor(Date.now() / 1000 / 30);
  for (let delta = -window; delta <= window; delta++) {
    const expected = computeHotp(secretBase32, step + delta);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(cleaned))) {
      return true;
    }
  }
  return false;
}

export async function buildTotpSetupPayload(accountLabel: string, secret: string) {
  const issuer = 'Archivium';
  const label = encodeURIComponent(`${issuer}:${accountLabel}`);
  const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl, {
    margin: 1,
    width: 220,
    color: { dark: '#0f172a', light: '#ffffff' },
  });
  return { otpauthUrl, qrDataUrl };
}

export function generateRecoveryCodes(): { plain: string[]; hashes: string[] } {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < 8; i++) {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    plain.push(formatted);
    hashes.push(hashToken(formatted));
  }
  return { plain, hashes };
}

// --- SSRF-Safe External URL Validation ---

export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Ungültige URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Nur http:// oder https:// URLs sind erlaubt.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isPrivateOrLocal =
    host === 'localhost' ||
    host === '::1' ||
    host === '::' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^f[cd][0-9a-f]{2}:/i.test(host) ||
    /^fe[89ab][0-9a-f]:/i.test(host) ||
    host.startsWith('::ffff:');

  if (isPrivateOrLocal) {
    throw new Error('Interne oder lokale Netzwerkadressen sind aus Sicherheitsgründen blockiert.');
  }
  return parsed;
}

// --- Group & Granular Permission Resolution + Document ACL ---

export async function loadAuthUser(db: DbAdapter, userId: number): Promise<AuthUser | null> {
  const row = await db.get<{
    id: number;
    username: string;
    email: string | null;
    display_name: string;
    permissions_json: string;
    totp_enabled: number;
    is_active: number;
  }>(
    'SELECT id, username, email, display_name, permissions_json, totp_enabled, is_active FROM users WHERE id = ?',
    [userId]
  );
  if (!row || !row.is_active) return null;

  const groups = await db.query<{ id: number; name: string; permissions_json: string }>(
    `SELECT g.id, g.name, g.permissions_json
     FROM user_groups g
     INNER JOIN user_group_members m ON m.group_id = g.id
     WHERE m.user_id = ?
     ORDER BY g.name ASC`,
    [userId]
  );

  const directPerms: Permission[] = [];
  const permSet = new Set<Permission>();
  try {
    const custom = JSON.parse(row.permissions_json || '[]') as string[];
    for (const p of custom) {
      if ((ALL_PERMISSIONS as readonly string[]).includes(p)) {
        const perm = p as Permission;
        directPerms.push(perm);
        permSet.add(perm);
      }
    }
  } catch {
    // ignore malformed json
  }
  for (const g of groups) {
    try {
      const gp = JSON.parse(g.permissions_json || '[]') as string[];
      for (const p of gp) {
        if ((ALL_PERMISSIONS as readonly string[]).includes(p)) {
          permSet.add(p as Permission);
        }
      }
    } catch {
      // ignore malformed json
    }
  }

  let assignedMailAccountsCount = 0;
  try {
    const mailCountRow = await db.get<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM email_accounts WHERE owner_id = ?',
      [userId]
    );
    assignedMailAccountsCount = Number(mailCountRow?.cnt || 0);
  } catch {
    assignedMailAccountsCount = 0;
  }

  return {
    id: row.id,
    username: row.username,
    email: row.email || null,
    display_name: row.display_name,
    permissions: Array.from(permSet),
    direct_permissions: Array.from(new Set(directPerms)),
    group_ids: groups.map((g) => g.id),
    group_names: groups.map((g) => g.name),
    totp_enabled: Boolean(row.totp_enabled),
    is_active: Boolean(row.is_active),
    assigned_mail_accounts_count: assignedMailAccountsCount,
  };
}

export function hasPermission(user: AuthUser, permission: Permission): boolean {
  return user.permissions.includes(permission);
}

export function hasAnyPermission(user: AuthUser, permissions: Permission[]): boolean {
  return permissions.some((p) => user.permissions.includes(p));
}

export interface DocumentCapabilities {
  canRead: boolean;
  canDownload: boolean;
  canWrite: boolean;
  canDelete: boolean;
  canShare: boolean;
  canChangeOwner: boolean;
  isOwner: boolean;
}

export async function getDocumentCapabilities(
  db: DbAdapter,
  user: AuthUser,
  documentId: number
): Promise<DocumentCapabilities> {
  const empty: DocumentCapabilities = {
    canRead: false,
    canDownload: false,
    canWrite: false,
    canDelete: false,
    canShare: false,
    canChangeOwner: false,
    isOwner: false,
  };

  const doc = await db.get<{ owner_id: number | null }>(
    'SELECT owner_id FROM documents WHERE id = ?',
    [documentId]
  );
  if (!doc) return empty;

  const isOwner = doc.owner_id !== null && Number(doc.owner_id) === user.id;
  const hasManageAll = hasPermission(user, 'documents.manage_all');
  const hasReadAll = hasPermission(user, 'documents.read_all');
  const hasAssign = hasPermission(user, 'documents.assign');
  const hasShare = hasPermission(user, 'documents.share');

  if (hasManageAll) {
    return {
      canRead: true,
      canDownload: true,
      canWrite: true,
      canDelete: true,
      canShare: true,
      canChangeOwner: true,
      isOwner,
    };
  }

  const perms = await db.query<{
    principal_type: string;
    principal_id: number;
    access_level: string;
    can_read?: number | null;
    can_write?: number | null;
    can_delete?: number | null;
  }>(
    `SELECT principal_type, principal_id, access_level, can_read, can_write, can_delete
     FROM document_permissions
     WHERE document_id = ?`,
    [documentId]
  );

  let sharedRead = false;
  let sharedWrite = false;
  let sharedDelete = false;

  for (const p of perms) {
    const matchesUser = p.principal_type === 'user' && Number(p.principal_id) === user.id;
    const matchesGroup =
      p.principal_type === 'group' && user.group_ids.includes(Number(p.principal_id));
    if (!matchesUser && !matchesGroup) continue;

    const r =
      p.can_read !== undefined && p.can_read !== null
        ? Number(p.can_read) === 1
        : p.access_level === 'read' || p.access_level === 'write' || p.access_level === 'admin';
    const w =
      p.can_write !== undefined && p.can_write !== null
        ? Number(p.can_write) === 1
        : p.access_level === 'write' || p.access_level === 'admin';
    const d =
      p.can_delete !== undefined && p.can_delete !== null
        ? Number(p.can_delete) === 1
        : p.access_level === 'admin';

    if (r) sharedRead = true;
    if (w) sharedWrite = true;
    if (d) sharedDelete = true;
  }

  const hasRead = hasPermission(user, 'documents.read');
  const canDownload = hasReadAll || (hasRead && (isOwner || sharedRead));
  const canRead = canDownload || (hasRead && (sharedWrite || sharedDelete));
  const canWrite = (isOwner && hasPermission(user, 'documents.write')) || (hasRead && sharedWrite);
  const canDelete = (isOwner && hasPermission(user, 'documents.delete')) || (hasRead && sharedDelete);
  const canShare = (isOwner && hasRead && (hasShare || hasAssign)) || (hasAssign && canRead);
  const canChangeOwner = hasAssign && (isOwner || canRead);

  return {
    canRead,
    canDownload,
    canWrite,
    canDelete,
    canShare,
    canChangeOwner,
    isOwner,
  };
}

export async function canAccessDocument(
  db: DbAdapter,
  user: AuthUser,
  documentId: number,
  requiredAction: 'read' | 'download' | 'write' | 'delete' | 'share' | 'admin' = 'read'
): Promise<boolean> {
  const caps = await getDocumentCapabilities(db, user, documentId);
  switch (requiredAction) {
    case 'read':
      return caps.canRead;
    case 'download':
      return caps.canDownload;
    case 'write':
      return caps.canWrite;
    case 'delete':
      return caps.canDelete;
    case 'share':
      return caps.canShare;
    case 'admin':
      return caps.canDelete || caps.canShare;
    default:
      return false;
  }
}
