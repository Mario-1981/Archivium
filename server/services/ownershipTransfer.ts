import type { DbAdapter } from '../db/adapter.ts';

export interface UserOwnershipSummary {
  userId: number;
  username: string;
  displayName: string;
  isActive: boolean;
  activeDocuments: number;
  trashedDocuments: number;
  calendarEvents: number;
  emailAccounts: number;
  calendarSyncSources: number;
  directShares: number;
  taxonomyLinks: number;
}

export interface OwnershipTransferOptions {
  sourceUserId: number;
  targetUserId: number;
  includeTrashedDocuments: boolean;
  includeEmailAccounts: boolean;
  includeCalendarSyncSources: boolean;
  transferDirectShares: boolean;
  transferTaxonomyLinks: boolean;
  deactivateSourceUser: boolean;
}

export interface OwnershipTransferReport {
  sourceUser: {
    id: number;
    username: string;
    displayName: string;
    deactivated: boolean;
  };
  targetUser: {
    id: number;
    username: string;
    displayName: string;
  };
  transferred: {
    activeDocuments: number;
    trashedDocuments: number;
    calendarEvents: number;
    emailAccounts: number;
    calendarSyncSources: number;
    directShares: number;
    taxonomyLinks: number;
  };
}

export async function getUserOwnershipSummary(
  db: DbAdapter,
  userId: number
): Promise<UserOwnershipSummary | null> {
  const user = await db.get<{
    id: number;
    username: string;
    display_name: string;
    is_active: number;
  }>('SELECT id, username, display_name, is_active FROM users WHERE id = ?', [userId]);

  if (!user) return null;

  const [
    activeDocsRow,
    trashedDocsRow,
    calEventsRow,
    mailAccountsRow,
    calSourcesRow,
    directSharesRow,
    taxLinksRow,
  ] = await Promise.all([
    db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM documents WHERE owner_id = ? AND deleted_at IS NULL',
      [userId]
    ),
    db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM documents WHERE owner_id = ? AND deleted_at IS NOT NULL',
      [userId]
    ),
    db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM calendar_events WHERE owner_id = ?', [
      userId,
    ]),
    db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM email_accounts WHERE owner_id = ?', [
      userId,
    ]),
    db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM calendar_sync_sources WHERE owner_id = ?',
      [userId]
    ),
    db.get<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM document_permissions WHERE principal_type = 'user' AND principal_id = ?",
      [userId]
    ),
    db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM user_taxonomy_items WHERE user_id = ?', [
      userId,
    ]),
  ]);

  return {
    userId: Number(user.id),
    username: user.username,
    displayName: user.display_name,
    isActive: Boolean(user.is_active),
    activeDocuments: Number(activeDocsRow?.cnt || 0),
    trashedDocuments: Number(trashedDocsRow?.cnt || 0),
    calendarEvents: Number(calEventsRow?.cnt || 0),
    emailAccounts: Number(mailAccountsRow?.cnt || 0),
    calendarSyncSources: Number(calSourcesRow?.cnt || 0),
    directShares: Number(directSharesRow?.cnt || 0),
    taxonomyLinks: Number(taxLinksRow?.cnt || 0),
  };
}

function resolveAccessLevel(canRead: number, canWrite: number, canDelete: number): 'read' | 'write' | 'admin' {
  if (canDelete) return 'admin';
  if (canWrite) return 'write';
  return 'read';
}

export async function executeOwnershipTransfer(
  db: DbAdapter,
  options: OwnershipTransferOptions
): Promise<OwnershipTransferReport> {
  const {
    sourceUserId,
    targetUserId,
    includeTrashedDocuments,
    includeEmailAccounts,
    includeCalendarSyncSources,
    transferDirectShares,
    transferTaxonomyLinks,
    deactivateSourceUser,
  } = options;

  const [sourceUser, targetUser] = await Promise.all([
    db.get<{ id: number; username: string; display_name: string; is_active: number }>(
      'SELECT id, username, display_name, is_active FROM users WHERE id = ?',
      [sourceUserId]
    ),
    db.get<{ id: number; username: string; display_name: string; is_active: number }>(
      'SELECT id, username, display_name, is_active FROM users WHERE id = ?',
      [targetUserId]
    ),
  ]);

  if (!sourceUser) {
    throw new Error('Der bisherige Besitzer wurde nicht gefunden.');
  }
  if (!targetUser) {
    throw new Error('Der neue Besitzer wurde nicht gefunden.');
  }
  if (!targetUser.is_active) {
    throw new Error('Der neue Besitzer muss ein aktives Benutzerkonto sein.');
  }
  if (sourceUserId === targetUserId) {
    throw new Error('Bisheriger und neuer Besitzer dürfen nicht identisch sein.');
  }

  // 1. Transfer active documents (and optionally trashed documents)
  const activeRes = await db.run(
    'UPDATE documents SET owner_id = ? WHERE owner_id = ? AND deleted_at IS NULL',
    [targetUserId, sourceUserId]
  );
  const transferredActiveDocs = Number(activeRes.changes || 0);

  let transferredTrashedDocs = 0;
  if (includeTrashedDocuments) {
    const trashedRes = await db.run(
      'UPDATE documents SET owner_id = ? WHERE owner_id = ? AND deleted_at IS NOT NULL',
      [targetUserId, sourceUserId]
    );
    transferredTrashedDocs = Number(trashedRes.changes || 0);
  }

  // 2. Transfer calendar sync sources (optional) & calendar events
  let transferredCalSources = 0;
  let transferredCalEvents = 0;

  if (includeCalendarSyncSources) {
    const srcRes = await db.run(
      'UPDATE calendar_sync_sources SET owner_id = ? WHERE owner_id = ?',
      [targetUserId, sourceUserId]
    );
    transferredCalSources = Number(srcRes.changes || 0);

    const evRes = await db.run(
      'UPDATE calendar_events SET owner_id = ? WHERE owner_id = ?',
      [targetUserId, sourceUserId]
    );
    transferredCalEvents = Number(evRes.changes || 0);
  } else {
    // Only transfer document-linked/local calendar events, leaving personal external calendar syncs untouched
    const evRes = await db.run(
      'UPDATE calendar_events SET owner_id = ? WHERE owner_id = ? AND sync_source_id IS NULL',
      [targetUserId, sourceUserId]
    );
    transferredCalEvents = Number(evRes.changes || 0);
  }

  // 3. Transfer email accounts + deduplication ledger & import logs (optional)
  let transferredMailAccounts = 0;
  if (includeEmailAccounts) {
    const mailRes = await db.run(
      'UPDATE email_accounts SET owner_id = ? WHERE owner_id = ?',
      [targetUserId, sourceUserId]
    );
    transferredMailAccounts = Number(mailRes.changes || 0);

    await db.run('UPDATE email_import_logs SET owner_id = ? WHERE owner_id = ?', [
      targetUserId,
      sourceUserId,
    ]);
    await db.run('UPDATE email_processed_messages SET owner_id = ? WHERE owner_id = ?', [
      targetUserId,
      sourceUserId,
    ]);
  }

  // 4. Clean up redundant direct share rows where targetUser is now the document's owner
  await db.run(
    `DELETE FROM document_permissions
     WHERE principal_type = 'user'
       AND principal_id = ?
       AND document_id IN (SELECT id FROM documents WHERE owner_id = ?)`,
    [targetUserId, targetUserId]
  );

  // 5. Optionally transfer direct document shares granted to sourceUser over to targetUser
  let transferredDirectShares = 0;
  if (transferDirectShares) {
    const sourceShares = await db.query<{
      id: number;
      document_id: number;
      access_level: string;
      can_read: number | null;
      can_write: number | null;
      can_delete: number | null;
      doc_owner_id: number | null;
    }>(
      `SELECT dp.id, dp.document_id, dp.access_level, dp.can_read, dp.can_write, dp.can_delete, d.owner_id AS doc_owner_id
       FROM document_permissions dp
       LEFT JOIN documents d ON d.id = dp.document_id
       WHERE dp.principal_type = 'user' AND dp.principal_id = ?`,
      [sourceUserId]
    );

    for (const share of sourceShares) {
      // If targetUser already owns this document, drop the redundant share
      if (share.doc_owner_id !== null && Number(share.doc_owner_id) === targetUserId) {
        await db.run('DELETE FROM document_permissions WHERE id = ?', [share.id]);
        continue;
      }

      const srcRead =
        share.can_read !== null && share.can_read !== undefined
          ? Number(share.can_read)
          : 1;
      const srcWrite =
        share.can_write !== null && share.can_write !== undefined
          ? Number(share.can_write)
          : share.access_level === 'write' || share.access_level === 'admin'
            ? 1
            : 0;
      const srcDelete =
        share.can_delete !== null && share.can_delete !== undefined
          ? Number(share.can_delete)
          : share.access_level === 'admin'
            ? 1
            : 0;

      const existingTargetShare = await db.get<{
        id: number;
        access_level: string;
        can_read: number | null;
        can_write: number | null;
        can_delete: number | null;
      }>(
        `SELECT id, access_level, can_read, can_write, can_delete
         FROM document_permissions
         WHERE document_id = ? AND principal_type = 'user' AND principal_id = ?`,
        [share.document_id, targetUserId]
      );

      if (existingTargetShare) {
        const mergedRead = Math.max(
          srcRead,
          existingTargetShare.can_read !== null && existingTargetShare.can_read !== undefined
            ? Number(existingTargetShare.can_read)
            : 1
        );
        const mergedWrite = Math.max(
          srcWrite,
          existingTargetShare.can_write !== null && existingTargetShare.can_write !== undefined
            ? Number(existingTargetShare.can_write)
            : existingTargetShare.access_level === 'write' ||
                existingTargetShare.access_level === 'admin'
              ? 1
              : 0
        );
        const mergedDelete = Math.max(
          srcDelete,
          existingTargetShare.can_delete !== null && existingTargetShare.can_delete !== undefined
            ? Number(existingTargetShare.can_delete)
            : existingTargetShare.access_level === 'admin'
              ? 1
              : 0
        );
        const mergedLevel = resolveAccessLevel(mergedRead, mergedWrite, mergedDelete);
        await db.run(
          `UPDATE document_permissions
           SET access_level = ?, can_read = ?, can_write = ?, can_delete = ?
           WHERE id = ?`,
          [mergedLevel, mergedRead, mergedWrite, mergedDelete, existingTargetShare.id]
        );
        await db.run('DELETE FROM document_permissions WHERE id = ?', [share.id]);
      } else {
        await db.run('UPDATE document_permissions SET principal_id = ? WHERE id = ?', [
          targetUserId,
          share.id,
        ]);
      }
      transferredDirectShares += 1;
    }
  }

  // 6. Optionally copy personal taxonomy links & created_by references
  let transferredTaxonomyLinks = 0;
  if (transferTaxonomyLinks) {
    const links = await db.query<{ kind: string; item_id: number }>(
      'SELECT kind, item_id FROM user_taxonomy_items WHERE user_id = ?',
      [sourceUserId]
    );
    const insertSql =
      db.driver === 'mariadb'
        ? 'INSERT IGNORE INTO user_taxonomy_items (user_id, kind, item_id) VALUES (?, ?, ?)'
        : 'INSERT OR IGNORE INTO user_taxonomy_items (user_id, kind, item_id) VALUES (?, ?, ?)';

    for (const link of links) {
      const ins = await db.run(insertSql, [targetUserId, link.kind, link.item_id]);
      if (Number(ins.changes || 0) > 0) {
        transferredTaxonomyLinks += 1;
      }
    }

    await db.run('UPDATE correspondents SET created_by = ? WHERE created_by = ?', [
      targetUserId,
      sourceUserId,
    ]);
    await db.run('UPDATE document_types SET created_by = ? WHERE created_by = ?', [
      targetUserId,
      sourceUserId,
    ]);
    await db.run('UPDATE tags SET created_by = ? WHERE created_by = ?', [
      targetUserId,
      sourceUserId,
    ]);
  }

  // 7. Optionally deactivate source user and revoke all active sessions
  let deactivated = false;
  if (deactivateSourceUser) {
    await db.run('UPDATE users SET is_active = 0 WHERE id = ?', [sourceUserId]);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [sourceUserId]);
    deactivated = true;
  }

  return {
    sourceUser: {
      id: Number(sourceUser.id),
      username: sourceUser.username,
      displayName: sourceUser.display_name,
      deactivated,
    },
    targetUser: {
      id: Number(targetUser.id),
      username: targetUser.username,
      displayName: targetUser.display_name,
    },
    transferred: {
      activeDocuments: transferredActiveDocs,
      trashedDocuments: transferredTrashedDocs,
      calendarEvents: transferredCalEvents,
      emailAccounts: transferredMailAccounts,
      calendarSyncSources: transferredCalSources,
      directShares: transferredDirectShares,
      taxonomyLinks: transferredTaxonomyLinks,
    },
  };
}
