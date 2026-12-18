import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Calendar,
  Copy,
  FileText,
  FileUp,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Monitor,
  Moon,
  ScanLine,
  Search,
  Settings,
  Shield,
  Sun,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiRequest, setAuthToken } from './lib/api';
import { AuthScreen } from './components/AuthScreen';
import { DashboardView } from './components/DashboardView';
import { DocumentsView } from './components/DocumentsView';
import { DuplicatesView } from './components/DuplicatesView';
import { SemanticSearchView } from './components/SemanticSearchView';
import { CalendarView } from './components/CalendarView';
import { MailAccountsView } from './components/MailAccountsView';
import { JobsView } from './components/JobsView';
import { UsersGroupsView } from './components/UsersGroupsView';
import { SecuritySystemView, type SystemSection } from './components/SecuritySystemView';
import { UserSettingsView } from './components/UserSettingsView';
import { TrashView } from './components/TrashView';
import { UploadModal } from './components/UploadModal';
import { DocumentDetailModal } from './components/DocumentDetailModal';
import { TaxonomyManagerModal } from './components/TaxonomyManagerModal';
import { DocumentScannerModal } from './components/DocumentScannerModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PullToRefresh } from './components/PullToRefresh';
import { ArchiviumLogo } from './components/ArchiviumLogo';
import {
  type AsyncJobRecord,
  type AuthUser,
  type CalendarCategoryItem,
  type CalendarEventRecord,
  type DatabasePublicStatus,
  type DirectoryUser,
  type DocumentRecord,
  type SystemSettingsPayload,
  type TagItem,
  type TaxonomyItem,
  type TaxonomyKind,
  type UserGroup,
} from './types';

type NavKey =
  | 'dashboard'
  | 'documents'
  | 'duplicates'
  | 'search'
  | 'calendar'
  | 'mail'
  | 'jobs'
  | 'trash'
  | 'users'
  | 'security'
  | 'account';

type ThemeMode = 'auto' | 'light' | 'dark';

const THEME_STORAGE_KEY = 'archivium_theme_mode';

function readStoredThemeMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'auto') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'auto';
}

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

const NAV_ITEMS: Array<{
  key: Exclude<NavKey, 'account'>;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'documents', label: 'Dokumente', icon: FileText },
  { key: 'search', label: 'KI-Suche', icon: Search },
  { key: 'calendar', label: 'Kalender', icon: Calendar },
  { key: 'mail', label: 'E-Mail-Abruf', icon: Mail },
  { key: 'jobs', label: 'Aufgaben', icon: Activity },
  { key: 'duplicates', label: 'Duplikate', icon: Copy },
  { key: 'trash', label: 'Papierkorb', icon: Trash2 },
  { key: 'users', label: 'Benutzer & Gruppen', icon: Users },
  { key: 'security', label: 'System & Verwaltung', icon: Shield },
];

export default function App() {
  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [dbDriver, setDbDriver] = useState('sqlite');
  const [initialDbStatus, setInitialDbStatus] = useState<DatabasePublicStatus | undefined>(
    undefined
  );
  const [hasPasskeys, setHasPasskeys] = useState(false);
  const [localLoginEnabled, setLocalLoginEnabled] = useState(true);
  const [ssoLoginProviders, setSsoLoginProviders] = useState<
    Array<{ id: number; name: string; provider_type: string; issuer_url: string }>
  >([]);

  const [user, setUser] = useState<AuthUser | null>(null);
  const [ssoExchanging, setSsoExchanging] = useState<boolean>(() =>
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).has('sso_code') : false
  );
  const [ssoError, setSsoError] = useState<string | null>(() =>
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('sso_error') : null
  );
  const [justLoggedOut, setJustLoggedOut] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const flag = window.sessionStorage.getItem('archivium.sso.justLoggedOut') === '1';
      if (flag) {
        window.sessionStorage.removeItem('archivium.sso.justLoggedOut');
      }
      return flag;
    } catch {
      return false;
    }
  });
  const [activeNav, setActiveNav] = useState<NavKey>('dashboard');
  const [securityInitialSection, setSecurityInitialSection] = useState<SystemSection | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>(readStoredThemeMode);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(getSystemPrefersDark);

  // Workspace data
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [trashDocuments, setTrashDocuments] = useState<DocumentRecord[]>([]);
  const [trashRetentionDays, setTrashRetentionDays] = useState<number>(30);
  const [trashTotalSizeBytes, setTrashTotalSizeBytes] = useState<number>(0);
  const [correspondents, setCorrespondents] = useState<TaxonomyItem[]>([]);
  const [documentTypes, setDocumentTypes] = useState<TaxonomyItem[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [calendarCategories, setCalendarCategories] = useState<CalendarCategoryItem[]>([]);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEventRecord[]>([]);
  const [jobs, setJobs] = useState<AsyncJobRecord[]>([]);
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [availablePermissions, setAvailablePermissions] = useState<string[]>([]);
  const [groups, setGroups] = useState<UserGroup[]>([]);
  const [systemSettings, setSystemSettings] = useState<SystemSettingsPayload | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [duplicatesRefreshSignal, setDuplicatesRefreshSignal] = useState(0);

  // Modals
  const [uploadOpen, setUploadOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [pendingScan, setPendingScan] = useState<{
    file: File;
    suggestedTitle: string | null;
    pageCount: number;
    pageBlobs: Blob[];
  } | null>(null);
  const [selectedDocumentId, setSelectedDocumentId] = useState<number | null>(null);
  const [taxonomyModalTab, setTaxonomyModalTab] = useState<TaxonomyKind | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
    };
    setSystemPrefersDark(media.matches);
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', handleChange);
      return () => media.removeEventListener('change', handleChange);
    }
    media.addListener(handleChange);
    return () => media.removeListener(handleChange);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {
      // ignore storage errors
    }
  }, [themeMode]);

  // Login/unauthenticated screens always follow the OS color scheme;
  // authenticated sessions follow Auto (system), Light, or Dark.
  const effectiveDarkMode = !user
    ? systemPrefersDark
    : themeMode === 'auto'
      ? systemPrefersDark
      : themeMode === 'dark';

  useEffect(() => {
    document.documentElement.classList.toggle('dark', effectiveDarkMode);
    const color = effectiveDarkMode ? '#020617' : '#f8fafc';
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      if (!meta.getAttribute('media')) {
        meta.setAttribute('content', color);
      }
    });
    let dynamicMeta = document.querySelector('meta[name="theme-color"]:not([media])');
    if (!dynamicMeta) {
      dynamicMeta = document.createElement('meta');
      dynamicMeta.setAttribute('name', 'theme-color');
      document.head.appendChild(dynamicMeta);
    }
    dynamicMeta.setAttribute('content', color);
  }, [effectiveDarkMode]);

  const loadAuthStatus = useCallback(async () => {
    setBootError(null);
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const status = await apiRequest<{
          needsSetup: boolean;
          dbDriver: string;
          dbStatus?: DatabasePublicStatus;
          hasPasskeys: boolean;
          localLoginEnabled?: boolean;
          ssoProviders: Array<{ id: number; name: string; provider_type: string; issuer_url: string }>;
        }>('/api/v1/auth/status');
        setNeedsSetup(status.needsSetup);
        setDbDriver(status.dbDriver);
        setInitialDbStatus(status.dbStatus);
        setHasPasskeys(status.hasPasskeys);
        setLocalLoginEnabled(status.localLoginEnabled !== false);
        setSsoLoginProviders(status.ssoProviders);
        setBootLoading(false);
        return;
      } catch (err) {
        lastError = err;
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
        }
      }
    }
    setBootError(
      lastError instanceof Error
        ? lastError.message
        : 'Verbindung zum Archivium-Server konnte nicht hergestellt werden.'
    );
    setBootLoading(false);
  }, []);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  const loadWorkspaceData = useCallback(async () => {
    setDataLoading(true);
    try {
      const meRes = await apiRequest<{ user: AuthUser }>('/api/v1/auth/me');
      const perms = new Set(meRes.user.permissions || []);
      const has = (p: string) => perms.has(p);

      const canReadDocsNow =
        has('documents.read') || has('documents.read_all') || has('documents.manage_all');
      const canWriteDocsNow = has('documents.write') || has('documents.manage_all');
      const canReadCalNow =
        has('calendar.read') || has('calendar.write') || has('documents.manage_all');
      const canReadTaxNow = canReadDocsNow || canWriteDocsNow || canReadCalNow;
      const canReadJobsNow = canReadDocsNow || canWriteDocsNow || has('ai.manage');
      const canReadUsersNow =
        has('users.manage') ||
        has('groups.manage') ||
        has('documents.share') ||
        has('documents.assign') ||
        has('documents.manage_all') ||
        has('settings.manage');
      const canReadGroupsNow =
        has('groups.manage') ||
        has('users.manage') ||
        has('documents.share') ||
        has('documents.assign') ||
        has('documents.manage_all') ||
        has('settings.manage');

      const canReadTrashNow =
        canReadDocsNow || has('documents.delete') || has('documents.manage_all');

      const [docRes, trashRes, taxRes, calRes, jobRes, userRes, groupRes, sysRes] = await Promise.all([
        canReadDocsNow
          ? apiRequest<{ documents: DocumentRecord[] }>('/api/v1/documents')
          : Promise.resolve({ documents: [] as DocumentRecord[] }),
        canReadTrashNow
          ? apiRequest<{
              documents: DocumentRecord[];
              retentionDays: number;
              totalSizeBytes: number;
            }>('/api/v1/trash')
          : Promise.resolve({
              documents: [] as DocumentRecord[],
              retentionDays: 30,
              totalSizeBytes: 0,
            }),
        canReadTaxNow
          ? apiRequest<{
              correspondents: TaxonomyItem[];
              documentTypes: TaxonomyItem[];
              tags: TagItem[];
              calendarCategories?: CalendarCategoryItem[];
            }>('/api/v1/taxonomy')
          : Promise.resolve({
              correspondents: [] as TaxonomyItem[],
              documentTypes: [] as TaxonomyItem[],
              tags: [] as TagItem[],
              calendarCategories: [] as CalendarCategoryItem[],
            }),
        canReadCalNow
          ? apiRequest<{ events: CalendarEventRecord[] }>('/api/v1/calendar/events')
          : Promise.resolve({ events: [] as CalendarEventRecord[] }),
        canReadJobsNow
          ? apiRequest<{ jobs: AsyncJobRecord[] }>('/api/v1/jobs')
          : Promise.resolve({ jobs: [] as AsyncJobRecord[] }),
        canReadUsersNow
          ? apiRequest<{ users: DirectoryUser[]; availablePermissions: string[] }>('/api/v1/users')
          : Promise.resolve({ users: [] as DirectoryUser[], availablePermissions: [] as string[] }),
        canReadGroupsNow
          ? apiRequest<{ groups: UserGroup[] }>('/api/v1/groups')
          : Promise.resolve({ groups: [] as UserGroup[] }),
        apiRequest<SystemSettingsPayload>('/api/v1/system/settings'),
      ]);

      setUser(meRes.user);
      setDocuments(docRes.documents);
      setTrashDocuments(trashRes.documents);
      setTrashRetentionDays(trashRes.retentionDays ?? 30);
      setTrashTotalSizeBytes(trashRes.totalSizeBytes ?? 0);
      setCorrespondents(taxRes.correspondents);
      setDocumentTypes(taxRes.documentTypes);
      setTags(taxRes.tags);
      setCalendarCategories(taxRes.calendarCategories || []);
      setCalendarEvents(calRes.events);
      setJobs(jobRes.jobs);
      setUsers(userRes.users);
      setAvailablePermissions(userRes.availablePermissions);
      setGroups(groupRes.groups);
      setSystemSettings(sysRes);
      setDuplicatesRefreshSignal((n) => n + 1);
    } catch (err) {
      console.error('Failed to refresh workspace:', err);
    } finally {
      setDataLoading(false);
    }
  }, []);

  const handleAuthenticated = useCallback(
    (token: string, authedUser: AuthUser) => {
      setSsoError(null);
      setSsoExchanging(false);
      setJustLoggedOut(false);
      try {
        window.sessionStorage.removeItem('archivium.sso.justLoggedOut');
      } catch {
        // ignore storage errors
      }
      setAuthToken(token);
      setUser(authedUser);
      setNeedsSetup(false);
      void loadWorkspaceData();
    },
    [loadWorkspaceData]
  );

  // Complete OIDC SSO redirect callback (?sso_code=... or ?sso_error=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ssoCode = params.get('sso_code');
    const ssoErr = params.get('sso_error');
    if (!ssoCode && !ssoErr) return;

    window.history.replaceState({}, '', window.location.pathname);

    if (ssoErr) {
      setSsoExchanging(false);
      setSsoError(ssoErr);
      return;
    }

    if (ssoCode) {
      setSsoExchanging(true);
      void (async () => {
        try {
          const res = await apiRequest<{
            token: string;
            user: AuthUser;
          }>('/api/v1/auth/sso/exchange', {
            method: 'POST',
            body: JSON.stringify({ code: ssoCode }),
          });
          handleAuthenticated(res.token, res.user);
        } catch (err: unknown) {
          setSsoError(
            err instanceof Error
              ? err.message
              : 'SSO-Anmeldung konnte nicht abgeschlossen werden.'
          );
        } finally {
          setSsoExchanging(false);
        }
      })();
    }
  }, [handleAuthenticated]);

  async function handleLogout() {
    let ssoLogout: {
      providerName: string;
      method: 'GET' | 'POST';
      url: string;
      params: Record<string, string>;
    } | null = null;
    try {
      const res = await apiRequest<{
        ok?: boolean;
        ssoLogout?: {
          providerName: string;
          method: 'GET' | 'POST';
          url: string;
          params: Record<string, string>;
        } | null;
      }>('/api/v1/auth/logout', { method: 'POST' });
      ssoLogout = res?.ssoLogout ?? null;
    } catch {
      // ignore network error on logout
    }
    try {
      window.sessionStorage.setItem('archivium.sso.justLoggedOut', '1');
    } catch {
      // ignore storage errors
    }
    setJustLoggedOut(true);
    setAuthToken(null);
    setUser(null);
    setSelectedDocumentId(null);
    setUploadOpen(false);

    if (ssoLogout?.url) {
      try {
        const parsed = new URL(ssoLogout.url);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          if (ssoLogout.method === 'POST') {
            const form = document.createElement('form');
            form.method = 'POST';
            form.action = parsed.toString();
            form.style.display = 'none';
            for (const [key, value] of Object.entries(ssoLogout.params || {})) {
              const input = document.createElement('input');
              input.type = 'hidden';
              input.name = key;
              input.value = value;
              form.appendChild(input);
            }
            document.body.appendChild(form);
            form.submit();
            return;
          }
          window.location.assign(parsed.toString());
          return;
        }
      } catch {
        // invalid URL fallback to local login screen
      }
    }

    void loadAuthStatus();
  }

  const handleSetDocumentRead = useCallback(
    async (id: number, read: boolean) => {
      const nowIso = read ? new Date().toISOString() : null;
      setDocuments((prev) =>
        prev.map((doc) => (doc.id === id ? { ...doc, is_read: read, read_at: nowIso } : doc))
      );
      try {
        await apiRequest(`/api/v1/documents/${id}/read`, {
          method: 'POST',
          body: JSON.stringify({ read }),
        });
      } catch {
        void loadWorkspaceData();
      }
    },
    [loadWorkspaceData]
  );

  const handleOpenDocument = useCallback(
    (id: number) => {
      setSelectedDocumentId(id);
      const existing = documents.find((d) => d.id === id);
      if (!existing || !existing.is_read) {
        void handleSetDocumentRead(id, true);
      }
    },
    [documents, handleSetDocumentRead]
  );

  const handleMarkAllRead = useCallback(
    async (documentIds?: number[]) => {
      const nowIso = new Date().toISOString();
      const targetSet = documentIds && documentIds.length > 0 ? new Set(documentIds) : null;
      setDocuments((prev) =>
        prev.map((doc) =>
          !targetSet || targetSet.has(doc.id) ? { ...doc, is_read: true, read_at: nowIso } : doc
        )
      );
      try {
        await apiRequest('/api/v1/documents/mark-all-read', {
          method: 'POST',
          body: JSON.stringify(documentIds && documentIds.length > 0 ? { documentIds } : {}),
        });
      } catch {
        void loadWorkspaceData();
      }
    },
    [loadWorkspaceData]
  );

  const handleDeleteDocument = useCallback(
    async (id: number) => {
      await apiRequest(`/api/v1/documents/${id}`, { method: 'DELETE' });
      setDocuments((prev) => prev.filter((doc) => doc.id !== id));
      if (selectedDocumentId === id) {
        setSelectedDocumentId(null);
      }
      void loadWorkspaceData();
    },
    [loadWorkspaceData, selectedDocumentId]
  );

  const handlePullRefresh = useCallback(async () => {
    setDuplicatesRefreshSignal((n) => n + 1);
    await loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Refresh live permissions & visible calendar entries whenever switching to the calendar view
  useEffect(() => {
    if (!user || activeNav !== 'calendar') return;
    void loadWorkspaceData();
  }, [activeNav, loadWorkspaceData]);

  // Background refresh when jobs are actively processing
  useEffect(() => {
    if (!user) return;
    const activeJobs = jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!activeJobs) return;
    const timer = setInterval(() => {
      void loadWorkspaceData();
    }, 3000);
    return () => clearInterval(timer);
  }, [user, jobs, loadWorkspaceData]);

  // Derive current user's effective permissions before any early return so hooks stay unconditional
  const userPermissions = user?.permissions ?? [];
  const hasPerm = (p: string) => userPermissions.includes(p);
  const canReadDocs =
    hasPerm('documents.read') || hasPerm('documents.read_all') || hasPerm('documents.manage_all');
  const canWriteDocs = hasPerm('documents.write') || hasPerm('documents.manage_all');
  const canDeleteDocs = hasPerm('documents.delete') || hasPerm('documents.manage_all');
  const canAssignDocs = hasPerm('documents.assign') || hasPerm('documents.manage_all');
  const canReadCalendar =
    hasPerm('calendar.read') || hasPerm('calendar.write') || hasPerm('documents.manage_all');
  const canWriteCalendar = hasPerm('calendar.write') || hasPerm('documents.manage_all');
  const canReadJobs = canReadDocs || canWriteDocs || hasPerm('ai.manage');
  const canManageUsers = hasPerm('users.manage');
  const canManageGroups = hasPerm('groups.manage');
  const canManageAi = hasPerm('ai.manage');
  const canManageSettings = hasPerm('settings.manage');
  const canManageAllDocs = hasPerm('documents.manage_all');
  const canSelfConfigureMail = hasPerm('mail.configure') || canManageSettings;
  const canAccessMail =
    canSelfConfigureMail || (user?.assigned_mail_accounts_count ?? 0) > 0;

  const visibleNavItems = useMemo(() => {
    if (!user) return [];
    return NAV_ITEMS.filter((item) => {
      switch (item.key) {
        case 'dashboard':
          return canReadDocs || canReadCalendar;
        case 'documents':
        case 'duplicates':
        case 'search':
          return canReadDocs;
        case 'calendar':
          return canReadCalendar;
        case 'mail':
          return canAccessMail;
        case 'jobs':
          return canReadJobs;
        case 'trash':
          return canReadDocs || canDeleteDocs;
        case 'users':
          return canManageUsers || canManageGroups;
        case 'security':
          return canManageSettings || canManageAi;
        default:
          return false;
      }
    });
  }, [
    user,
    canReadDocs,
    canDeleteDocs,
    canReadCalendar,
    canAccessMail,
    canReadJobs,
    canManageUsers,
    canManageGroups,
    canManageSettings,
    canManageAi,
  ]);

  // Ensure activeNav always points to a permitted route (or personal Benutzereinstellungen)
  useEffect(() => {
    if (!user) return;
    if (activeNav === 'account') return;
    if (!visibleNavItems.some((item) => item.key === activeNav)) {
      setActiveNav(visibleNavItems[0]?.key ?? 'account');
    }
  }, [user, activeNav, visibleNavItems]);

  if (bootLoading || ssoExchanging) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center gap-4">
        <ArchiviumLogo size="lg" showWordmark={false} />
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {ssoExchanging ? 'SSO-Anmeldung wird abgeschlossen…' : 'Archivium wird geladen…'}
        </p>
      </div>
    );
  }

  if (bootError && !user) {
    return (
      <PullToRefresh
        onRefresh={loadAuthStatus}
        respectTopSafeArea
        className="min-h-screen bg-slate-50 dark:bg-slate-950"
      >
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Archivium-Server nicht erreichbar
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">{bootError}</p>
            <button
              type="button"
              onClick={() => {
                setBootLoading(true);
                void loadAuthStatus();
              }}
              className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors cursor-pointer"
            >
              Erneut verbinden
            </button>
          </div>
        </div>
      </PullToRefresh>
    );
  }

  if (!user) {
    return (
      <PullToRefresh onRefresh={loadAuthStatus} respectTopSafeArea className="min-h-screen">
        <AuthScreen
          needsSetup={needsSetup}
          dbDriver={dbDriver}
          initialDbStatus={initialDbStatus}
          hasPasskeys={hasPasskeys}
          localLoginEnabled={localLoginEnabled}
          ssoProviders={ssoLoginProviders}
          initialSsoError={ssoError}
          suppressAutoSso={justLoggedOut || Boolean(ssoError)}
          loggedOutNotice={justLoggedOut}
          onAuthenticated={handleAuthenticated}
        />
        <div className="fixed top-4 right-4 pt-safe z-40">
          <PWAInstallButton variant="header" />
        </div>
        <OfflineIndicator />
      </PullToRefresh>
    );
  }

  const aiEnabled = systemSettings?.ai.enabled ?? false;
  const maxUploadMb = systemSettings?.maxUploadMb ?? systemSettings?.settings?.max_upload_mb ?? 25;

  const exactDuplicateCount = (() => {
    const counts = new Map<string, number>();
    for (const d of documents) {
      const checksum = (d.checksum || '').trim();
      if (!checksum) continue;
      const key = `${d.owner_id ?? 'unassigned'}:${checksum}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    let surplus = 0;
    for (const c of counts.values()) {
      if (c > 1) surplus += c - 1;
    }
    return surplus;
  })();

  const activeJobCount = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
  const activeNavLabel =
    activeNav === 'account'
      ? 'Benutzereinstellungen'
      : (NAV_ITEMS.find((n) => n.key === activeNav)?.label ?? 'Archivium');

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Left Sidebar Navigation (248px, viewport-locked so bottom user menu stays fixed) */}
      <aside
        className={`fixed lg:sticky lg:top-0 inset-y-0 left-0 z-50 h-dvh lg:h-screen w-[264px] lg:w-[248px] shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col pt-safe pb-safe transition-transform duration-150 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <ArchiviumLogo size="sm" />
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="lg:hidden min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            aria-label="Menü schließen"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 min-h-0 p-3 space-y-1 overflow-y-auto" aria-label="Hauptnavigation">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeNav === item.key;
            const unreadDocCount = documents.reduce((acc, d) => acc + (d.is_read ? 0 : 1), 0);
            const countText =
              item.key === 'documents' && unreadDocCount > 0
                ? String(unreadDocCount)
                : item.key === 'duplicates' && exactDuplicateCount > 0
                  ? String(exactDuplicateCount)
                  : item.key === 'jobs' && activeJobCount > 0
                    ? String(activeJobCount)
                    : item.key === 'trash' && trashDocuments.length > 0
                      ? String(trashDocuments.length)
                      : null;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setActiveNav(item.key);
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {countText && (
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      item.key === 'documents'
                        ? 'text-teal-700 dark:text-teal-400 font-semibold'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                    title={item.key === 'documents' ? `${unreadDocCount} ungelesene Dokumente` : undefined}
                  >
                    {countText}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Signed-in user footer + Benutzereinstellungen icon (always fixed bottom-left) */}
        <div className="p-3 border-t border-slate-200 dark:border-slate-800 shrink-0 bg-white dark:bg-slate-900 space-y-2.5">
          <PWAInstallButton variant="sidebar" />
          <div className="px-1.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                  {user.display_name}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  @{user.username}
                  {user.group_names && user.group_names.length > 0
                    ? ` · ${user.group_names.join(', ')}`
                    : user.email
                      ? ` · ${user.email}`
                      : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveNav('account');
                  setMobileNavOpen(false);
                }}
                title="Benutzereinstellungen"
                aria-label="Benutzereinstellungen"
                className={`p-2 rounded-lg transition-colors shrink-0 cursor-pointer ${
                  activeNav === 'account'
                    ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
            <div
              className="grid grid-cols-3 gap-0.5 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800"
              role="group"
              aria-label="Darstellungsmodus"
            >
              {(
                [
                  { mode: 'auto', label: 'Auto', title: 'Automatisch nach Systemeinstellung', Icon: Monitor },
                  { mode: 'light', label: 'Hell', title: 'Heller Modus', Icon: Sun },
                  { mode: 'dark', label: 'Dunkel', title: 'Dunkler Modus', Icon: Moon },
                ] as const
              ).map(({ mode, label, title, Icon }) => {
                const active = themeMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    title={title}
                    aria-pressed={active}
                    onClick={() => setThemeMode(mode)}
                    className={`py-1.5 px-1.5 text-[11px] font-medium rounded-md transition-colors flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="w-full px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:text-red-700 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>Abmelden</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Workspace Top Bar (Breadcrumb + Primary CTA) */}
        <header className="pt-safe bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 sticky top-0 z-30">
          <div className="h-14 px-4 sm:px-6 flex items-center justify-between gap-3 sm:gap-6">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="lg:hidden min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                aria-label="Navigation öffnen"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2 text-sm truncate">
                <span className="text-slate-400 dark:text-slate-500 hidden sm:inline">Archivium</span>
                <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">/</span>
                <h1 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {activeNavLabel}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <div className="hidden sm:flex">
                <PWAInstallButton variant="header" />
              </div>
              {canWriteDocs && (
                <>
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    className="min-h-[40px] px-3 py-2 text-xs font-medium text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900/50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    title="Papierdokument mit Kamera scannen & automatisch zuschneiden"
                  >
                    <ScanLine className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span>Scannen</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingScan(null);
                      setUploadOpen(true);
                    }}
                    className="min-h-[40px] px-3 sm:px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FileUp className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="sm:hidden">Upload</span>
                    <span className="hidden sm:inline">Dokument hochladen</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </header>

        <PullToRefresh
          onRefresh={handlePullRefresh}
          disabled={
            mobileNavOpen ||
            uploadOpen ||
            scannerOpen ||
            selectedDocumentId !== null ||
            taxonomyModalTab !== null
          }
        >
        <main className="flex-1 p-4 sm:p-6 pb-24 md:pb-6 max-w-[1440px] w-full mx-auto">
          {activeNav === 'dashboard' && (canReadDocs || canReadCalendar) && (
            <DashboardView
              currentUser={user}
              documents={documents}
              calendarEvents={calendarEvents}
              jobs={jobs}
              trashCount={trashDocuments.length}
              loading={dataLoading && documents.length === 0}
              canReadDocs={canReadDocs}
              canWriteDocs={canWriteDocs}
              canReadCalendar={canReadCalendar}
              canReadTrash={canReadDocs || canDeleteDocs}
              canReadJobs={canReadJobs}
              onSelectDocument={handleOpenDocument}
              onOpenUpload={() => setUploadOpen(true)}
              onNavigate={(tab) => setActiveNav(tab)}
            />
          )}

          {activeNav === 'documents' && canReadDocs && (
            <DocumentsView
              documents={documents}
              correspondents={correspondents}
              documentTypes={documentTypes}
              tags={tags}
              loading={dataLoading && documents.length === 0}
              canWrite={canWriteDocs}
              onSelectDocument={handleOpenDocument}
              onToggleDocumentRead={(id, read) => void handleSetDocumentRead(id, read)}
              onMarkAllRead={(ids) => void handleMarkAllRead(ids)}
              onDeleteDocument={handleDeleteDocument}
              onOpenUpload={() => setUploadOpen(true)}
              onOpenTaxonomyManager={(tab) => setTaxonomyModalTab(tab)}
            />
          )}

          {activeNav === 'search' && canReadDocs && (
            <SemanticSearchView
              aiEnabled={aiEnabled}
              onSelectDocument={handleOpenDocument}
            />
          )}

          {activeNav === 'calendar' && canReadCalendar && (
            <CalendarView
              events={calendarEvents}
              documents={documents}
              calendarCategories={calendarCategories}
              canWrite={canWriteCalendar}
              onRefresh={() => void loadWorkspaceData()}
              onSelectDocument={handleOpenDocument}
              onOpenCategoryManager={() => setTaxonomyModalTab('calendar_categories')}
            />
          )}

          {activeNav === 'mail' && canAccessMail && (
            <MailAccountsView
              currentUser={user}
              users={users}
              tags={tags}
              canSelfConfigure={canSelfConfigureMail}
              isMailAdmin={canManageSettings}
              aiEnabled={aiEnabled}
              onSelectDocument={handleOpenDocument}
              onWorkspaceRefresh={() => void loadWorkspaceData()}
            />
          )}

          {activeNav === 'jobs' && canReadJobs && (
            <JobsView
              jobs={jobs}
              onRefresh={() => void loadWorkspaceData()}
              onSelectDocument={handleOpenDocument}
            />
          )}

          {activeNav === 'duplicates' && canReadDocs && (
            <DuplicatesView
              canDelete={canDeleteDocs}
              canManageAllDocs={canManageAllDocs}
              refreshSignal={duplicatesRefreshSignal}
              onSelectDocument={handleOpenDocument}
              onWorkspaceRefresh={() => void loadWorkspaceData()}
            />
          )}

          {activeNav === 'trash' && (canReadDocs || canDeleteDocs) && (
            <TrashView
              documents={trashDocuments}
              retentionDays={trashRetentionDays}
              totalSizeBytes={trashTotalSizeBytes}
              loading={dataLoading && trashDocuments.length === 0}
              canManageSettings={canManageSettings}
              onRefresh={() => void loadWorkspaceData()}
              onOpenRetentionSettings={() => {
                setSecurityInitialSection('database');
                setActiveNav('security');
              }}
            />
          )}

          {activeNav === 'users' && (canManageUsers || canManageGroups) && (
            <UsersGroupsView
              users={users}
              groups={groups}
              availablePermissions={availablePermissions}
              currentUserId={user.id}
              canManageUsers={canManageUsers}
              canManageGroups={canManageGroups}
              canTransferOwnership={canManageUsers && canAssignDocs}
              canTransferMailAccounts={canManageSettings || canManageAllDocs}
              onRefresh={() => void loadWorkspaceData()}
            />
          )}

          {activeNav === 'security' && (canManageSettings || canManageAi) && (
            <SecuritySystemView
              groups={groups}
              users={users}
              canManageAi={canManageAi}
              canManageSettings={canManageSettings}
              canManageDocuments={canManageAllDocs}
              systemSettings={systemSettings}
              initialSection={securityInitialSection}
              onConsumeInitialSection={() => setSecurityInitialSection(null)}
              onRefreshAll={() => void loadWorkspaceData()}
            />
          )}

          {activeNav === 'account' && (
            <UserSettingsView
              user={user}
              maxUploadMb={maxUploadMb}
              onRefreshAll={() => void loadWorkspaceData()}
            />
          )}
        </main>
        </PullToRefresh>

        {/* Mobile Bottom Tab Bar (Thumb-Zone Navigation for iPhone & Android) */}
        <nav
          aria-label="Schnellnavigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe"
        >
          <div className="flex items-stretch justify-around h-14 px-1">
            {visibleNavItems.slice(0, 4).map((item) => {
              const Icon = item.icon;
              const isActive = activeNav === item.key;
              const shortLabel =
                item.key === 'dashboard'
                  ? 'Dashboard'
                  : item.key === 'documents'
                    ? 'Dokumente'
                    : item.key === 'search'
                      ? 'Suche'
                      : item.key === 'calendar'
                        ? 'Kalender'
                        : item.key === 'mail'
                          ? 'E-Mail'
                          : item.key === 'jobs'
                            ? 'Aufgaben'
                            : item.label;
              const unreadCount = documents.reduce((acc, d) => acc + (d.is_read ? 0 : 1), 0);
              const count =
                item.key === 'documents'
                  ? unreadCount
                  : item.key === 'jobs'
                    ? activeJobCount
                    : 0;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setActiveNav(item.key);
                    setMobileNavOpen(false);
                  }}
                  className={`flex-1 min-h-[44px] flex flex-col items-center justify-center gap-0.5 px-1 transition-colors cursor-pointer ${
                    isActive
                      ? 'text-teal-700 dark:text-teal-400'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <span className="relative flex items-center justify-center">
                    <Icon className="w-5 h-5" />
                    {count > 0 && (
                      <span
                        className={`absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full text-white font-mono text-[10px] leading-4 tabular-nums text-center ${
                          item.key === 'documents' ? 'bg-teal-700' : 'bg-amber-600'
                        }`}
                      >
                        {count > 99 ? '99+' : count}
                      </span>
                    )}
                  </span>
                  <span className="text-[10px] font-medium whitespace-nowrap truncate max-w-[72px]">
                    {shortLabel}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className={`flex-1 min-h-[44px] flex flex-col items-center justify-center gap-0.5 px-1 transition-colors cursor-pointer ${
                mobileNavOpen ||
                activeNav === 'account' ||
                activeNav === 'duplicates' ||
                activeNav === 'trash' ||
                activeNav === 'users' ||
                activeNav === 'security' ||
                activeNav === 'mail'
                  ? 'text-teal-700 dark:text-teal-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
              aria-label="Alle Bereiche und Einstellungen öffnen"
            >
              <Menu className="w-5 h-5" />
              <span className="text-[10px] font-medium whitespace-nowrap">Menü</span>
            </button>
          </div>
        </nav>
      </div>

      {uploadOpen && canWriteDocs && (
        <UploadModal
          users={users}
          correspondents={correspondents}
          documentTypes={documentTypes}
          tags={tags}
          currentUserId={user.id}
          canAssign={canAssignDocs}
          aiEnabled={aiEnabled}
          maxUploadMb={maxUploadMb}
          initialFile={pendingScan?.file ?? null}
          initialTitle={pendingScan?.suggestedTitle ?? null}
          initialPageCount={pendingScan?.pageCount ?? null}
          initialScanBlobs={pendingScan?.pageBlobs ?? null}
          onClose={() => {
            setUploadOpen(false);
            setPendingScan(null);
          }}
          onUploaded={() => {
            setPendingScan(null);
            void loadWorkspaceData();
          }}
          onTaxonomyChanged={() => void loadWorkspaceData()}
        />
      )}

      {scannerOpen && canWriteDocs && (
        <DocumentScannerModal
          aiEnabled={aiEnabled}
          onClose={() => setScannerOpen(false)}
          onComplete={({ file, suggestedTitle, pageCount, pageBlobs }) => {
            setScannerOpen(false);
            setPendingScan({ file, suggestedTitle, pageCount, pageBlobs });
            setUploadOpen(true);
          }}
        />
      )}

      {selectedDocumentId !== null && (
        <DocumentDetailModal
          documentId={selectedDocumentId}
          isRead={documents.find((d) => d.id === selectedDocumentId)?.is_read}
          users={users}
          groups={groups}
          correspondents={correspondents}
          documentTypes={documentTypes}
          tags={tags}
          canWrite={canWriteDocs}
          canDelete={canDeleteDocs}
          canAssign={canAssignDocs}
          aiEnabled={aiEnabled}
          onClose={() => setSelectedDocumentId(null)}
          onUpdated={() => void loadWorkspaceData()}
          onToggleRead={handleSetDocumentRead}
          onOpenTaxonomyManager={(tab) => setTaxonomyModalTab(tab)}
        />
      )}

      {taxonomyModalTab !== null && (canWriteDocs || canWriteCalendar) && (
        <TaxonomyManagerModal
          initialTab={taxonomyModalTab}
          correspondents={correspondents}
          documentTypes={documentTypes}
          tags={tags}
          calendarCategories={calendarCategories}
          canWriteDocs={canWriteDocs}
          canWriteCalendar={canWriteCalendar}
          aiEnabled={aiEnabled}
          onClose={() => setTaxonomyModalTab(null)}
          onChanged={() => loadWorkspaceData()}
        />
      )}
      <OfflineIndicator />
    </div>
  );
}
