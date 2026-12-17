import type { DbAdapter } from '../db/adapter.ts';
import { type AuthUser, hasAnyPermission, hasPermission } from './security.ts';

export type DocumentTaxonomyKind = 'correspondents' | 'document_types' | 'tags';

export interface ScopedCorrespondent {
  id: number;
  name: string;
  match_pattern: string;
  description: string;
  usage_count: number;
}

export interface ScopedDocumentType {
  id: number;
  name: string;
  description: string;
  usage_count: number;
}

export interface ScopedTag {
  id: number;
  name: string;
  color: string;
  usage_count: number;
}

export interface ScopedTaxonomyResult {
  correspondents: ScopedCorrespondent[];
  documentTypes: ScopedDocumentType[];
  tags: ScopedTag[];
}

export interface VisibleTaxonomyIdSets {
  canSeeAll: boolean;
  correspondentIds: Set<number>;
  documentTypeIds: Set<number>;
  tagIds: Set<number>;
}

export function canSeeAllDocumentTaxonomy(user: AuthUser): boolean {
  return hasPermission(user, 'documents.manage_all') || hasPermission(user, 'documents.read_all');
}

/**
 * Returns 'all' when the user has global read/manage access to documents,
 * or the exact array of document IDs readable by the user according to
 * getDocumentCapabilities (owner + direct user shares + group shares).
 */
export async function getReadableDocumentIdsForUser(
  db: DbAdapter,
  user: AuthUser
): Promise<number[] | 'all'> {
  if (canSeeAllDocumentTaxonomy(user)) {
    return 'all';
  }
  if (!hasPermission(user, 'documents.read')) {
    return [];
  }

  const ownedRows = await db.query<{ id: number }>(
    'SELECT id FROM documents WHERE owner_id = ? AND deleted_at IS NULL',
    [user.id]
  );
  const readableIds = new Set<number>(ownedRows.map((r) => Number(r.id)));

  const permConditions: string[] = ["(principal_type = 'user' AND principal_id = ?)"];
  const permParams: unknown[] = [user.id];
  if (user.group_ids.length > 0) {
    const placeholders = user.group_ids.map(() => '?').join(',');
    permConditions.push(`(principal_type = 'group' AND principal_id IN (${placeholders}))`);
    permParams.push(...user.group_ids);
  }

  const permRows = await db.query<{
    document_id: number;
    access_level: string;
    can_read?: number | null;
    can_write?: number | null;
    can_delete?: number | null;
  }>(
    `SELECT document_id, access_level, can_read, can_write, can_delete
     FROM document_permissions
     WHERE ${permConditions.join(' OR ')}`,
    permParams
  );

  for (const p of permRows) {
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
    if (r || w || d) {
      readableIds.add(Number(p.document_id));
    }
  }

  return Array.from(readableIds);
}

export async function linkUserTaxonomyItem(
  db: DbAdapter,
  userId: number,
  kind: DocumentTaxonomyKind,
  itemId: number
): Promise<void> {
  if (db.driver === 'mariadb') {
    await db.run(
      'INSERT IGNORE INTO user_taxonomy_items (user_id, kind, item_id) VALUES (?, ?, ?)',
      [userId, kind, itemId]
    );
  } else {
    await db.run(
      'INSERT OR IGNORE INTO user_taxonomy_items (user_id, kind, item_id) VALUES (?, ?, ?)',
      [userId, kind, itemId]
    );
  }
}

export async function unlinkUserTaxonomyItem(
  db: DbAdapter,
  userId: number,
  kind: DocumentTaxonomyKind,
  itemId: number
): Promise<void> {
  await db.run(
    'DELETE FROM user_taxonomy_items WHERE user_id = ? AND kind = ? AND item_id = ?',
    [userId, kind, itemId]
  );
}

export async function deleteTaxonomyLinksForItem(
  db: DbAdapter,
  kind: DocumentTaxonomyKind,
  itemId: number
): Promise<void> {
  await db.run('DELETE FROM user_taxonomy_items WHERE kind = ? AND item_id = ?', [kind, itemId]);
}

function makePlaceholders(ids: number[]): string {
  return ids.map(() => '?').join(',');
}

/**
 * Returns document types, correspondents, and tags strictly scoped to what the user
 * is permitted to see:
 * - Users with documents.manage_all / documents.read_all see all taxonomy items and global usage counts.
 * - Regular document users see ONLY items referenced by documents they can read,
 *   plus items they personally created/linked (so newly created items can be assigned before attaching to a document)
 *   and default tags configured on their own mail accounts.
 * - usage_count counts ONLY documents readable by the requesting user.
 * - Users without any document permission receive empty arrays.
 */
export async function getScopedTaxonomyForUser(
  db: DbAdapter,
  user: AuthUser
): Promise<ScopedTaxonomyResult> {
  const hasDocAccess = hasAnyPermission(user, [
    'documents.read',
    'documents.read_all',
    'documents.write',
    'documents.manage_all',
  ]);
  if (!hasDocAccess) {
    return { correspondents: [], documentTypes: [], tags: [] };
  }

  const readableDocIds = await getReadableDocumentIdsForUser(db, user);

  if (readableDocIds === 'all') {
    const [correspondents, documentTypes, tags] = await Promise.all([
      db.query<ScopedCorrespondent>(
        `SELECT c.id, c.name, c.match_pattern, c.description, COUNT(d.id) AS usage_count
         FROM correspondents c
         LEFT JOIN documents d ON d.correspondent_id = c.id AND d.deleted_at IS NULL
         GROUP BY c.id, c.name, c.match_pattern, c.description
         ORDER BY c.name ASC`
      ),
      db.query<ScopedDocumentType>(
        `SELECT dt.id, dt.name, dt.description, COUNT(d.id) AS usage_count
         FROM document_types dt
         LEFT JOIN documents d ON d.document_type_id = dt.id AND d.deleted_at IS NULL
         GROUP BY dt.id, dt.name, dt.description
         ORDER BY dt.name ASC`
      ),
      db.query<ScopedTag>(
        `SELECT t.id, t.name, t.color, COUNT(d.id) AS usage_count
         FROM tags t
         LEFT JOIN document_tags dt ON dt.tag_id = t.id
         LEFT JOIN documents d ON d.id = dt.document_id AND d.deleted_at IS NULL
         GROUP BY t.id, t.name, t.color
         ORDER BY t.name ASC`
      ),
    ]);

    return {
      correspondents: correspondents.map((r) => ({
        id: Number(r.id),
        name: r.name,
        match_pattern: r.match_pattern || '',
        description: r.description || '',
        usage_count: Number(r.usage_count || 0),
      })),
      documentTypes: documentTypes.map((r) => ({
        id: Number(r.id),
        name: r.name,
        description: r.description || '',
        usage_count: Number(r.usage_count || 0),
      })),
      tags: tags.map((r) => ({
        id: Number(r.id),
        name: r.name,
        color: r.color || '#0f766e',
        usage_count: Number(r.usage_count || 0),
      })),
    };
  }

  // Count usage strictly over the user's readable documents
  const corrUsage = new Map<number, number>();
  const typeUsage = new Map<number, number>();
  const tagUsage = new Map<number, number>();

  if (readableDocIds.length > 0) {
    const docPlaceholders = makePlaceholders(readableDocIds);
    const [corrRows, typeRows, tagRows] = await Promise.all([
      db.query<{ correspondent_id: number; cnt: number }>(
        `SELECT correspondent_id, COUNT(*) AS cnt
         FROM documents
         WHERE id IN (${docPlaceholders}) AND deleted_at IS NULL AND correspondent_id IS NOT NULL
         GROUP BY correspondent_id`,
        readableDocIds
      ),
      db.query<{ document_type_id: number; cnt: number }>(
        `SELECT document_type_id, COUNT(*) AS cnt
         FROM documents
         WHERE id IN (${docPlaceholders}) AND deleted_at IS NULL AND document_type_id IS NOT NULL
         GROUP BY document_type_id`,
        readableDocIds
      ),
      db.query<{ tag_id: number; cnt: number }>(
        `SELECT dt.tag_id, COUNT(*) AS cnt
         FROM document_tags dt
         JOIN documents d ON d.id = dt.document_id AND d.deleted_at IS NULL
         WHERE dt.document_id IN (${docPlaceholders})
         GROUP BY dt.tag_id`,
        readableDocIds
      ),
    ]);

    for (const r of corrRows) corrUsage.set(Number(r.correspondent_id), Number(r.cnt || 0));
    for (const r of typeRows) typeUsage.set(Number(r.document_type_id), Number(r.cnt || 0));
    for (const r of tagRows) tagUsage.set(Number(r.tag_id), Number(r.cnt || 0));
  }

  // Personal links + items explicitly created by this user + own mail account default tags
  const [linkRows, createdCorrRows, createdTypeRows, createdTagRows, mailTagRows] =
    await Promise.all([
      db.query<{ kind: string; item_id: number }>(
        'SELECT kind, item_id FROM user_taxonomy_items WHERE user_id = ?',
        [user.id]
      ),
      db.query<{ id: number }>('SELECT id FROM correspondents WHERE created_by = ?', [user.id]),
      db.query<{ id: number }>('SELECT id FROM document_types WHERE created_by = ?', [user.id]),
      db.query<{ id: number }>('SELECT id FROM tags WHERE created_by = ?', [user.id]),
      db.query<{ default_tag_id: number }>(
        'SELECT default_tag_id FROM email_accounts WHERE owner_id = ? AND default_tag_id IS NOT NULL',
        [user.id]
      ),
    ]);

  const visibleCorrIds = new Set<number>([
    ...corrUsage.keys(),
    ...createdCorrRows.map((r) => Number(r.id)),
  ]);
  const visibleTypeIds = new Set<number>([
    ...typeUsage.keys(),
    ...createdTypeRows.map((r) => Number(r.id)),
  ]);
  const visibleTagIds = new Set<number>([
    ...tagUsage.keys(),
    ...createdTagRows.map((r) => Number(r.id)),
    ...mailTagRows.map((r) => Number(r.default_tag_id)),
  ]);

  for (const link of linkRows) {
    const id = Number(link.item_id);
    if (link.kind === 'correspondents') visibleCorrIds.add(id);
    else if (link.kind === 'document_types') visibleTypeIds.add(id);
    else if (link.kind === 'tags') visibleTagIds.add(id);
  }

  const corrIdList = Array.from(visibleCorrIds);
  const typeIdList = Array.from(visibleTypeIds);
  const tagIdList = Array.from(visibleTagIds);

  const [corrItems, typeItems, tagItems] = await Promise.all([
    corrIdList.length > 0
      ? db.query<{
          id: number;
          name: string;
          match_pattern: string;
          description: string;
          created_by: number | null;
        }>(
          `SELECT id, name, match_pattern, description, created_by
           FROM correspondents
           WHERE id IN (${makePlaceholders(corrIdList)})
           ORDER BY name ASC`,
          corrIdList
        )
      : Promise.resolve([]),
    typeIdList.length > 0
      ? db.query<{
          id: number;
          name: string;
          description: string;
          created_by: number | null;
        }>(
          `SELECT id, name, description, created_by
           FROM document_types
           WHERE id IN (${makePlaceholders(typeIdList)})
           ORDER BY name ASC`,
          typeIdList
        )
      : Promise.resolve([]),
    tagIdList.length > 0
      ? db.query<{
          id: number;
          name: string;
          color: string;
          created_by: number | null;
        }>(
          `SELECT id, name, color, created_by
           FROM tags
           WHERE id IN (${makePlaceholders(tagIdList)})
           ORDER BY name ASC`,
          tagIdList
        )
      : Promise.resolve([]),
  ]);

  return {
    correspondents: corrItems.map((r) => {
      const id = Number(r.id);
      const usage = corrUsage.get(id) ?? 0;
      const isCreator = r.created_by !== null && Number(r.created_by) === user.id;
      const canViewMeta = isCreator || usage > 0;
      return {
        id,
        name: r.name,
        match_pattern: canViewMeta ? r.match_pattern || '' : '',
        description: canViewMeta ? r.description || '' : '',
        usage_count: usage,
      };
    }),
    documentTypes: typeItems.map((r) => {
      const id = Number(r.id);
      const usage = typeUsage.get(id) ?? 0;
      const isCreator = r.created_by !== null && Number(r.created_by) === user.id;
      const canViewMeta = isCreator || usage > 0;
      return {
        id,
        name: r.name,
        description: canViewMeta ? r.description || '' : '',
        usage_count: usage,
      };
    }),
    tags: tagItems.map((r) => {
      const id = Number(r.id);
      return {
        id,
        name: r.name,
        color: r.color || '#0f766e',
        usage_count: tagUsage.get(id) ?? 0,
      };
    }),
  };
}

export async function getVisibleTaxonomyIdSets(
  db: DbAdapter,
  user: AuthUser
): Promise<VisibleTaxonomyIdSets> {
  const canSeeAll = canSeeAllDocumentTaxonomy(user);
  const scoped = await getScopedTaxonomyForUser(db, user);
  return {
    canSeeAll,
    correspondentIds: new Set(scoped.correspondents.map((c) => c.id)),
    documentTypeIds: new Set(scoped.documentTypes.map((t) => t.id)),
    tagIds: new Set(scoped.tags.map((t) => t.id)),
  };
}
