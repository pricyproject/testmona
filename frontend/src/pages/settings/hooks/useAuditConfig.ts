// Audit-trail configuration data + actions for the Audit tab, extracted from
// the SettingsPage monolith.
import { useCallback, useEffect, useState } from 'react';
import { api, auditAPI } from '@/lib/api';
import { useTranslation } from '@/hooks/useTranslation';
import { useToast } from '@/hooks/use-toast';

export function useAuditConfig() {
  const { t } = useTranslation();
  const { toast } = useToast();

  const [projects, setProjects] = useState<any[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [entitySettings, setEntitySettings] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [projectAuditCounts, setProjectAuditCounts] = useState<Record<string, number>>({});
  const [deletingProjectAudit, setDeletingProjectAudit] = useState(false);

  const ok = useCallback((description: string) => toast({ title: t('success'), description }), [toast, t]);
  const fail = useCallback((description: string) => toast({ title: t('error'), description, variant: 'destructive' }), [toast, t]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [{ data }, projectsRes] = await Promise.all([
        api.get('/system/settings/audit-trail-config'),
        api.get('/projects').catch(() => ({ data: [] })),
      ]);
      if (data) {
        setEnabled(data.enabled ?? true);
        setEntitySettings(data.entity_settings || {});
      }
      setProjects(Array.isArray(projectsRes.data) ? projectsRes.data : []);
      try {
        setProjectAuditCounts(await auditAPI.getProjectAuditCounts());
      } catch {
        setProjectAuditCounts({});
      }
    } catch {
      setEnabled(true);
      setEntitySettings({});
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const toggleEntity = useCallback((entityType: string, value: boolean) => {
    setEntitySettings((prev) => ({ ...prev, [entityType]: value }));
  }, []);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      await api.put('/system/settings/audit-trail-config', { enabled, entity_settings: entitySettings });
      ok(t('auditConfigSaved'));
    } catch {
      fail(t('auditConfigSaveFailed'));
    } finally {
      setSaving(false);
    }
  }, [enabled, entitySettings, ok, fail, t]);

  const reset = useCallback(async () => {
    setSaving(true);
    try {
      const { data } = await api.post('/system/settings/audit-trail-config/reset');
      if (data) {
        setEnabled(data.enabled ?? true);
        setEntitySettings(data.entity_settings || {});
      }
      ok(t('auditConfigReset'));
    } catch {
      fail(t('auditConfigResetFailed'));
    } finally {
      setSaving(false);
    }
  }, [ok, fail, t]);

  const deleteAll = useCallback(async () => {
    setSaving(true);
    try {
      const { data } = await api.delete('/system/settings/audit-trails/all');
      // Server keeps one tombstone row for the deletion itself; refetch
      // instead of assuming zero.
      try { setProjectAuditCounts(await auditAPI.getProjectAuditCounts()); } catch { setProjectAuditCounts({}); }
      ok(data?.message || t('deleteAllAuditTrailsSuccess'));
    } catch {
      fail(t('deleteAllAuditTrailsError'));
    } finally {
      setSaving(false);
    }
  }, [ok, fail, t]);

  const deleteProject = useCallback(async (projectId: string) => {
    if (!projectId) return;
    setDeletingProjectAudit(true);
    try {
      const data = await auditAPI.deleteProjectAuditTrails(Number(projectId));
      // A tombstone row for the purge itself remains server-side; refetch
      // counts rather than locally assuming the project reached zero.
      try {
        setProjectAuditCounts(await auditAPI.getProjectAuditCounts());
      } catch {
        setProjectAuditCounts((prev) => { const next = { ...prev }; delete next[projectId]; return next; });
      }
      ok(data?.message || t('deleteAllAuditTrailsSuccess'));
    } catch {
      fail(t('deleteAllAuditTrailsError'));
    } finally {
      setDeletingProjectAudit(false);
    }
  }, [ok, fail, t]);

  return {
    projects,
    enabled,
    setEnabled,
    entitySettings,
    loading,
    saving,
    projectAuditCounts,
    deletingProjectAudit,
    toggleEntity,
    save,
    reset,
    deleteAll,
    deleteProject,
  };
}

export type AuditConfigData = ReturnType<typeof useAuditConfig>;

// Mirrors backend ``EntityType`` exactly so every auditable entity type
// can be configured, not just the original twelve.
export const AUDIT_ENTITY_KEYS = [
  'user', 'project', 'test_case', 'test_suite', 'test_run', 'test_result',
  'test_plan', 'requirement', 'defect', 'milestone', 'custom_field',
  'jira_integration', 'notification', 'test_case_section', 'test_schedule',
  'test_execution', 'invitation', 'shared_step', 'shared_step_template',
  'system_setting', 'global_parameter', 'test_execution_settings',
  'automation_settings', 'kpi_data', 'test_step_result', 'shareable_report',
  'root_cause_analysis', 'dashboard_widget', 'traceability_entry',
  'coverage_report', 'jira_issue', 'execution_environment',
] as const;

// Entity types the backend always audits regardless of config
// (security/compliance), so their switches are informational only.
export const AUDIT_ALWAYS_ON_ENTITY_KEYS: ReadonlySet<string> = new Set([
  'user', 'system_setting',
]);
