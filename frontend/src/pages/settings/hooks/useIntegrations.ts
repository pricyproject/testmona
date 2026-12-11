// Issue-tracker integrations data + mutations for the Integrations tab,
// extracted from the SettingsPage monolith.
//
// Improvements vs. the original inline implementation:
//  - Per-integration "testing" state (the old single boolean disabled every
//    test button at once).
//  - Functional state updates; server is the source of truth after each write.
import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getApiErrorMessage, projectsAPI } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { Project } from '@/stores/projectStore';
import { defectManagementAPI, IssueTrackerIntegration } from '@/lib/defectManagementAPI';
import { useTranslation } from '@/hooks/useTranslation';
import { useToast } from '@/hooks/use-toast';

export interface IntegrationForm {
  name: string;
  tracker_type: string;
  api_url: string;
  api_token: string;
  username: string;
  project_key: string;
  sync_direction: string;
  is_active: boolean;
}

export const emptyIntegrationForm = (): IntegrationForm => ({
  name: '',
  tracker_type: 'jira',
  api_url: '',
  api_token: '',
  username: '',
  project_key: '',
  sync_direction: 'bidirectional',
  is_active: true,
});

export function useIntegrations(preferredProjectId?: number) {
  const { t } = useTranslation();
  const { toast } = useToast();

  const userId = useAuthStore((state) => state.user?.id);
  const queryClient = useQueryClient();
  const [projectChoice, setSelectedProjectId] = useState<number | null | undefined>(undefined);
  const [testingIds, setTestingIds] = useState<Set<number>>(new Set());
  const [testingDraft, setTestingDraft] = useState(false);
  const projectsQuery = useQuery<Project[]>({
    queryKey: ['integrationProjects', userId],
    queryFn: () => projectsAPI.getAllPaged({ includeArchived: false }),
  });
  const requestedProjectId = projectChoice === undefined ? preferredProjectId : projectChoice;
  const projects = projectsQuery.data ?? [];
  const selectedProjectId = projects.find(({ id }) => id === requestedProjectId)?.id ?? null;
  const integrationsQuery = useQuery({
    queryKey: ['issueTrackerIntegrations', userId, selectedProjectId],
    queryFn: ({ signal }) => defectManagementAPI.getIssueTrackerIntegrations(selectedProjectId!, signal),
    enabled: selectedProjectId !== null,
  });

  const success = useCallback((description: string) => toast({ title: t('success'), description }), [toast, t]);
  const error = useCallback(
    (err: unknown, fallback: string) => {
      console.error(fallback, err);
      toast({ title: t('error'), description: getApiErrorMessage(err, fallback), variant: 'destructive' });
    },
    [toast, t],
  );

  const normalizeForm = useCallback((form: IntegrationForm): IntegrationForm => ({
    name: form.name.trim(),
    tracker_type: form.tracker_type.trim().toLowerCase(),
    api_url: form.api_url.trim().replace(/\/+$/, ''),
    api_token: form.api_token.trim(),
    username: form.username.trim(),
    project_key: form.project_key.trim(),
    sync_direction: form.sync_direction,
    is_active: form.is_active,
  }), []);

  const saveIntegration = useCallback(async (
    form: IntegrationForm,
    editing: IssueTrackerIntegration | null,
  ): Promise<boolean> => {
    if (!selectedProjectId) {
      toast({ title: t('error'), description: t('selectProjectToViewIntegrations'), variant: 'destructive' });
      return false;
    }
    const payload = normalizeForm(form);
    try {
      if (editing) {
        await defectManagementAPI.updateIssueTrackerIntegration(selectedProjectId, editing.id, payload);
        success(t('integrationUpdatedSuccessfully'));
      } else {
        await defectManagementAPI.createIssueTrackerIntegration(selectedProjectId, payload);
        success(t('integrationCreatedSuccessfully'));
      }
      await queryClient.invalidateQueries({ queryKey: ['issueTrackerIntegrations', userId, selectedProjectId] });
      return true;
    } catch (err) {
      error(err, t('integrationSaveFailed'));
      return false;
    }
  }, [selectedProjectId, normalizeForm, success, error, t, toast, queryClient, userId]);

  const deleteIntegration = useCallback(async (integration: IssueTrackerIntegration): Promise<boolean> => {
    if (!selectedProjectId) return false;
    try {
      await defectManagementAPI.deleteIssueTrackerIntegration(selectedProjectId, integration.id);
      success(t('integrationDeletedSuccessfully'));
      await queryClient.invalidateQueries({ queryKey: ['issueTrackerIntegrations', userId, selectedProjectId] });
      return true;
    } catch (err) {
      error(err, t('integrationDeleteFailed'));
      return false;
    }
  }, [selectedProjectId, success, error, t, queryClient, userId]);

  const testConnection = useCallback(async (integrationId: number): Promise<void> => {
    if (!selectedProjectId) return;
    setTestingIds((prev) => new Set(prev).add(integrationId));
    try {
      const result = await defectManagementAPI.testIssueTrackerConnection(selectedProjectId, integrationId);
      if (result.success) {
        success(result.message || t('connectionTestPassed'));
      } else {
        toast({ title: t('connectionFailed'), description: result.message || t('connectionTestFailed'), variant: 'destructive' });
      }
      await queryClient.invalidateQueries({ queryKey: ['issueTrackerIntegrations', userId, selectedProjectId] });
    } catch (err) {
      error(err, t('connectionTestFailed'));
    } finally {
      setTestingIds((prev) => {
        const next = new Set(prev);
        next.delete(integrationId);
        return next;
      });
    }
  }, [selectedProjectId, success, error, toast, t, queryClient, userId]);

  const testDraftConnection = useCallback(async (
    form: IntegrationForm,
    editing: IssueTrackerIntegration | null,
  ): Promise<boolean> => {
    if (!selectedProjectId) {
      toast({ title: t('error'), description: t('selectProjectToViewIntegrations'), variant: 'destructive' });
      return false;
    }
    const payload = normalizeForm(form);
    setTestingDraft(true);
    try {
      const result = await defectManagementAPI.testIssueTrackerConnectionDraft(selectedProjectId, {
        tracker_type: payload.tracker_type,
        api_url: payload.api_url,
        api_token: payload.api_token || undefined,
        username: payload.username || undefined,
        project_key: payload.project_key || undefined,
        integration_id: editing?.id,
      });
      if (result.success) {
        success(result.message || t('connectionTestPassed'));
        return true;
      }
      toast({ title: t('connectionFailed'), description: result.message || t('connectionTestFailed'), variant: 'destructive' });
      return false;
    } catch (err) {
      error(err, t('connectionTestFailed'));
      return false;
    } finally {
      setTestingDraft(false);
    }
  }, [selectedProjectId, normalizeForm, success, error, toast, t]);

  return {
    projects,
    projectsQuery,
    selectedProjectId,
    setSelectedProjectId,
    integrations: integrationsQuery.data ?? [],
    integrationsQuery,
    testingIds,
    testingDraft,
    saveIntegration,
    deleteIntegration,
    testConnection,
    testDraftConnection,
  };
}

export type IntegrationsData = ReturnType<typeof useIntegrations>;

// Sync-status → token-based badge classes (replaces hardcoded gray/blue/green/red).
export function syncStatusBadgeClass(status: string): string {
  switch (status) {
    case 'syncing': return 'bg-blue-500/15 text-blue-600 dark:text-blue-400';
    case 'synced': return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
    case 'error': return 'bg-destructive/15 text-destructive';
    default: return 'bg-muted text-muted-foreground';
  }
}

const SLASH_TRACKERS = ['github', 'gitlab', 'azure-devops', 'asana'];

// Client-side form validation (mirrors the backend's expectations; all
// lengths are measured after trimming, matching the payload normalization).
export function validateIntegrationForm(
  form: IntegrationForm,
  editing: boolean,
  t: (k: string, p?: Record<string, string | number>) => string,
): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = form.name.trim();
  if (!name) errors.name = t('integrationNameRequired');
  else if (name.length < 3) errors.name = t('integrationNameMinLength');
  else if (name.length > 100) errors.name = t('integrationNameMaxLength');

  const apiUrl = form.api_url.trim();
  if (!apiUrl) {
    errors.api_url = t('apiUrlRequired');
  } else if (apiUrl.length > 500) {
    errors.api_url = t('apiUrlValidUrl');
  } else {
    try {
      const url = new URL(apiUrl);
      if (!['http:', 'https:'].includes(url.protocol)) errors.api_url = t('apiUrlProtocol');
    } catch {
      errors.api_url = t('apiUrlValidUrl');
    }
  }

  const token = form.api_token.trim();
  if (!editing && !token) errors.api_token = t('apiTokenRequired');
  else if (token && token.length < 8) errors.api_token = t('apiTokenMinLength');

  // project_key is required for every tracker (backend enforces the same);
  // slash-shaped trackers additionally require "prefix/name".
  const projectKey = form.project_key.trim();
  if (!projectKey) errors.project_key = t('projectKeyRequired');
  else if (projectKey.length < 2) errors.project_key = t('projectKeyMinLength');
  else if (projectKey.length > 50) errors.project_key = t('projectKeyFormat');
  else if (SLASH_TRACKERS.includes(form.tracker_type) && !projectKey.split('/').every((part) => part.trim())) {
    errors.project_key = t('projectKeyFormat');
  }
  return errors;
}

export function syncStatusLabel(
  status: string,
  t: (k: string) => string,
): string {
  switch (status) {
    case 'syncing': return t('syncing');
    case 'synced': return t('synced');
    case 'error': return t('syncFailed');
    default: return t('notSynced');
  }
}

// `projectKeyLiteral` is shown verbatim; `projectKeyI18n` is a translation key.
// Every other label/desc/name field is an i18n key resolved via `t`.
const TRACKER_PLACEHOLDERS: Record<string, {
  apiUrl: string; projectKeyLiteral?: string; projectKeyI18n?: string;
  projectKeyLabel: string; projectKeyDesc: string; nameKey: string;
}> = {
  jira: { apiUrl: 'https://your-domain.atlassian.net', projectKeyLiteral: 'TEST', projectKeyLabel: 'projectKeyLabel', projectKeyDesc: 'projectKeyDesc', nameKey: 'integrationNamePlaceholder' },
  github: { apiUrl: 'https://api.github.com', projectKeyLiteral: 'owner/repo', projectKeyLabel: 'repositoryLabel', projectKeyDesc: 'repositoryDesc', nameKey: 'githubIntegrationNamePlaceholder' },
  gitlab: { apiUrl: 'https://gitlab.com/api/v4', projectKeyLiteral: 'namespace/project', projectKeyLabel: 'projectPathLabel', projectKeyDesc: 'projectPathDesc', nameKey: 'gitlabIntegrationNamePlaceholder' },
  'azure-devops': { apiUrl: 'https://dev.azure.com/your-org', projectKeyI18n: 'projectNamePlaceholder', projectKeyLabel: 'projectNameLabel', projectKeyDesc: 'projectNameDesc', nameKey: 'azureDevopsIntegrationNamePlaceholder' },
  linear: { apiUrl: 'https://api.linear.app', projectKeyI18n: 'teamKeyPlaceholder', projectKeyLabel: 'teamKeyLabel', projectKeyDesc: 'teamKeyDesc', nameKey: 'linearIntegrationNamePlaceholder' },
  asana: { apiUrl: 'https://app.asana.com/api/1.0', projectKeyI18n: 'projectGidPlaceholder', projectKeyLabel: 'projectGidLabel', projectKeyDesc: 'projectGidDesc', nameKey: 'asanaIntegrationNamePlaceholder' },
};

export function trackerPlaceholders(trackerType: string, t: (k: string) => string) {
  const p = TRACKER_PLACEHOLDERS[trackerType] || TRACKER_PLACEHOLDERS.jira;
  return {
    name: t(p.nameKey),
    apiUrl: p.apiUrl,
    projectKey: p.projectKeyLiteral ?? (p.projectKeyI18n ? t(p.projectKeyI18n) : ''),
    projectKeyLabel: t(p.projectKeyLabel),
    projectKeyDesc: t(p.projectKeyDesc),
  };
}
