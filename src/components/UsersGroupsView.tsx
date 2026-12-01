import React, { useEffect, useState } from 'react';
import { Pencil, Plus, Save, Trash2, Users, X } from 'lucide-react';
import { apiRequest, formatDateTimeDe } from '../lib/api';
import {
  PERMISSION_LABELS,
  type DirectoryUser,
  type UserGroup,
} from '../types';

interface UsersGroupsViewProps {
  users: DirectoryUser[];
  groups: UserGroup[];
  availablePermissions: string[];
  currentUserId: number;
  canManageUsers: boolean;
  canManageGroups: boolean;
  onRefresh: () => void;
}

export function UsersGroupsView({
  users,
  groups,
  availablePermissions,
  currentUserId,
  canManageUsers,
  canManageGroups,
  onRefresh,
}: UsersGroupsViewProps) {
  const [subTab, setSubTab] = useState<'users' | 'groups'>(() =>
    canManageUsers ? 'users' : 'groups'
  );
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (subTab === 'users' && !canManageUsers && canManageGroups) {
      setSubTab('groups');
    } else if (subTab === 'groups' && !canManageGroups && canManageUsers) {
      setSubTab('users');
    }
  }, [subTab, canManageUsers, canManageGroups]);

  // Create user form
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [selectedGroupIds, setSelectedGroupIds] = useState<number[]>([]);
  const [selectedUserPerms, setSelectedUserPerms] = useState<string[]>([]);

  // Inline edit user state
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [editUsername, setEditUsername] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editUserGroupIds, setEditUserGroupIds] = useState<number[]>([]);
  const [editUserPerms, setEditUserPerms] = useState<string[]>([]);
  const [savingUser, setSavingUser] = useState(false);

  // Create group form
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [groupPerms, setGroupPerms] = useState<string[]>(['documents.read', 'calendar.read']);
  const [groupMemberIds, setGroupMemberIds] = useState<number[]>([]);

  // Inline edit group state
  const [editingGroupId, setEditingGroupId] = useState<number | null>(null);
  const [editGroupName, setEditGroupName] = useState('');
  const [editGroupDesc, setEditGroupDesc] = useState('');
  const [editGroupPerms, setEditGroupPerms] = useState<string[]>([]);
  const [editGroupMemberIds, setEditGroupMemberIds] = useState<number[]>([]);
  const [savingGroup, setSavingGroup] = useState(false);

  function inheritedPermissionsFromGroups(groupIds: number[]): Set<string> {
    const inherited = new Set<string>();
    for (const g of groups) {
      if (groupIds.includes(g.id)) {
        for (const p of g.permissions) inherited.add(p);
      }
    }
    return inherited;
  }

  function startEditUser(u: DirectoryUser) {
    setError(null);
    setFeedback(null);
    setEditingUserId(u.id);
    setEditUsername(u.username);
    setEditDisplayName(u.display_name);
    setEditEmail(u.email || '');
    setEditPassword('');
    setEditUserGroupIds([...u.group_ids]);
    setEditUserPerms([...(u.permissions || [])]);
  }

  function cancelEditUser() {
    setEditingUserId(null);
    setEditPassword('');
  }

  async function handleSaveEditUser(e: React.FormEvent) {
    e.preventDefault();
    if (editingUserId === null) return;
    setError(null);
    setFeedback(null);
    setSavingUser(true);
    try {
      const payload: Record<string, unknown> = {
        username: editUsername.trim(),
        displayName: editDisplayName.trim(),
        email: editEmail.trim() || null,
        groupIds: editUserGroupIds,
        permissions: editUserPerms,
      };
      if (editPassword.trim().length > 0) {
        payload.password = editPassword;
      }
      await apiRequest(`/api/v1/users/${editingUserId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditingUserId(null);
      setEditPassword('');
      setFeedback('Benutzerkonto und Berechtigungen wurden gespeichert.');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Benutzer konnte nicht aktualisiert werden.');
    } finally {
      setSavingUser(false);
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/v1/users', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          email: email.trim() || null,
          displayName: displayName.trim(),
          password,
          groupIds: selectedGroupIds,
          permissions: selectedUserPerms,
        }),
      });
      setUsername('');
      setEmail('');
      setDisplayName('');
      setPassword('');
      setSelectedGroupIds([]);
      setSelectedUserPerms([]);
      setFeedback('Benutzerkonto erfolgreich angelegt.');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Benutzer konnte nicht angelegt werden.');
    }
  }

  async function handleToggleActive(user: DirectoryUser) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/users/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !user.is_active }),
      });
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Status konnte nicht geändert werden.');
    }
  }

  async function handleDeleteUser(userId: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/users/${userId}`, { method: 'DELETE' });
      if (editingUserId === userId) setEditingUserId(null);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Benutzer konnte nicht gelöscht werden.');
    }
  }

  function startEditGroup(g: UserGroup) {
    setError(null);
    setFeedback(null);
    setEditingGroupId(g.id);
    setEditGroupName(g.name);
    setEditGroupDesc(g.description || '');
    setEditGroupPerms([...g.permissions]);
    setEditGroupMemberIds([...g.member_ids]);
  }

  async function handleSaveEditGroup(e: React.FormEvent) {
    e.preventDefault();
    if (editingGroupId === null) return;
    setError(null);
    setFeedback(null);
    setSavingGroup(true);
    try {
      await apiRequest(`/api/v1/groups/${editingGroupId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editGroupName.trim(),
          description: editGroupDesc.trim(),
          permissions: editGroupPerms,
          memberIds: editGroupMemberIds,
        }),
      });
      setEditingGroupId(null);
      setFeedback('Gruppe erfolgreich aktualisiert.');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Gruppe konnte nicht aktualisiert werden.');
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleCreateGroup(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/v1/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: groupName.trim(),
          description: groupDesc.trim(),
          permissions: groupPerms,
          memberIds: groupMemberIds,
        }),
      });
      setGroupName('');
      setGroupDesc('');
      setGroupPerms(['documents.read', 'calendar.read']);
      setGroupMemberIds([]);
      setFeedback('Gruppe erfolgreich erstellt.');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Gruppe konnte nicht erstellt werden.');
    }
  }

  async function handleDeleteGroup(groupId: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/groups/${groupId}`, { method: 'DELETE' });
      if (editingGroupId === groupId) setEditingGroupId(null);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Gruppe konnte nicht gelöscht werden.');
    }
  }

  function toggleList<T>(list: T[], val: T, setter: (next: T[]) => void) {
    setter(list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);
  }

  const createInheritedPerms = inheritedPermissionsFromGroups(selectedGroupIds);
  const editInheritedPerms = inheritedPermissionsFromGroups(editUserGroupIds);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {canManageUsers && (
            <button
              type="button"
              onClick={() => setSubTab('users')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === 'users'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Benutzer &amp; Einzelberechtigungen ({users.length})
            </button>
          )}
          {canManageGroups && (
            <button
              type="button"
              onClick={() => setSubTab('groups')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === 'groups'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Gruppen &amp; Rechte ({groups.length})
            </button>
          )}
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Zugriffsrechte ergeben sich ausschließlich aus Gruppenzugehörigkeiten und Einzelberechtigungen.
        </p>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {feedback && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-800 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {subTab === 'users' && canManageUsers ? (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-medium">Benutzer</th>
                    <th className="py-3 px-4 font-medium">Gruppen</th>
                    <th className="py-3 px-4 font-medium">Berechtigungen</th>
                    <th className="py-3 px-4 font-medium">2FA</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium">Letzter Login</th>
                    <th className="py-3 px-4 font-medium text-right">Aktionen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {users.map((u) => {
                    const userGroups = groups
                      .filter((g) => u.group_ids.includes(g.id))
                      .map((g) => g.name);
                    const directCount = u.permissions?.length ?? 0;
                    const effectiveList = u.effective_permissions ?? u.permissions ?? [];
                    const isEditing = editingUserId === u.id;
                    return (
                      <tr
                        key={u.id}
                        className={isEditing ? 'bg-teal-50/40 dark:bg-teal-950/20' : undefined}
                      >
                        <td className="py-3 px-4">
                          <p className="font-medium text-slate-900 dark:text-slate-100 text-sm">
                            {u.display_name}
                          </p>
                          <p className="text-slate-500 font-mono">
                            @{u.username}
                            {u.email ? (
                              <span className="font-sans text-slate-400 dark:text-slate-500">
                                {' '}
                                · {u.email}
                              </span>
                            ) : null}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                          {userGroups.length > 0 ? userGroups.join(', ') : 'Keine Gruppe'}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                          <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                            {effectiveList.length}
                          </span>{' '}
                          aktiv
                          {directCount > 0 ? (
                            <span className="text-slate-500"> ({directCount} direkt)</span>
                          ) : null}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={
                              u.totp_enabled
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : 'text-slate-500'
                            }
                          >
                            {u.totp_enabled ? 'Aktiv (TOTP)' : 'Aus'}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={
                              u.is_active
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : 'text-red-700 dark:text-red-400 font-medium'
                            }
                          >
                            {u.is_active ? 'Aktiv' : 'Gesperrt'}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {formatDateTimeDe(u.last_login_at)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-3">
                          {canManageUsers && (
                            <button
                              type="button"
                              onClick={() => (isEditing ? cancelEditUser() : startEditUser(u))}
                              className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              {isEditing ? 'Abbrechen' : 'Bearbeiten'}
                            </button>
                          )}
                          {canManageUsers && u.id !== currentUserId && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleToggleActive(u)}
                                className="text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                              >
                                {u.is_active ? 'Sperren' : 'Aktivieren'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteUser(u.id)}
                                className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                              >
                                Löschen
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Inline User Editor */}
          {canManageUsers && editingUserId !== null && (
            <form
              onSubmit={handleSaveEditUser}
              className="bg-white dark:bg-slate-900 border-2 border-teal-700/40 dark:border-teal-500/40 rounded-xl p-6 space-y-5"
            >
              <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Benutzer bearbeiten: @{editUsername}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Passen Sie Stammdaten, Gruppenzuordnung und direkte Einzelberechtigungen an.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={cancelEditUser}
                  className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
                  aria-label="Bearbeitung schließen"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Benutzername
                  </label>
                  <input
                    type="text"
                    required
                    value={editUsername}
                    onChange={(e) => setEditUsername(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Anzeigename
                  </label>
                  <input
                    type="text"
                    required
                    value={editDisplayName}
                    onChange={(e) => setEditDisplayName(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    E-Mail (optional)
                  </label>
                  <input
                    type="email"
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Neues Passwort (optional)
                  </label>
                  <input
                    type="password"
                    minLength={8}
                    value={editPassword}
                    onChange={(e) => setEditPassword(e.target.value)}
                    placeholder="Leer = unverändert"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
                <div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Gruppenzuordnung
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {groups.map((g) => (
                      <label
                        key={g.id}
                        className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 px-2.5 py-1.5 border border-slate-200 dark:border-slate-800 rounded-lg cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={editUserGroupIds.includes(g.id)}
                          onChange={() =>
                            toggleList(editUserGroupIds, g.id, setEditUserGroupIds)
                          }
                          className="rounded text-teal-700"
                        />
                        {g.name}
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Direkte Einzelberechtigungen
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {availablePermissions.map((perm) => {
                      const viaGroup = editInheritedPerms.has(perm);
                      return (
                        <label
                          key={perm}
                          className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={editUserPerms.includes(perm)}
                            onChange={() =>
                              toggleList(editUserPerms, perm, setEditUserPerms)
                            }
                            className="rounded text-teal-700"
                          />
                          <span className="truncate">
                            {PERMISSION_LABELS[perm] || perm}
                            {viaGroup && (
                              <span className="text-teal-700 dark:text-teal-400"> (Gruppe)</span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={cancelEditUser}
                  className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Abbrechen
                </button>
                <button
                  type="submit"
                  disabled={savingUser}
                  className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {savingUser ? 'Speichert…' : 'Änderungen speichern'}
                </button>
              </div>
            </form>
          )}

          {canManageUsers && (
            <form
              onSubmit={handleCreateUser}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
            >
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Neues Benutzerkonto anlegen
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Benutzername
                  </label>
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="anna.schmidt"
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Anzeigename
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Anna Schmidt"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    E-Mail (optional)
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Optional — anna@firma.de"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Startpasswort (min. 8 Zeichen)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
                <div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Gruppenzuordnung
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {groups.map((g) => (
                      <label
                        key={g.id}
                        className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 px-2.5 py-1.5 border border-slate-200 dark:border-slate-800 rounded-lg cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedGroupIds.includes(g.id)}
                          onChange={() => toggleList(selectedGroupIds, g.id, setSelectedGroupIds)}
                          className="rounded text-teal-700"
                        />
                        {g.name}
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Einzelberechtigungen
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {availablePermissions.map((perm) => {
                      const viaGroup = createInheritedPerms.has(perm);
                      return (
                        <label
                          key={perm}
                          className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={selectedUserPerms.includes(perm)}
                            onChange={() =>
                              toggleList(selectedUserPerms, perm, setSelectedUserPerms)
                            }
                            className="rounded text-teal-700"
                          />
                          <span className="truncate">
                            {PERMISSION_LABELS[perm] || perm}
                            {viaGroup && (
                              <span className="text-teal-700 dark:text-teal-400"> (Gruppe)</span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Benutzer erstellen
                </button>
              </div>
            </form>
          )}
        </div>
      ) : canManageGroups ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {groups.map((g) => {
              const isEditing = editingGroupId === g.id;
              return (
                <div
                  key={g.id}
                  className={`bg-white dark:bg-slate-900 border rounded-xl p-5 space-y-3 ${
                    isEditing
                      ? 'border-teal-700 dark:border-teal-500'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                        <Users className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                        {g.name}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {g.description || 'Keine Beschreibung'}
                      </p>
                    </div>
                    {canManageGroups && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            isEditing ? setEditingGroupId(null) : startEditGroup(g)
                          }
                          className="text-slate-400 hover:text-teal-700 dark:hover:text-teal-400 p-1 cursor-pointer"
                          aria-label="Gruppe bearbeiten"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteGroup(g.id)}
                          className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 p-1 cursor-pointer"
                          aria-label="Gruppe löschen"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-xs space-y-1.5">
                    <p className="text-slate-500 dark:text-slate-400">
                      Mitglieder ({g.member_ids.length}):{' '}
                      <span className="text-slate-800 dark:text-slate-200">
                        {users
                          .filter((u) => g.member_ids.includes(u.id))
                          .map((u) => `${u.display_name} (@${u.username})`)
                          .join(', ') || 'Keine Mitglieder'}
                      </span>
                    </p>
                    <p className="text-slate-500 dark:text-slate-400">
                      Berechtigungen:{' '}
                      <span className="text-slate-800 dark:text-slate-200">
                        {g.permissions.map((p) => PERMISSION_LABELS[p] || p).join(' · ') || 'Keine'}
                      </span>
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Inline Group Editor */}
          {canManageGroups && editingGroupId !== null && (
            <form
              onSubmit={handleSaveEditGroup}
              className="bg-white dark:bg-slate-900 border-2 border-teal-700/40 dark:border-teal-500/40 rounded-xl p-6 space-y-5"
            >
              <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Gruppe bearbeiten: {editGroupName}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingGroupId(null)}
                  className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
                  aria-label="Gruppenbearbeitung schließen"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Gruppenname
                  </label>
                  <input
                    type="text"
                    required
                    value={editGroupName}
                    onChange={(e) => setEditGroupName(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Beschreibung
                  </label>
                  <input
                    type="text"
                    value={editGroupDesc}
                    onChange={(e) => setEditGroupDesc(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Gruppenberechtigungen
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {availablePermissions.map((perm) => (
                      <label
                        key={perm}
                        className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={editGroupPerms.includes(perm)}
                          onChange={() =>
                            toggleList(editGroupPerms, perm, setEditGroupPerms)
                          }
                          className="rounded text-teal-700"
                        />
                        {PERMISSION_LABELS[perm] || perm}
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Mitglieder
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {users.map((u) => (
                      <label
                        key={u.id}
                        className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 px-2.5 py-1.5 border border-slate-200 dark:border-slate-800 rounded-lg cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={editGroupMemberIds.includes(u.id)}
                          onChange={() =>
                            toggleList(editGroupMemberIds, u.id, setEditGroupMemberIds)
                          }
                          className="rounded text-teal-700"
                        />
                        {u.display_name} (@{u.username})
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingGroupId(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Abbrechen
                </button>
                <button
                  type="submit"
                  disabled={savingGroup}
                  className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {savingGroup ? 'Speichert…' : 'Gruppe speichern'}
                </button>
              </div>
            </form>
          )}

          {canManageGroups && (
            <form
              onSubmit={handleCreateGroup}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
            >
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Neue Benutzergruppe anlegen
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Gruppenname
                  </label>
                  <input
                    type="text"
                    required
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="z.B. Rechtsabteilung"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Beschreibung
                  </label>
                  <input
                    type="text"
                    value={groupDesc}
                    onChange={(e) => setGroupDesc(e.target.value)}
                    placeholder="Zugriff auf Verträge und Fristen"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Gruppenberechtigungen
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {availablePermissions.map((perm) => (
                      <label
                        key={perm}
                        className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={groupPerms.includes(perm)}
                          onChange={() => toggleList(groupPerms, perm, setGroupPerms)}
                          className="rounded text-teal-700"
                        />
                        {PERMISSION_LABELS[perm] || perm}
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Mitglieder hinzufügen
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {users.map((u) => (
                      <label
                        key={u.id}
                        className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 px-2.5 py-1.5 border border-slate-200 dark:border-slate-800 rounded-lg cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={groupMemberIds.includes(u.id)}
                          onChange={() => toggleList(groupMemberIds, u.id, setGroupMemberIds)}
                          className="rounded text-teal-700"
                        />
                        {u.display_name} (@{u.username})
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Gruppe anlegen
                </button>
              </div>
            </form>
          )}
        </div>
      ) : null}
    </div>
  );
}
