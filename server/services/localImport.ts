import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DbAdapter } from '../db/adapter.ts';
import { ARCHIVES_DIR, DATA_DIR, UPLOADS_DIR } from './storage.ts';

export const DEFAULT_LOCAL_IMPORT_DIR = path.resolve(DATA_DIR, 'import');
export const LOCAL_IMPORT_SETTING_KEY = 'local_import_dir';

export interface LocalImportFileEntry {
  name: string;
  size: number;
  ext: string;
  modifiedAt: string;
  modeOctal: string;
  uid: number;
  gid: number;
  supported: boolean;
  oversized: boolean;
  readable: boolean;
  deletable: boolean;
  isSymlink: boolean;
  permissionIssues: string[];
}

export interface LocalImportInspection {
  configuredPath: string;
  resolvedPath: string;
  defaultPath: string;
  envLocked: boolean;
  exists: boolean;
  isDirectory: boolean;
  dirReadable: boolean;
  dirWritable: boolean;
  dirExecutable: boolean;
  writeDeleteProbeOk: boolean;
  dirModeOctal: string | null;
  dirUid: number | null;
  dirGid: number | null;
  processUid: number | null;
  processGid: number | null;
  permissionsOk: boolean;
  permissionErrors: string[];
  warnings: string[];
  files: LocalImportFileEntry[];
  importableCount: number;
  unsupportedCount: number;
  oversizedCount: number;
  subdirectoriesIgnored: number;
  maxFileBytes: number;
}

const FORBIDDEN_SYSTEM_ROOTS = [
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/bin',
  '/sbin',
  '/usr',
  '/boot',
  '/lib',
  '/lib64',
  '/run',
  '/var/run',
];

function isSameOrInside(candidate: string, base: string): boolean {
  const normCandidate = path.resolve(candidate);
  const normBase = path.resolve(base);
  return normCandidate === normBase || normCandidate.startsWith(normBase + path.sep);
}

export function validateLocalImportPath(rawPath: string): {
  ok: true;
  resolvedPath: string;
} | {
  ok: false;
  error: string;
} {
  const trimmed = (rawPath || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Import-Pfad darf nicht leer sein.' };
  }
  if (trimmed.length > 500 || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
    return { ok: false, error: 'Import-Pfad enthält unzulässige Zeichen oder ist zu lang.' };
  }

  const resolvedPath = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(process.cwd(), trimmed);

  const parsedRoot = path.parse(resolvedPath).root;
  if (resolvedPath === parsedRoot) {
    return {
      ok: false,
      error: 'Das Wurzelverzeichnis darf aus Sicherheitsgründen nicht als Import-Ordner verwendet werden.',
    };
  }

  for (const sysDir of FORBIDDEN_SYSTEM_ROOTS) {
    if (isSameOrInside(resolvedPath, sysDir)) {
      return {
        ok: false,
        error: `Systemverzeichnis „${sysDir}“ darf aus Sicherheitsgründen nicht als Import-Ordner verwendet werden.`,
      };
    }
  }

  const appRoot = path.resolve(process.cwd());
  if (resolvedPath === appRoot || resolvedPath === path.resolve(DATA_DIR)) {
    return {
      ok: false,
      error:
        'Bitte verwenden Sie ein dediziertes Unterverzeichnis (z. B. ./data/import), nicht das Haupt- oder Datenverzeichnis selbst.',
    };
  }

  const forbiddenAppSubdirs = [
    UPLOADS_DIR,
    ARCHIVES_DIR,
    path.resolve(appRoot, 'src'),
    path.resolve(appRoot, 'server'),
    path.resolve(appRoot, 'node_modules'),
    path.resolve(appRoot, 'dist'),
    path.resolve(appRoot, '.git'),
  ];

  for (const forbidden of forbiddenAppSubdirs) {
    if (isSameOrInside(resolvedPath, forbidden)) {
      return {
        ok: false,
        error:
          'Interne Anwendungs-, Speicher- oder Quellcode-Verzeichnisse dürfen nicht als Import-Ordner verwendet werden.',
      };
    }
  }

  return { ok: true, resolvedPath };
}

export async function getConfiguredLocalImportDir(db: DbAdapter): Promise<{
  configuredPath: string;
  resolvedPath: string;
  defaultPath: string;
  envLocked: boolean;
  isDefault: boolean;
}> {
  const envVal = (process.env.LOCAL_IMPORT_DIR || '').trim();
  if (envVal) {
    const resolvedPath = path.isAbsolute(envVal)
      ? path.resolve(envVal)
      : path.resolve(process.cwd(), envVal);
    return {
      configuredPath: envVal,
      resolvedPath,
      defaultPath: DEFAULT_LOCAL_IMPORT_DIR,
      envLocked: true,
      isDefault: false,
    };
  }

  const row = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    LOCAL_IMPORT_SETTING_KEY,
  ]);
  const dbVal = (row?.value || '').trim();
  if (dbVal) {
    const resolvedPath = path.isAbsolute(dbVal)
      ? path.resolve(dbVal)
      : path.resolve(process.cwd(), dbVal);
    return {
      configuredPath: dbVal,
      resolvedPath,
      defaultPath: DEFAULT_LOCAL_IMPORT_DIR,
      envLocked: false,
      isDefault: false,
    };
  }

  return {
    configuredPath: DEFAULT_LOCAL_IMPORT_DIR,
    resolvedPath: DEFAULT_LOCAL_IMPORT_DIR,
    defaultPath: DEFAULT_LOCAL_IMPORT_DIR,
    envLocked: false,
    isDefault: true,
  };
}

export async function saveConfiguredLocalImportDir(
  db: DbAdapter,
  rawPath: string
): Promise<void> {
  const trimmed = rawPath.trim();
  const existing = await db.get<{ key: string }>('SELECT key FROM app_settings WHERE key = ?', [
    LOCAL_IMPORT_SETTING_KEY,
  ]);
  if (existing) {
    await db.run('UPDATE app_settings SET value = ? WHERE key = ?', [
      trimmed,
      LOCAL_IMPORT_SETTING_KEY,
    ]);
  } else {
    await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [
      LOCAL_IMPORT_SETTING_KEY,
      trimmed,
    ]);
  }
}

function formatModeOctal(mode: number): string {
  return (mode & 0o7777).toString(8).padStart(4, '0');
}

function describeFsError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EROFS') return 'Dateisystem ist schreibgeschützt (Read-Only Mount).';
  if (code === 'EACCES' || code === 'EPERM') return 'Zugriff verweigert (fehlende Dateisystemrechte).';
  if (code === 'ENOENT') return 'Pfad oder Datei nicht gefunden.';
  return err instanceof Error ? err.message : 'Unbekannter Dateisystemfehler.';
}

export async function inspectLocalImportDirectory(
  db: DbAdapter,
  options: {
    allowedExtensions: Set<string>;
    maxFileBytes: number;
    ensureDefaultDir?: boolean;
  }
): Promise<LocalImportInspection> {
  const cfg = await getConfiguredLocalImportDir(db);
  const processUid = typeof process.getuid === 'function' ? process.getuid() : null;
  const processGid = typeof process.getgid === 'function' ? process.getgid() : null;

  const baseResult: LocalImportInspection = {
    configuredPath: cfg.configuredPath,
    resolvedPath: cfg.resolvedPath,
    defaultPath: cfg.defaultPath,
    envLocked: cfg.envLocked,
    exists: false,
    isDirectory: false,
    dirReadable: false,
    dirWritable: false,
    dirExecutable: false,
    writeDeleteProbeOk: false,
    dirModeOctal: null,
    dirUid: null,
    dirGid: null,
    processUid,
    processGid,
    permissionsOk: false,
    permissionErrors: [],
    warnings: [],
    files: [],
    importableCount: 0,
    unsupportedCount: 0,
    oversizedCount: 0,
    subdirectoriesIgnored: 0,
    maxFileBytes: options.maxFileBytes,
  };

  const pathValidation = validateLocalImportPath(cfg.configuredPath);
  if (!pathValidation.ok) {
    baseResult.permissionErrors.push(pathValidation.error);
    return baseResult;
  }

  const targetDir = pathValidation.resolvedPath;
  baseResult.resolvedPath = targetDir;

  // Create default ./data/import automatically if it doesn't exist yet
  if (cfg.isDefault && options.ensureDefaultDir !== false) {
    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true, mode: 0o755 });
      }
    } catch (err) {
      baseResult.permissionErrors.push(
        `Standard-Import-Ordner konnte nicht erstellt werden: ${describeFsError(err)}`
      );
      return baseResult;
    }
  }

  let dirStat: fs.Stats;
  try {
    dirStat = await fs.promises.stat(targetDir);
    baseResult.exists = true;
    baseResult.isDirectory = dirStat.isDirectory();
    baseResult.dirModeOctal = formatModeOctal(dirStat.mode);
    baseResult.dirUid = dirStat.uid;
    baseResult.dirGid = dirStat.gid;
  } catch (err) {
    baseResult.permissionErrors.push(
      `Import-Ordner „${targetDir}“ ist nicht erreichbar oder existiert nicht: ${describeFsError(err)}`
    );
    return baseResult;
  }

  if (!dirStat.isDirectory()) {
    baseResult.permissionErrors.push(
      `Der angegebene Pfad „${targetDir}“ ist kein Verzeichnis.`
    );
    return baseResult;
  }

  // POSIX permission checks
  try {
    await fs.promises.access(targetDir, fs.constants.R_OK);
    baseResult.dirReadable = true;
  } catch {
    baseResult.dirReadable = false;
  }
  try {
    await fs.promises.access(targetDir, fs.constants.W_OK);
    baseResult.dirWritable = true;
  } catch {
    baseResult.dirWritable = false;
  }
  try {
    await fs.promises.access(targetDir, fs.constants.X_OK);
    baseResult.dirExecutable = true;
  } catch {
    baseResult.dirExecutable = false;
  }

  // Catch explicit 000/444/555 modes even when running inside Docker as root (uid 0)
  const dirHasReadBits = (dirStat.mode & 0o444) !== 0;
  const dirHasWriteBits = (dirStat.mode & 0o222) !== 0;
  const dirHasExecBits = (dirStat.mode & 0o111) !== 0;

  if (!baseResult.dirReadable || !dirHasReadBits) {
    baseResult.dirReadable = false;
    baseResult.permissionErrors.push(
      `Fehlende Leserechte auf dem Import-Ordner (Modus ${baseResult.dirModeOctal}).`
    );
  }
  if (!baseResult.dirWritable || !dirHasWriteBits) {
    baseResult.dirWritable = false;
    baseResult.permissionErrors.push(
      `Fehlende Schreib-/Löschrechte auf dem Import-Ordner (Modus ${baseResult.dirModeOctal}) — importierte Dateien könnten nicht gelöscht werden.`
    );
  }
  if (!baseResult.dirExecutable || !dirHasExecBits) {
    baseResult.dirExecutable = false;
    baseResult.permissionErrors.push(
      `Fehlende Zugriffsrechte (Execute/X) auf dem Import-Ordner (Modus ${baseResult.dirModeOctal}).`
    );
  }

  // Real write & unlink probe to catch Read-Only bind mounts, ACLs, NFS/SMB issues
  if (baseResult.dirReadable && baseResult.dirWritable && baseResult.dirExecutable) {
    const probeName = `.archivium-perm-probe-${crypto.randomBytes(6).toString('hex')}.tmp`;
    const probePath = path.join(targetDir, probeName);
    try {
      const fh = await fs.promises.open(probePath, 'wx', 0o600);
      await fh.close();
      await fs.promises.unlink(probePath);
      baseResult.writeDeleteProbeOk = true;
    } catch (err) {
      baseResult.writeDeleteProbeOk = false;
      baseResult.permissionErrors.push(
        `Schreib- und Löschprüfung im Import-Ordner fehlgeschlagen: ${describeFsError(err)}`
      );
    }
  }

  if (!baseResult.dirReadable || !baseResult.dirExecutable) {
    return baseResult;
  }

  // Resolve real directory path for strict symlink/containment validation
  let realDirPath: string;
  try {
    realDirPath = await fs.promises.realpath(targetDir);
  } catch {
    realDirPath = targetDir;
  }

  const stickyBitSet = (dirStat.mode & 0o1000) !== 0;
  let dirEntries: fs.Dirent[] = [];
  try {
    dirEntries = await fs.promises.readdir(targetDir, { withFileTypes: true });
  } catch (err) {
    baseResult.permissionErrors.push(
      `Inhalt des Import-Ordners konnte nicht gelesen werden: ${describeFsError(err)}`
    );
    return baseResult;
  }

  const sortedNames = dirEntries
    .map((d) => d.name)
    .filter((name) => !name.startsWith('.'))
    .sort((a, b) => a.localeCompare(b, 'de'));

  for (const name of sortedNames) {
    const childPath = path.join(targetDir, name);
    const resolvedChild = path.resolve(childPath);
    if (!resolvedChild.startsWith(targetDir + path.sep) && !resolvedChild.startsWith(realDirPath + path.sep)) {
      baseResult.permissionErrors.push(`Ungültiger Dateipfad im Import-Ordner: „${name}“.`);
      continue;
    }

    let lstat: fs.Stats;
    try {
      lstat = await fs.promises.lstat(childPath);
    } catch (err) {
      baseResult.permissionErrors.push(
        `Metadaten für „${name}“ konnten nicht gelesen werden: ${describeFsError(err)}`
      );
      continue;
    }

    if (lstat.isDirectory()) {
      baseResult.subdirectoriesIgnored += 1;
      continue;
    }

    const ext = path.extname(name).toLowerCase();
    const isSymlink = lstat.isSymbolicLink();

    if (isSymlink) {
      const issues = ['Symbolische Links sind im Import-Ordner aus Sicherheitsgründen nicht erlaubt.'];
      baseResult.permissionErrors.push(
        `Symbolischer Link „${name}“ im Import-Ordner erkannt — bitte entfernen oder durch reguläre Datei ersetzen.`
      );
      baseResult.files.push({
        name,
        size: lstat.size,
        ext,
        modifiedAt: lstat.mtime.toISOString(),
        modeOctal: formatModeOctal(lstat.mode),
        uid: lstat.uid,
        gid: lstat.gid,
        supported: false,
        oversized: false,
        readable: false,
        deletable: false,
        isSymlink: true,
        permissionIssues: issues,
      });
      continue;
    }

    if (!lstat.isFile()) {
      baseResult.warnings.push(`Spezialdatei „${name}“ wird ignoriert.`);
      continue;
    }

    const supported = options.allowedExtensions.has(ext);
    const oversized = lstat.size > options.maxFileBytes;
    const fileModeOctal = formatModeOctal(lstat.mode);
    const fileIssues: string[] = [];

    let readable = false;
    const fileHasReadBits = (lstat.mode & 0o444) !== 0;
    if (!fileHasReadBits) {
      fileIssues.push(`Keine Leserechte gesetzt (Modus ${fileModeOctal}).`);
    } else {
      try {
        await fs.promises.access(childPath, fs.constants.R_OK);
        const fh = await fs.promises.open(childPath, 'r');
        await fh.close();
        readable = true;
      } catch (err) {
        readable = false;
        fileIssues.push(`Datei ist nicht lesbar: ${describeFsError(err)}`);
      }
    }

    let deletable = baseResult.dirWritable && baseResult.dirExecutable && baseResult.writeDeleteProbeOk;
    if (
      deletable &&
      stickyBitSet &&
      processUid !== null &&
      processUid !== 0 &&
      lstat.uid !== processUid &&
      dirStat.uid !== processUid
    ) {
      deletable = false;
      fileIssues.push(
        `Datei gehört UID ${lstat.uid} in einem Sticky-Bit-Ordner und kann von UID ${processUid} nicht gelöscht werden.`
      );
    }

    if (supported && fileIssues.length > 0) {
      baseResult.permissionErrors.push(`Datei „${name}“: ${fileIssues.join(' ')}`);
    }

    if (!supported) {
      baseResult.unsupportedCount += 1;
    } else if (oversized) {
      baseResult.oversizedCount += 1;
    } else if (lstat.size === 0) {
      baseResult.warnings.push(`Leere Datei „${name}“ (0 Bytes) wird übersprungen.`);
    } else if (readable && deletable) {
      baseResult.importableCount += 1;
    }

    baseResult.files.push({
      name,
      size: lstat.size,
      ext,
      modifiedAt: lstat.mtime.toISOString(),
      modeOctal: fileModeOctal,
      uid: lstat.uid,
      gid: lstat.gid,
      supported,
      oversized,
      readable,
      deletable,
      isSymlink: false,
      permissionIssues: fileIssues,
    });
  }

  if (baseResult.subdirectoriesIgnored > 0) {
    baseResult.warnings.push(
      `${baseResult.subdirectoriesIgnored} Unterverzeichnis(se) werden beim Import ignoriert.`
    );
  }
  if (baseResult.unsupportedCount > 0) {
    baseResult.warnings.push(
      `${baseResult.unsupportedCount} nicht unterstützte Datei(en) verbleiben unverändert im Ordner.`
    );
  }
  if (baseResult.oversizedCount > 0) {
    baseResult.warnings.push(
      `${baseResult.oversizedCount} Datei(en) überschreiten das Limit von ${Math.round(
        options.maxFileBytes / (1024 * 1024)
      )} MB und werden nicht importiert.`
    );
  }

  baseResult.permissionsOk =
    baseResult.exists &&
    baseResult.isDirectory &&
    baseResult.dirReadable &&
    baseResult.dirWritable &&
    baseResult.dirExecutable &&
    baseResult.writeDeleteProbeOk &&
    baseResult.permissionErrors.length === 0;

  return baseResult;
}
