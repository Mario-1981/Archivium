import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  ensureMariaDbDatabaseAndSchema,
  getSqliteSchemaSql,
  loadPersistedDbConfig,
  resolveMariaDbPassword,
  resolveSafeSqlitePath,
  switchActiveDatabase,
  validateMariaDbConfig,
  type DatabasePublicStatus,
  type DbAdapter,
  type MariaDbConfig,
} from './adapter.ts';

export type ConversionDirection = 'sqlite_to_mariadb' | 'mariadb_to_sqlite';

export interface TableMigrationReport {
  table: string;
  sourceRows: number;
  migratedRows: number;
  targetRows: number;
}

export interface DatabaseConversionReport {
  direction: ConversionDirection;
  durationMs: number;
  totalRowsMigrated: number;
  switchedDriver: boolean;
  backupFile: string | null;
  status: DatabasePublicStatus;
  tables: TableMigrationReport[];
}

// Ordered topologically for referential integrity across SQLite and MariaDB
const MIGRATION_TABLES = [
  'users',
  'user_pdf_passwords',
  'user_groups',
  'user_group_members',
  'sso_providers',
  'correspondents',
  'document_types',
  'tags',
  'user_taxonomy_items',
  'calendar_categories',
  'documents',
  'document_tags',
  'document_permissions',
  'document_reads',
  'calendar_sync_sources',
  'calendar_events',
  'calendar_feed_tokens',
  'email_accounts',
  'email_import_logs',
  'email_processed_messages',
  'async_jobs',
  'passkeys',
  'api_keys',
  'sessions',
  'app_settings',
] as const;

function sanitizeSqlValue(val: unknown): string | number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (val instanceof Date) {
    return val.toISOString().slice(0, 19).replace('T', ' ');
  }
  if (Buffer.isBuffer(val)) {
    return val.toString('utf8');
  }
  return String(val);
}

function assertValidColumnNames(cols: string[]): void {
  for (const c of cols) {
    if (!/^[a-zA-Z0-9_]+$/.test(c)) {
      throw new Error(`Ungültiger Spaltenname in Migration: ${c}`);
    }
  }
}

export async function convertDatabase(options: {
  direction: ConversionDirection;
  mariadb?: Partial<MariaDbConfig>;
  mariadbPassword?: string;
  sqliteFilename?: string;
  truncateTarget?: boolean;
  switchAfterConvert?: boolean;
}): Promise<DatabaseConversionReport> {
  const startMs = Date.now();
  const persisted = loadPersistedDbConfig();
  const mariaCfg = validateMariaDbConfig({
    ...persisted.mariadb,
    ...options.mariadb,
  });
  const password = resolveMariaDbPassword(options.mariadbPassword);
  const safeSqlite = resolveSafeSqlitePath(options.sqliteFilename || persisted.sqliteFilename);
  const truncateTarget = options.truncateTarget ?? true;
  const switchAfterConvert = options.switchAfterConvert ?? false;

  const tableReports: TableMigrationReport[] = [];
  let totalRowsMigrated = 0;
  let backupFile: string | null = null;

  if (options.direction === 'sqlite_to_mariadb') {
    if (!fs.existsSync(safeSqlite.fullPath)) {
      throw new Error(`Quell-SQLite-Datei existiert nicht: ${safeSqlite.filename}`);
    }

    const srcSqlite = new Database(safeSqlite.fullPath, { readonly: true });
    let dstMaria: DbAdapter | null = null;

    try {
      dstMaria = await ensureMariaDbDatabaseAndSchema(mariaCfg, password);
      await dstMaria.exec('SET FOREIGN_KEY_CHECKS = 0');

      if (truncateTarget) {
        for (const table of [...MIGRATION_TABLES].reverse()) {
          await dstMaria.exec(`DELETE FROM \`${table}\``);
        }
      }

      for (const table of MIGRATION_TABLES) {
        const exists = srcSqlite
          .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`)
          .get(table);
        if (!exists) {
          tableReports.push({ table, sourceRows: 0, migratedRows: 0, targetRows: 0 });
          continue;
        }

        const rows = srcSqlite.prepare(`SELECT * FROM "${table}"`).all() as Array<
          Record<string, unknown>
        >;
        let migrated = 0;

        for (const row of rows) {
          const cols = Object.keys(row);
          if (cols.length === 0) continue;
          assertValidColumnNames(cols);
          const colList = cols.map((c) => `\`${c}\``).join(', ');
          const placeholders = cols.map(() => '?').join(', ');
          const updateList = cols.map((c) => `\`${c}\` = VALUES(\`${c}\`)`).join(', ');
          const values = cols.map((c) => sanitizeSqlValue(row[c]));

          await dstMaria.run(
            `INSERT INTO \`${table}\` (${colList}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updateList}`,
            values
          );
          migrated++;
        }

        const cntRow = await dstMaria.get<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM \`${table}\``
        );
        tableReports.push({
          table,
          sourceRows: rows.length,
          migratedRows: migrated,
          targetRows: Number(cntRow?.cnt || 0),
        });
        totalRowsMigrated += migrated;
      }

      await dstMaria.exec('SET FOREIGN_KEY_CHECKS = 1');
    } finally {
      srcSqlite.close();
      if (dstMaria) {
        await dstMaria.close().catch(() => {});
      }
    }

    let status;
    if (switchAfterConvert) {
      status = await switchActiveDatabase({
        driver: 'mariadb',
        mariadb: mariaCfg,
        mariadbPassword: options.mariadbPassword,
      });
    } else {
      const { saveMariaDbProfileOnly } = await import('./adapter.ts');
      status = saveMariaDbProfileOnly(mariaCfg, options.mariadbPassword);
    }

    return {
      direction: 'sqlite_to_mariadb',
      durationMs: Date.now() - startMs,
      totalRowsMigrated,
      switchedDriver: switchAfterConvert,
      backupFile,
      status,
      tables: tableReports,
    };
  }

  // --- Reverse Conversion: MariaDB -> SQLite ---
  let srcMaria: DbAdapter | null = null;
  let dstSqlite: Database.Database | null = null;

  try {
    srcMaria = await ensureMariaDbDatabaseAndSchema(mariaCfg, password);

    const dataDir = path.dirname(safeSqlite.fullPath);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    // Create automatic timestamped backup if SQLite target already exists
    if (fs.existsSync(safeSqlite.fullPath)) {
      const backupsDir = path.join(dataDir, 'backups');
      if (!fs.existsSync(backupsDir)) {
        fs.mkdirSync(backupsDir, { recursive: true });
      }
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const backupName = `${path.parse(safeSqlite.filename).name}-backup-${ts}.db`;
      fs.copyFileSync(safeSqlite.fullPath, path.join(backupsDir, backupName));
      backupFile = `./data/backups/${backupName}`;
    }

    dstSqlite = new Database(safeSqlite.fullPath);
    dstSqlite.pragma('journal_mode = WAL');
    dstSqlite.exec(getSqliteSchemaSql());

    // Fetch all MariaDB rows upfront before atomic SQLite transaction
    const fetchedByTable = new Map<string, Array<Record<string, unknown>>>();
    for (const table of MIGRATION_TABLES) {
      const rows = await srcMaria.query<Record<string, unknown>>(`SELECT * FROM \`${table}\``);
      fetchedByTable.set(table, rows);
    }

    dstSqlite.pragma('foreign_keys = OFF');
    const tx = dstSqlite.transaction(() => {
      if (truncateTarget) {
        for (const table of [...MIGRATION_TABLES].reverse()) {
          dstSqlite!.prepare(`DELETE FROM "${table}"`).run();
        }
      }

      for (const table of MIGRATION_TABLES) {
        const rows = fetchedByTable.get(table) || [];
        let migrated = 0;
        for (const row of rows) {
          const cols = Object.keys(row);
          if (cols.length === 0) continue;
          assertValidColumnNames(cols);
          const colList = cols.map((c) => `"${c}"`).join(', ');
          const placeholders = cols.map(() => '?').join(', ');
          const values = cols.map((c) => sanitizeSqlValue(row[c]));
          dstSqlite!
            .prepare(`INSERT OR REPLACE INTO "${table}" (${colList}) VALUES (${placeholders})`)
            .run(...values);
          migrated++;
        }

        const cntRow = dstSqlite!
          .prepare(`SELECT COUNT(*) AS cnt FROM "${table}"`)
          .get() as { cnt: number };
        tableReports.push({
          table,
          sourceRows: rows.length,
          migratedRows: migrated,
          targetRows: Number(cntRow?.cnt || 0),
        });
        totalRowsMigrated += migrated;
      }
    });

    tx();
    dstSqlite.pragma('foreign_keys = ON');
  } finally {
    if (dstSqlite) {
      dstSqlite.close();
    }
    if (srcMaria) {
      await srcMaria.close().catch(() => {});
    }
  }

  let status;
  if (switchAfterConvert) {
    status = await switchActiveDatabase({
      driver: 'sqlite',
      sqliteFilename: safeSqlite.filename,
    });
  } else {
    const { saveMariaDbProfileOnly } = await import('./adapter.ts');
    status = saveMariaDbProfileOnly(mariaCfg, options.mariadbPassword);
  }

  return {
    direction: 'mariadb_to_sqlite',
    durationMs: Date.now() - startMs,
    totalRowsMigrated,
    switchedDriver: switchAfterConvert,
    backupFile,
    status,
    tables: tableReports,
  };
}
