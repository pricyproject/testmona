// Issue-tracker Integrations tab, extracted from the SettingsPage monolith and
// rebuilt on the shared settings primitives.
import { useRef, useState } from 'react';
import { Link as LinkIcon, Plus, FolderTree, Loader2, RefreshCw, Edit, Trash2, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { IssueTrackerIntegration } from '@/lib/defectManagementAPI';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { useAppName } from '@/hooks/useAppName';
import { getApiErrorMessage } from '@/lib/api';
import { parsePositiveQueryNumber } from '@/lib/urlState';
import { cn } from '@/lib/utils';
import { SettingsSection, SettingsEmptyState } from '../components/SettingsPrimitives';
import {
  useIntegrations, IntegrationForm, emptyIntegrationForm,
  syncStatusBadgeClass, syncStatusLabel, validateIntegrationForm, trackerPlaceholders,
} from '../hooks/useIntegrations';

const TRACKER_TYPES: Array<{ value: string; label: string }> = [
  { value: 'jira', label: 'Jira' },
  { value: 'github', label: 'GitHub' },
  { value: 'gitlab', label: 'GitLab' },
  { value: 'azure-devops', label: 'Azure DevOps' },
  { value: 'linear', label: 'Linear' },
  { value: 'asana', label: 'Asana' },
];

export function IntegrationsTab({ projectId }: { projectId?: number }) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateFormat();
  const { appName } = useAppName();
  const data = useIntegrations(projectId);
  const { canManageProject, permissions } = useProjectPermissions(data.selectedProjectId);
  const permissionsLoading = !permissions;

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<IssueTrackerIntegration | null>(null);
  const [form, setForm] = useState<IntegrationForm>(emptyIntegrationForm());
  const [initialForm, setInitialForm] = useState<IntegrationForm>(emptyIntegrationForm());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [toDelete, setToDelete] = useState<IssueTrackerIntegration | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const apiUrlInputRef = useRef<HTMLInputElement>(null);
  const tokenInputRef = useRef<HTMLInputElement>(null);
  const projectKeyInputRef = useRef<HTMLInputElement>(null);

  const ph = trackerPlaceholders(form.tracker_type, t);

  const isFormDirty = JSON.stringify(form) !== JSON.stringify(initialForm);
  const requestCloseForm = () => {
    if (!isFormDirty || window.confirm(t('discardChangesPrompt'))) setFormOpen(false);
  };

  const openAdd = () => {
    setEditing(null);
    const fresh = emptyIntegrationForm();
    setForm(fresh);
    setInitialForm(fresh);
    setErrors({});
    setTouched({});
    setFormOpen(true);
  };
  const openEdit = (integration: IssueTrackerIntegration) => {
    setEditing(integration);
    const initial: IntegrationForm = {
      name: integration.name,
      tracker_type: integration.tracker_type,
      api_url: integration.api_url,
      api_token: '',
      username: integration.username || '',
      project_key: integration.project_key || '',
      sync_direction: integration.sync_direction,
      is_active: integration.is_active,
    };
    setForm(initial);
    setInitialForm(initial);
    setErrors({});
    setTouched({});
    setFormOpen(true);
  };

  const updateField = (field: keyof IntegrationForm, value: string | boolean) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => (prev[field as string] ? { ...prev, [field as string]: '' } : prev));
  };

  const validateOrFocus = (): boolean => {
    setTouched({ name: true, api_url: true, api_token: true, project_key: true });
    const validation = validateIntegrationForm(form, editing !== null, t);
    if (Object.keys(validation).length === 0) return true;
    setErrors(validation);
    const firstInvalid = validation.name ? nameInputRef.current
      : validation.api_url ? apiUrlInputRef.current
      : validation.api_token ? tokenInputRef.current
      : projectKeyInputRef.current;
    firstInvalid?.focus();
    return false;
  };

  const submit = async () => {
    if (!validateOrFocus()) return;
    setSaving(true);
    const ok = await data.saveIntegration(form, editing);
    setSaving(false);
    if (ok) setFormOpen(false);
  };

  const testDraft = async () => {
    if (!validateOrFocus()) return;
    await data.testDraftConnection(form, editing);
  };

  const fieldError = (field: string) => (touched[field] && errors[field] ? errors[field] : '');

  return (
    <div className="space-y-6">
      <SettingsSection
        icon={LinkIcon}
        tone="blue"
        title={t('issueTrackerIntegrationsTitle')}
        action={
          <Button onClick={openAdd} disabled={!data.selectedProjectId || !canManageProject}>
            <Plus className="mr-2 h-4 w-4 rtl:ml-2 rtl:mr-0" />{t('addIntegration')}
          </Button>
        }
        contentClassName="space-y-6"
      >
        <div className="space-y-2">
          <Label htmlFor="integration-project">{t('selectProject')}</Label>
          <Select
            value={data.selectedProjectId?.toString() ?? 'none'}
            onValueChange={(value) => data.setSelectedProjectId(parsePositiveQueryNumber(value) ?? null)}
            disabled={data.projectsQuery.isPending || data.projects.length === 0}
          >
            <SelectTrigger id="integration-project">
              {data.projectsQuery.isPending ? (
                <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />{t('loadingProjects')}</span>
              ) : data.projects.length === 0 ? (
                <span>{t('noProjectsAvailable')}</span>
              ) : (
                <SelectValue placeholder={t('selectProject')} />
              )}
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t('noProjectSelected')}</SelectItem>
              {data.projects.map((project) => (
                <SelectItem key={project.id} value={project.id.toString()}>{project.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {data.projectsQuery.isError ? (
          <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span role="alert">{getApiErrorMessage(data.projectsQuery.error, t('failedToLoadProjects'))}</span>
            <Button variant="outline" size="sm" onClick={() => void data.projectsQuery.refetch()} disabled={data.projectsQuery.isFetching}>
              {t('retry')}
            </Button>
          </div>
        ) : data.projectsQuery.isPending ? null : data.projects.length === 0 ? (
          <SettingsEmptyState icon={FolderTree} title={t('noProjectsAvailable')} />
        ) : !data.selectedProjectId ? (
          <SettingsEmptyState icon={FolderTree} title={t('selectProjectToViewIntegrations')} />
        ) : data.integrationsQuery.isPending ? (
          <div role="status" className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
            <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" />
            {t('loading')}
          </div>
        ) : data.integrationsQuery.isError ? (
          <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span role="alert">{getApiErrorMessage(data.integrationsQuery.error, t('failedToLoadIntegrations'))}</span>
            <Button variant="outline" size="sm" onClick={() => void data.integrationsQuery.refetch()} disabled={data.integrationsQuery.isFetching}>
              {t('retry')}
            </Button>
          </div>
        ) : data.integrations.length === 0 ? (
          <SettingsEmptyState icon={LinkIcon} title={t('noIntegrationsTitle')} description={t('noIntegrationsDesc')} action={<Button onClick={openAdd} disabled={!canManageProject}><Plus className="mr-2 h-4 w-4 rtl:ml-2 rtl:mr-0" />{t('addIntegration')}</Button>} />
        ) : (
          <div className="space-y-3">
            {data.integrations.map((integration) => (
              <div key={integration.id} className="flex items-start justify-between gap-4 rounded-lg border border-border/60 bg-card p-4">
                <div className="min-w-0 flex-1">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <h4 className="font-semibold text-foreground break-words">{integration.name}</h4>
                    {!integration.is_active && <Badge variant="outline" className="text-xs">{t('inactive')}</Badge>}
                    <Badge variant="outline">{TRACKER_TYPES.find((tr) => tr.value === integration.tracker_type)?.label ?? integration.tracker_type}</Badge>
                    {integration.project_key && <Badge variant="outline" className="break-all">{integration.project_key}</Badge>}
                    <Badge className={cn('border-transparent', syncStatusBadgeClass(integration.sync_status))}>{syncStatusLabel(integration.sync_status, t)}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground break-all">{integration.api_url}</p>
                  <p className="text-xs text-muted-foreground">{t('syncDirection')}: {integration.sync_direction === 'import' ? t('importOnly', { appName }) : integration.sync_direction === 'export' ? t('exportOnly', { appName }) : t('bidirectional')}</p>
                  {integration.last_sync && (
                    <p className="text-xs text-muted-foreground">{t('lastSync')}: {formatDateTime(integration.last_sync)}</p>
                  )}
                  {integration.sync_error && (
                    <p className="mt-1 flex items-start gap-1 text-xs text-destructive break-words">
                      <AlertCircle className="h-3 w-3 shrink-0 mt-0.5" /><span>{integration.sync_error}</span>
                    </p>
                  )}
                </div>
                {(canManageProject || permissionsLoading) && (
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" variant="outline" aria-label={t('testConnection')} title={t('testConnection')} aria-busy={data.testingIds.has(integration.id)} onClick={() => data.testConnection(integration.id)} disabled={data.testingIds.has(integration.id) || !canManageProject}>
                      {data.testingIds.has(integration.id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    </Button>
                    <Button size="sm" variant="outline" aria-label={t('editIntegration')} title={t('editIntegration')} disabled={!canManageProject} onClick={() => openEdit(integration)}><Edit className="h-4 w-4" /></Button>
                    <Button size="sm" variant="outline" aria-label={t('confirmDeleteIntegration')} title={t('confirmDeleteIntegration')} disabled={!canManageProject} onClick={() => setToDelete(integration)} className="text-destructive hover:text-destructive">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </SettingsSection>

      <AlertDialog open={!!toDelete} onOpenChange={(open) => { if (!open && !deleting) setToDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('confirmDeleteIntegration')}</AlertDialogTitle>
            <AlertDialogDescription>{t('confirmDeleteIntegrationDesc', { name: toDelete?.name || '' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={async () => {
                const target = toDelete;
                if (!target) return;
                setDeleting(true);
                const ok = await data.deleteIntegration(target);
                setDeleting(false);
                if (ok) setToDelete(null);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting && <Loader2 className="mr-2 h-4 w-4 animate-spin rtl:ml-2 rtl:mr-0" />}
              {t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={formOpen} onOpenChange={(open) => { if (open) setFormOpen(true); else requestCloseForm(); }}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-[700px]">
          <DialogHeader>
            <DialogTitle>{editing ? t('editIntegration') : t('addIntegrationTitle')}</DialogTitle>
            <DialogDescription>{editing ? t('updateIntegrationConfiguration') : t('configureNewIntegration')}</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="i-name">{t('integrationNameLabel')} *</Label>
                <Input
                  id="i-name" ref={nameInputRef} placeholder={ph.name} value={form.name} required aria-required="true"
                  onChange={(e) => updateField('name', e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, name: true }))}
                  aria-invalid={Boolean(fieldError('name'))}
                  aria-describedby={fieldError('name') ? 'i-name-error' : undefined}
                />
                {fieldError('name') && <p id="i-name-error" className="text-xs text-destructive">{fieldError('name')}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="i-tracker">{t('trackerType')} *</Label>
                <Select value={form.tracker_type} onValueChange={(value) => {
                  // Tracker-specific fields from the previous tracker are stale.
                  setForm((prev) => ({ ...prev, tracker_type: value, api_url: '', project_key: '', username: '' }));
                  setErrors((prev) => ({ ...prev, project_key: '', api_url: '' }));
                }}>
                  <SelectTrigger id="i-tracker"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {TRACKER_TYPES.map((tr) => <SelectItem key={tr.value} value={tr.value}>{tr.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="i-url">{t('apiUrlLabel')} *</Label>
              <Input
                id="i-url" ref={apiUrlInputRef} placeholder={ph.apiUrl} value={form.api_url} required aria-required="true"
                onChange={(e) => updateField('api_url', e.target.value)}
                onBlur={() => setTouched((prev) => ({ ...prev, api_url: true }))}
                aria-invalid={Boolean(fieldError('api_url'))}
                aria-describedby={fieldError('api_url') ? 'i-url-error' : undefined}
              />
              {fieldError('api_url') && <p id="i-url-error" className="text-xs text-destructive">{fieldError('api_url')}</p>}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="i-username">{t('usernameEmail')}</Label>
                <Input id="i-username" placeholder={t('usernameEmailPlaceholder')} value={form.username} onChange={(e) => updateField('username', e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="i-token">{t('apiTokenLabel')} {!editing ? '*' : ''}</Label>
                <Input
                  id="i-token" ref={tokenInputRef} type="password" autoComplete="off"
                  placeholder={editing ? t('apiTokenLeaveBlank') : t('apiTokenPlaceholder')}
                  value={form.api_token}
                  required={!editing}
                  aria-required={!editing}
                  onChange={(e) => updateField('api_token', e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, api_token: true }))}
                  aria-invalid={Boolean(fieldError('api_token'))}
                  aria-describedby={fieldError('api_token') ? 'i-token-error' : 'i-token-hint'}
                />
                {fieldError('api_token') && <p id="i-token-error" className="text-xs text-destructive">{fieldError('api_token')}</p>}
                <p id="i-token-hint" className="text-xs text-muted-foreground">{t('tokenEncryptedSecurely')}</p>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="i-key">{ph.projectKeyLabel} *</Label>
              <Input
                id="i-key" ref={projectKeyInputRef} placeholder={ph.projectKey} value={form.project_key} required aria-required="true"
                onChange={(e) => updateField('project_key', e.target.value)}
                onBlur={() => setTouched((prev) => ({ ...prev, project_key: true }))}
                aria-invalid={Boolean(fieldError('project_key'))}
                aria-describedby={fieldError('project_key') ? 'i-key-error' : 'i-key-hint'}
              />
              {fieldError('project_key') && <p id="i-key-error" className="text-xs text-destructive">{fieldError('project_key')}</p>}
              <p id="i-key-hint" className="text-xs text-muted-foreground">{ph.projectKeyDesc}</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="i-direction">{t('syncDirection')}</Label>
              <Select value={form.sync_direction} onValueChange={(value) => updateField('sync_direction', value)}>
                <SelectTrigger id="i-direction"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="import">{t('importOnly', { appName })}</SelectItem>
                  <SelectItem value="export">{t('exportOnly', { appName })}</SelectItem>
                  <SelectItem value="bidirectional">{t('bidirectional')}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-3">
              <Switch id="i-active" checked={form.is_active} onCheckedChange={(c) => updateField('is_active', c)} />
              <Label htmlFor="i-active" className="cursor-pointer">{t('enableThisIntegration')}</Label>
            </div>

            {editing && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">
                <AlertCircle className="mr-2 inline h-4 w-4 rtl:ml-2 rtl:mr-0" />{t('leaveApiTokenBlank')}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => void testDraft()} disabled={saving || data.testingDraft}>
              {data.testingDraft && <Loader2 className="mr-2 h-4 w-4 animate-spin rtl:ml-2 rtl:mr-0" />}
              {t('testConnection')}
            </Button>
            <Button type="button" variant="outline" onClick={requestCloseForm} disabled={saving}>{t('cancel')}</Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin rtl:ml-2 rtl:mr-0" />}
              {editing ? t('updateIntegration') : t('createIntegration')}
            </Button>
          </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default IntegrationsTab;
