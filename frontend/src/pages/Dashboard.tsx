import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { FileText, TestTube, PlayCircle, TrendingUp, Users, Bug, FileCheck, Target, ExternalLink, AlertTriangle, Flag, Calendar, Loader2, CheckCircle, ShieldCheck, ArrowUpRight, ChevronRight, RefreshCw } from 'lucide-react';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { auditAPI, analyticsAPI, getApiErrorMessage } from '@/lib/api';
import { useProjectStore } from '@/stores/projectStore';
import { useAuthStore } from '@/stores/authStore';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { AuditAction, AuditTrail, EntityType } from '@/types';
import { buildListUrl, type ListUrlStateInput } from '@/lib/urlState';
import { isFeatureEnabled, type ProjectFeatureKey } from '@/lib/projectFeatures';
import { resolveEntityTarget } from '@/lib/notificationNavigation';
import { formatNumber } from '@/utils/datetime';

// Calm, cohesive icon-chip tones shared across stat cards and quick actions.
// Soft tint in light mode, low-opacity fill in dark mode — reads modern and
// keeps the palette restrained instead of a saturated rainbow.
const TONES = {
  blue: 'bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400',
  emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400',
  amber: 'bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400',
  violet: 'bg-violet-50 text-violet-600 dark:bg-violet-500/10 dark:text-violet-400',
  indigo: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-400',
  rose: 'bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-400',
  orange: 'bg-orange-50 text-orange-600 dark:bg-orange-500/10 dark:text-orange-400',
  teal: 'bg-teal-50 text-teal-600 dark:bg-teal-500/10 dark:text-teal-400',
} as const;

type Tone = keyof typeof TONES;

// StatCard component moved outside to avoid React 19 issues
interface StatCardProps {
  title: string;
  value: string | number;
  icon: LucideIcon;
  color: string;
  trend?: string;
  onClick?: () => void;
}

interface DashboardStatistics {
  totalTestCases: number;
  totalTestSuites: number;
  totalTestRuns: number;
  totalRequirements: number;
  totalDefects: number;
  totalMilestones: number;
  totalTestPlans: number;
  totalProjects: number;
  passRate: number;
  totalExecuted?: number;
  totalNotStarted?: number;
  releaseReadiness?: {
    passRate: number;
    openCriticalDefects: number;
    untestedRequirements: number;
    staleTests: number;
    activeRequirements?: number;
    activeTestCases?: number;
    executedTestCases?: number;
    failedTestCases?: number;
    notPassedTestCases?: number;
    blockerCount?: number;
  };
}

const StatCard = ({ title, value, icon: Icon, color, trend, onClick }: StatCardProps) => {
  const { language } = useTranslation();
  const displayValue = typeof value === 'number' ? formatNumber(value, language) : value;
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!onClick) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onClick();
    }
  };

  return (
  <Card
    role={onClick ? 'button' : undefined}
    tabIndex={onClick ? 0 : undefined}
    className={onClick ? 'cursor-pointer transition-shadow duration-200 hover:bg-gray-50 hover:shadow-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-gray-800' : undefined}
    onClick={onClick}
    onKeyDown={handleKeyDown}
  >
    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
      <CardTitle className="text-sm font-medium text-gray-600 dark:text-gray-400">{title}</CardTitle>
      <Icon className={`h-4 w-4 ${color}`} aria-hidden="true" />
    </CardHeader>
    <CardContent>
      <div className="text-2xl font-bold tabular-nums">{displayValue}</div>
      {trend && (
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{trend}</p>
      )}
    </CardContent>
  </Card>
  );
};

const ACTIVITY_LABEL_KEYS: Partial<Record<AuditAction, string>> = {
  create: 'actionCreated',
  update: 'actionUpdated',
  delete: 'actionDeleted',
  execute: 'actionExecuted',
  login: 'actionLoggedIn',
  logout: 'actionLoggedOut',
  assign: 'actionAssigned',
  unassign: 'actionUnassigned',
  approve: 'actionApproved',
  reject: 'actionRejected',
  archive: 'actionArchived',
  restore: 'actionRestored',
  export: 'actionExported',
  import: 'actionImported',
  sync: 'actionSynced',
};

const STATUS_LABEL_KEYS: Record<string, string> = {
  not_started: 'statusNotStarted',
  in_progress: 'statusInProgress',
  // A test-result "pending" is the same "not executed yet" outcome as
  // not_started (now unified); show the same "Not Started" label.
  pending: 'statusNotStarted',
  pass: 'statusPassed',
  passed: 'statusPassed',
  fail: 'statusFailed',
  failed: 'statusFailed',
  block: 'statusBlocked',
  blocked: 'statusBlocked',
  skip: 'statusSkipped',
  skipped: 'statusSkipped',
  completed: 'statusCompleted',
};

const ENTITY_LABEL_KEYS: Partial<Record<EntityType, string>> = {
  test_case: 'entityTestCase',
  test_run: 'entityTestRun',
  test_suite: 'entityTestSuite',
  test_result: 'entityTestResult',
  user: 'entityUser',
  project: 'entityProject',
  defect: 'entityDefect',
  requirement: 'entityRequirement',
  milestone: 'entityMilestone',
  test_plan: 'entityTestPlan',
  custom_field: 'entityCustomField',
  jira_integration: 'entityJiraIntegration',
  notification: 'entityNotification',
  test_case_section: 'entityTestCaseSection',
  test_schedule: 'entityTestSchedule',
  test_execution: 'entityTestExecution',
  invitation: 'entityInvitation',
  shared_step: 'entitySharedStep',
  shared_step_template: 'entitySharedStepTemplate',
  system_setting: 'entitySystemSetting',
  global_parameter: 'entityGlobalParameter',
  test_execution_settings: 'entityTestExecutionSettings',
  automation_settings: 'entityAutomationSettings',
  kpi_data: 'entityKpiData',
  test_step_result: 'entityTestStepResult',
  shareable_report: 'entityShareableReport',
  root_cause_analysis: 'entityRootCauseAnalysis',
  dashboard_widget: 'entityDashboardWidget',
  traceability_entry: 'entityTraceabilityEntry',
  coverage_report: 'entityCoverageReport',
  doc: 'entityDoc',
  jira_issue: 'entityJiraIssue',
  execution_environment: 'entityExecutionEnvironment',
};

const humanizeToken = (value?: string) => value ? value.replace(/[-_]/g, ' ') : '';

const formatActivityToken = (value: string | undefined, t: (key: any, params?: Record<string, string | number>) => string) => {
  if (!value) return '';
  const normalized = value.toLowerCase();
  const actionKey = ACTIVITY_LABEL_KEYS[normalized as AuditAction];
  const statusKey = STATUS_LABEL_KEYS[normalized];
  return actionKey ? t(actionKey as any) : statusKey ? t(statusKey as any) : humanizeToken(value);
};

const ACTIVITY_DESCRIPTION_ACTIONS = /\b(created|updated|deleted|executed|restored|imported|exported|assigned|unassigned|approved|rejected|archived|synced)\b/i;

const formatActivityDescription = (description: string | undefined, t: (key: any, params?: Record<string, string | number>) => string) => {
  if (!description) return '';
  // Backend descriptions look like "Test case created: {title}" or
  // "Test result created: {status}". The action/entity prefix duplicates the
  // labels already rendered next to it, so keep only the detail. The detail
  // is user data (a title) except when it is exactly a status token, which
  // is translated whole — replacing status words anywhere in the text would
  // corrupt titles that happen to contain words like "passed" or "failed".
  const separatorIndex = description.indexOf(': ');
  const detail = separatorIndex > 0 && ACTIVITY_DESCRIPTION_ACTIONS.test(description.slice(0, separatorIndex))
    ? description.slice(separatorIndex + 2).trim()
    : description.trim();
  const statusKey = STATUS_LABEL_KEYS[detail.toLowerCase()];
  return statusKey ? t(statusKey as any) : detail;
};

const formatEntityLabel = (entityType: EntityType | undefined, t: (key: any, params?: Record<string, string | number>) => string) => {
  if (!entityType) return '';
  const labelKey = ENTITY_LABEL_KEYS[entityType];
  return labelKey ? t(labelKey as any) : humanizeToken(entityType);
};

const ActivityIcon = ({ activity }: { activity: AuditTrail }) => {
  const action = activity.action?.toLowerCase();
  const entityType = activity.entity_type?.toLowerCase();

  if (action === 'execute' || entityType === 'test_result') {
    return <CheckCircle className="h-[18px] w-[18px] text-emerald-600 dark:text-emerald-400" />;
  }
  if (entityType === 'test_case') return <FileText className="h-[18px] w-[18px] text-blue-600 dark:text-blue-400" />;
  if (entityType === 'test_run') return <PlayCircle className="h-[18px] w-[18px] text-yellow-600 dark:text-yellow-400" />;
  if (entityType === 'test_suite') return <Target className="h-[18px] w-[18px] text-orange-600 dark:text-orange-400" />;
  if (entityType === 'user') return <Users className="h-[18px] w-[18px] text-purple-600 dark:text-purple-400" />;
  if (entityType === 'project') return <FileCheck className="h-[18px] w-[18px] text-indigo-600 dark:text-indigo-400" />;
  if (entityType === 'defect') return <Bug className="h-[18px] w-[18px] text-red-600 dark:text-red-400" />;
  return <Calendar className="h-[18px] w-[18px] text-gray-600 dark:text-gray-400" />;
};

export function Dashboard() {
  const { t, isRTL, language } = useTranslation();
  const n = (value: number) => formatNumber(value, language);
  const percent = (value: number) => {
    const clamped = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
    return formatNumber(clamped / 100, language, { style: 'percent', minimumFractionDigits: 0, maximumFractionDigits: 1 });
  };
  const { formatDateTime } = useDateFormat();
  const navigate = useNavigate();
  const selectedProject = useProjectStore((state) => state.selectedProject);
  const knownProjects = useProjectStore((state) => state.projects);
  const clearSelectedProject = useProjectStore((state) => state.setSelectedProject);
  const userId = useAuthStore((state) => state.user?.id);
  const projectId = selectedProject?.id;
  const { canWrite, canExecute } = useProjectPermissions(projectId);
  const statsQuery = useQuery<DashboardStatistics>({
    queryKey: ['dashboard', 'statistics', userId, projectId],
    queryFn: ({ signal }) => analyticsAPI.getDashboardStatistics(projectId, signal),
  });
  const activityQuery = useQuery({
    queryKey: ['dashboard', 'recentActivity', userId, projectId],
    queryFn: ({ signal }) => auditAPI.getAuditTrails({ limit: 10, project_id: projectId }, signal),
  });
  const dashboardStats = statsQuery.data;
  const recentActivities = activityQuery.data?.items ?? [];
  const activityNavigation = useRef<AbortController | null>(null);
  const [openingActivity, setOpeningActivity] = useState<{ id: number; projectId?: number } | null>(null);
  const activityLogPath = projectId ? `/activity-management?project_id=${projectId}` : '/activity-management';
  // Fallbacks land on the audit log filtered to the clicked entity when we
  // have one, instead of an unfiltered log the user must search manually.
  const activityLogPathFor = (activity?: AuditTrail) => {
    const params = new URLSearchParams();
    if (projectId) params.set('project_id', String(projectId));
    if (activity?.entity_type) params.set('entity_type', activity.entity_type);
    if (activity?.entity_id) params.set('entity_id', String(activity.entity_id));
    const query = params.toString();
    return query ? `/activity-management?${query}` : '/activity-management';
  };

  useEffect(() => {
    if (statsQuery.error) console.error('Failed to load dashboard statistics:', statsQuery.error);
    if (activityQuery.error) console.error('Failed to load recent activities:', activityQuery.error);
  }, [statsQuery.error, activityQuery.error]);

  useEffect(() => () => {
    activityNavigation.current?.abort();
    setOpeningActivity(null);
  }, [projectId]);

  const projectAction = (feature: ProjectFeatureKey, filters?: ListUrlStateInput) => {
    if (!selectedProject || !isFeatureEnabled(selectedProject.features, feature)) return undefined;
    const section = feature.replace(/_/g, '-');
    const href = buildListUrl(`/projects/${selectedProject.id}/${section}`, { ...filters, source: 'dashboard' });
    return () => navigate(href);
  };

  const handleActivityClick = async (activity: AuditTrail) => {
    activityNavigation.current?.abort();
    setOpeningActivity(null);

    const entityType = activity.entity_type?.toLowerCase();
    const action = activity.action?.toLowerCase();

    if (entityType === 'user') {
      navigate('/settings');
      return;
    }

    if (entityType === 'project') {
      navigate('/projects');
      return;
    }

    if (action === 'delete' || !activity.entity_id) {
      navigate(activityLogPathFor(activity));
      return;
    }

    const controller = new AbortController();
    activityNavigation.current = controller;
    setOpeningActivity({ id: activity.id, projectId });
    try {
      const target = await resolveEntityTarget(activity.entity_type, activity.entity_id, controller.signal);
      if (controller.signal.aborted) return;
      const outsideProject = projectId && target?.startsWith('/projects/') && !target.startsWith(`/projects/${projectId}/`);
      navigate(outsideProject ? activityLogPathFor(activity) : target ?? activityLogPathFor(activity));
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Failed to open dashboard activity:', error);
      navigate(activityLogPathFor(activity));
    } finally {
      if (activityNavigation.current === controller) {
        activityNavigation.current = null;
        setOpeningActivity(null);
      }
    }
  };

  const stats = {
      totalTests: dashboardStats?.totalTestCases ?? 0,
      totalTestSuites: dashboardStats?.totalTestSuites ?? 0,
      totalTestRuns: dashboardStats?.totalTestRuns ?? 0,
      passRate: dashboardStats?.passRate ?? 0,
      totalRequirements: dashboardStats?.totalRequirements ?? 0,
      totalDefects: dashboardStats?.totalDefects ?? 0,
      totalMilestones: dashboardStats?.totalMilestones ?? 0,
      totalTestPlans: dashboardStats?.totalTestPlans ?? 0,
      totalExecuted: dashboardStats?.totalExecuted ?? 0,
      releaseReadiness: {
        passRate: dashboardStats?.releaseReadiness?.passRate ?? dashboardStats?.passRate ?? 0,
        openCriticalDefects: dashboardStats?.releaseReadiness?.openCriticalDefects ?? 0,
        untestedRequirements: dashboardStats?.releaseReadiness?.untestedRequirements ?? 0,
        staleTests: dashboardStats?.releaseReadiness?.staleTests ?? 0,
        activeRequirements: dashboardStats?.releaseReadiness?.activeRequirements ?? 0,
        activeTestCases: dashboardStats?.releaseReadiness?.activeTestCases ?? 0,
        executedTestCases: dashboardStats?.releaseReadiness?.executedTestCases ?? 0,
        failedTestCases: dashboardStats?.releaseReadiness?.failedTestCases ?? 0,
        // Older cached payloads lack this; failed-only counts understate blockers.
        notPassedTestCases: dashboardStats?.releaseReadiness?.notPassedTestCases ?? dashboardStats?.releaseReadiness?.failedTestCases ?? 0,
        blockerCount: dashboardStats?.releaseReadiness?.blockerCount,
      },
  };

  const readinessPassRate = Math.max(0, Math.min(100, stats.releaseReadiness.passRate));
  // Failed and not-yet-executed cases are release blockers too. Without them a
  // scope with one passing execution could be declared ready to ship.
  // Every executed-but-not-passed case (failed, blocked or skipped) blocks the
  // release — counting failures only declared a scope "ready" at a 0% pass rate.
  const readinessNotPassedTests = stats.releaseReadiness.notPassedTestCases;
  const readinessUnexecutedTests = Math.max(
    stats.releaseReadiness.activeTestCases - stats.releaseReadiness.executedTestCases,
    0,
  );
  const readinessBlockers =
    stats.releaseReadiness.openCriticalDefects +
    stats.releaseReadiness.untestedRequirements +
    stats.releaseReadiness.staleTests +
    readinessNotPassedTests +
    readinessUnexecutedTests;
  const hasReadinessScope = stats.releaseReadiness.activeRequirements > 0 || stats.releaseReadiness.activeTestCases > 0;
  const hasReadinessExecutions = stats.releaseReadiness.executedTestCases > 0;
  const isReleaseReady = hasReadinessScope && hasReadinessExecutions && readinessBlockers === 0;
  // Share of active test cases that have at least one execution — fills the
  // signal panel and gives the pass rate context (a high pass rate over few
  // executions is weaker evidence than over the full scope).
  const executionProgress = stats.releaseReadiness.activeTestCases > 0
    ? Math.max(0, Math.min(100, Math.round((stats.releaseReadiness.executedTestCases / stats.releaseReadiness.activeTestCases) * 1000) / 10))
    : 0;
  // Distinct blocker count from the backend when available; the summed
  // categories double-count e.g. a stale case that also has not passed.
  const readinessBlockerSummaryCount = stats.releaseReadiness.blockerCount ?? readinessBlockers;
  // Ring colour tracks the pass rate so the signal reads at a glance.
  const ringColor = readinessPassRate >= 90 ? '#10b981' : readinessPassRate >= 60 ? '#f59e0b' : '#ef4444';
  const readinessAccent = isReleaseReady
    ? 'from-emerald-500 to-teal-500'
    : 'from-amber-500 to-red-500';
  const readinessStatusClasses = isReleaseReady
    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300'
    : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300';
  // Quality-gate blockers. Pass rate is intentionally omitted here — it is
  // already surfaced by the signal ring and the top "Pass Rate" stat card.
  const readinessMetrics: {
    id: string;
    label: string;
    value: number;
    detail: string;
    icon: LucideIcon;
    tone: Tone;
    onClick?: () => void;
  }[] = [
    {
      id: 'open-critical-defects',
      label: t('openCriticalDefects'),
      value: stats.releaseReadiness.openCriticalDefects,
      detail: t('openCriticalDefectsHelp'),
      icon: AlertTriangle,
      tone: 'rose',
      // attention=open matches the backend count (open + in-progress + reopened);
      // a plain status=open filter would hide the latter two groups.
      onClick: projectAction('defects', { attention: 'open', severity: 'critical' }),
    },
    {
      id: 'untested-requirements',
      label: t('untestedRequirements'),
      value: stats.releaseReadiness.untestedRequirements,
      detail: t('untestedRequirementsHelp'),
      icon: FileCheck,
      tone: 'indigo',
      onClick: projectAction('requirements', { attention: 'untested' }),
    },
    {
      id: 'stale-tests',
      label: t('staleTests'),
      value: stats.releaseReadiness.staleTests,
      detail: t('staleTestsHelp'),
      icon: TestTube,
      tone: 'amber',
      onClick: projectAction('test_asset_health'),
    },
  ];

  const allQuickActions: { id: string; title: string; description: string; icon: LucideIcon; tone: Tone; onClick?: () => void; write: boolean; execute?: boolean }[] = [
    {
      id: 'create-test-case',
      title: t('createTestCase'),
      description: t('addNewTestCase'),
      icon: FileText,
      tone: 'blue',
      onClick: projectAction('test_cases', { create: true }),
      write: true,
    },
    {
      id: 'start-test-run',
      title: t('startTestRun'),
      description: t('executeTests'),
      icon: PlayCircle,
      tone: 'emerald',
      onClick: projectAction('test_runs', { create: true }),
      write: true,
      execute: true,
    },
    {
      id: 'report-defect',
      title: t('reportDefect'),
      description: t('logNewIssue'),
      icon: Bug,
      tone: 'rose',
      onClick: projectAction('defects', { create: true }),
      write: true,
    },
    {
      id: 'view-reports',
      title: t('viewReports'),
      description: t('checkAnalytics'),
      icon: FileCheck,
      tone: 'violet',
      onClick: projectAction('reports'),
      write: false,
    },
  ];
  const quickActions = allQuickActions.filter((action) => action.onClick && (canWrite || !action.write || (action.execute && canExecute)));
  const openReleaseScope = projectAction('test_cases') ?? projectAction('requirements');
  const hasNoProjects = dashboardStats?.totalProjects === 0;
  const showQuickActions = !selectedProject || quickActions.length > 0;
  // The persisted selection can outlive the project (deleted/archived/access
  // revoked on another device). Only flag it once the known list has loaded.
  const staleSelectedProject = Boolean(
    selectedProject && knownProjects.length > 0 && !knownProjects.some((p) => p.id === selectedProject.id),
  );
  const isRefreshingDashboard = statsQuery.isFetching || activityQuery.isFetching;
  const refreshDashboard = () => {
    void statsQuery.refetch();
    void activityQuery.refetch();
  };

  return (
    <div className="space-y-6" dir={isRTL ? 'rtl' : 'ltr'}>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-3xl font-bold">{t('dashboard')}</h1>
            <p className="text-gray-600 dark:text-gray-400">
              {t('viewingDataFor', { name: selectedProject?.name ?? t('allProjects') })}
            </p>
            {statsQuery.dataUpdatedAt > 0 && (
              <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                {t('lastUpdated')}: {formatDateTime(new Date(statsQuery.dataUpdatedAt).toISOString())}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {selectedProject && (
              <Badge variant="outline" className="max-w-56 px-3 py-1 text-sm">
                <Target className={`h-3.5 w-3.5 shrink-0 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} />
                <span className="truncate">{selectedProject.name}</span>
              </Badge>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={refreshDashboard}
              disabled={isRefreshingDashboard}
            >
              <RefreshCw className={`h-4 w-4 ${isRefreshingDashboard ? 'animate-spin' : ''} ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} />
              {t('refresh')}
            </Button>
          </div>
        </div>
      </div>

      {staleSelectedProject && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <span role="alert">{t('projectNotFound')}</span>
          <Button variant="outline" size="sm" onClick={() => { clearSelectedProject(null); navigate('/projects'); }}>
            {t('clearSelection')}
          </Button>
        </div>
      )}

      {statsQuery.isPending && (
        <div role="status" className="space-y-4">
          <span className="sr-only">{t('loadingDashboardStats')}</span>
          <div aria-hidden="true" className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="h-28 animate-pulse rounded-lg border bg-gray-100 dark:bg-gray-800" />
            ))}
          </div>
          <div aria-hidden="true" className="h-72 animate-pulse rounded-2xl border bg-gray-100 dark:bg-gray-800" />
        </div>
      )}

      {statsQuery.isError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
          <span role="alert">{getApiErrorMessage(statsQuery.error, t('failedToLoadDashboardStats'))}</span>
          <Button variant="outline" size="sm" disabled={statsQuery.isFetching} onClick={() => void statsQuery.refetch()}>
            {t('retry')}
          </Button>
        </div>
      )}

      {hasNoProjects && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3 py-6 text-muted-foreground">
            <FileCheck aria-hidden="true" className="h-5 w-5 shrink-0" />
            <span className="flex-1">{t('noProjectsFound')}</span>
            <Button variant="outline" size="sm" onClick={() => navigate('/projects')}>
              {t('goToProjects')}
            </Button>
          </CardContent>
        </Card>
      )}

      {dashboardStats && !hasNoProjects && (
        <>
      {/* Key Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title={t('testCasesTitle')}
          value={stats.totalTests}
          icon={FileText}
          color="text-blue-600"
          trend={t('totalTestCasesHint')}
          onClick={projectAction('test_cases')}
        />
        <StatCard
          title={t('testSuites')}
          value={stats.totalTestSuites}
          icon={TestTube}
          color="text-green-600"
          trend={t('organizedTestSuites')}
          onClick={projectAction('test_suites')}
        />
        <StatCard
          title={t('testRuns')}
          value={stats.totalTestRuns}
          icon={PlayCircle}
          color="text-yellow-600"
          trend={t('totalTestRunsHint')}
          onClick={projectAction('test_runs')}
        />
        <StatCard
          title={t('passRate')}
          value={percent(stats.passRate)}
          icon={TrendingUp}
          color="text-purple-600"
          trend={stats.totalExecuted > 0 ? t('overallSuccessRate') : t('notExecuted')}
          onClick={projectAction('test_runs')}
        />
      </div>

      {/* Secondary Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title={t('requirements')}
          value={stats.totalRequirements}
          icon={FileCheck}
          color="text-indigo-600"
          trend={t('trackedRequirements')}
          onClick={projectAction('requirements')}
        />
        <StatCard
          title={t('defects')}
          value={stats.totalDefects}
          icon={AlertTriangle}
          color="text-red-600"
          trend={t('totalDefectsHint')}
          onClick={projectAction('defects')}
        />
        <StatCard
          title={t('milestones')}
          value={stats.totalMilestones}
          icon={Flag}
          color="text-orange-600"
          trend={t('totalMilestonesHint')}
          onClick={projectAction('milestones')}
        />
        <StatCard
          title={t('testPlans')}
          value={stats.totalTestPlans}
          icon={Calendar}
          color="text-teal-600"
          trend={t('totalTestPlansHint')}
          onClick={projectAction('test_plans')}
        />
      </div>

      {/* Release Readiness */}
      <Card className="overflow-hidden rounded-2xl border-gray-200/80 bg-white shadow-xs dark:border-gray-800 dark:bg-gray-950">
        <CardHeader className="border-b border-gray-200 bg-[radial-gradient(circle_at_top_left,rgba(59,130,246,0.16),transparent_32%),linear-gradient(135deg,rgba(248,250,252,1),rgba(239,246,255,1))] dark:border-gray-800 dark:bg-[radial-gradient(circle_at_top_left,rgba(59,130,246,0.20),transparent_32%),linear-gradient(135deg,rgba(17,24,39,1),rgba(15,23,42,1))]">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
                <ShieldCheck className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                {t('releaseReadiness')}
              </CardTitle>
              <p className="mt-1 max-w-3xl text-sm text-gray-600 dark:text-gray-400">{t('releaseReadinessDescription')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {hasReadinessScope && (
                <Badge variant="outline" className={`w-fit text-xs ${readinessStatusClasses}`}>
                  {isReleaseReady ? t('releaseReady') : t('releaseNeedsAttention')}
                </Badge>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="grid grid-cols-1 lg:grid-cols-[0.95fr_1.65fr]">
            <div className="border-b border-gray-200 p-5 dark:border-gray-800 lg:border-b-0 lg:border-e">
              <div className={`h-full rounded-2xl bg-linear-to-br ${readinessAccent} p-px shadow-sm`}>
                <div className="flex h-full flex-col rounded-2xl bg-white p-5 dark:bg-gray-950">
                  {!hasReadinessScope ? (
                    <div className="flex min-h-72 flex-1 flex-col items-center justify-center text-center">
                      <div className="grid h-14 w-14 place-items-center rounded-2xl bg-blue-50 dark:bg-blue-950/30">
                        <ShieldCheck className="h-7 w-7 text-blue-600 dark:text-blue-400" />
                      </div>
                      <p className="mt-4 text-lg font-semibold text-gray-900 dark:text-white">{t('releaseReadinessEmptyTitle')}</p>
                      {selectedProject && (
                        <p className="mt-2 max-w-sm text-sm leading-6 text-gray-600 dark:text-gray-400">{t('releaseReadinessEmptyDescription')}</p>
                      )}
                      {openReleaseScope && (
                        <Button type="button" variant="outline" size="sm" className="mt-5" onClick={openReleaseScope}>
                          {t('releaseReadinessEmptyAction')}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <p className="text-sm font-medium text-gray-500 dark:text-gray-400">{t('releaseSignal')}</p>
                          <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">
                            {isReleaseReady ? t('releaseReady') : t('releaseNeedsAttention')}
                          </p>
                        </div>
                        <div
                          role="img"
                          aria-label={`${t('passRate')}: ${percent(readinessPassRate)}`}
                          className="grid h-24 w-24 shrink-0 place-items-center rounded-full"
                          style={{ background: `conic-gradient(${ringColor} ${readinessPassRate}%, rgba(148, 163, 184, 0.22) 0)` }}
                          dir="ltr"
                        >
                          <div className="grid h-20 w-20 place-items-center rounded-full bg-white text-center dark:bg-gray-950">
                            <span className="text-xl font-bold text-gray-900 dark:text-white">{percent(readinessPassRate)}</span>
                          </div>
                        </div>
                      </div>
                      <p className="mt-4 text-sm leading-6 text-gray-600 dark:text-gray-400">
                        {!hasReadinessExecutions
                          ? t('releaseReadinessNoExecutionSummary')
                          : readinessBlockers === 0
                            ? t('releaseReadinessClearSummary')
                            : t('releaseReadinessBlockerSummary', { count: n(readinessBlockerSummaryCount) })}
                      </p>
                      {/* Execution coverage — fills the panel and contextualises the pass rate */}
                      <div className="mt-5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-gray-500 dark:text-gray-400">
                            {t('reports_testsExecutedOf', { executed: n(stats.releaseReadiness.executedTestCases), total: n(stats.releaseReadiness.activeTestCases) })}
                          </span>
                          <span className="font-semibold text-gray-700 tabular-nums dark:text-gray-300">{percent(executionProgress)}</span>
                        </div>
                        <div
                          className="mt-2 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800"
                          dir="ltr"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(executionProgress)}
                          aria-label={t('reports_testsExecutedOf', { executed: n(stats.releaseReadiness.executedTestCases), total: n(stats.releaseReadiness.activeTestCases) })}
                        >
                          <div
                            className={`h-full rounded-full bg-linear-to-r ${readinessAccent} transition-all duration-500`}
                            style={{ width: `${executionProgress}%` }}
                          />
                        </div>
                      </div>
                      <div className="mt-auto grid grid-cols-2 gap-3 pt-5">
                        <div className="rounded-xl bg-gray-50 p-3 dark:bg-gray-900">
                          <p className="text-xs text-gray-500 dark:text-gray-400">{t('activeRequirementsScope')}</p>
                          <p className="mt-1 text-lg font-semibold text-gray-900 dark:text-white">{n(stats.releaseReadiness.activeRequirements)}</p>
                        </div>
                        <div className="rounded-xl bg-gray-50 p-3 dark:bg-gray-900">
                          <p className="text-xs text-gray-500 dark:text-gray-400">{t('activeTestCasesScope')}</p>
                          <p className="mt-1 text-lg font-semibold text-gray-900 dark:text-white">{n(stats.releaseReadiness.activeTestCases)}</p>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
            <div className="flex flex-col gap-3 p-5">
              {readinessMetrics.map((metric) => {
                const Icon = metric.icon;
                const hasIssue = metric.value > 0;
                const Metric = metric.onClick ? 'button' : 'div';
                return (
                  <Metric
                    key={metric.id}
                    type={metric.onClick ? 'button' : undefined}
                    onClick={metric.onClick}
                    className={`group flex items-center gap-4 rounded-2xl border border-gray-200 bg-gray-50/70 p-4 text-start dark:border-gray-800 dark:bg-gray-900/70 ${metric.onClick ? 'transition hover:border-blue-200 hover:bg-white hover:shadow-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring dark:hover:border-blue-900 dark:hover:bg-gray-900' : ''}`}
                  >
                    <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${TONES[metric.tone]}`}>
                      <Icon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">{metric.label}</p>
                      <p className="mt-0.5 text-xs leading-5 text-gray-500 dark:text-gray-400">{metric.detail}</p>
                    </div>
                    <span className={`text-2xl font-bold tabular-nums ${hasIssue ? 'text-gray-900 dark:text-white' : 'text-gray-500 dark:text-gray-400'}`}>
                      {n(metric.value)}
                    </span>
                    {metric.onClick && <ChevronRight className={`h-4 w-4 shrink-0 text-gray-300 transition-transform group-hover:translate-x-0.5 dark:text-gray-600 ${isRTL ? 'rotate-180' : ''}`} />}
                  </Metric>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>
        </>
      )}

      {/* Recent Activity + Quick Actions — hidden with zero projects, where
          they would only show the user's own sign-in noise and a lone button. */}
      {!statsQuery.isPending && !hasNoProjects && (
      <div className={`grid grid-cols-1 gap-6 ${showQuickActions ? 'lg:grid-cols-3' : ''}`}>
        <Card className={`rounded-2xl border-gray-200/80 shadow-xs dark:border-gray-800 ${showQuickActions ? 'lg:col-span-2' : ''}`}>
          <CardHeader className="border-b border-gray-200 dark:border-gray-800">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base font-semibold text-gray-900 dark:text-white">{t('recentActivity')}</CardTitle>
              <Button
                variant="outline"
                size="sm"
                 onClick={() => navigate(activityLogPath)}
                className="h-8 px-3 text-xs font-medium"
              >
                <ExternalLink className={`h-3.5 w-3.5 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} />
                {t('viewAllActivities')}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {activityQuery.isPending ? (
              <div role="status" className="flex items-center justify-center gap-2 py-12 px-4 text-sm text-gray-600 dark:text-gray-400">
                <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
                <span>{t('loadingRecentActivity')}</span>
              </div>
            ) : activityQuery.isError ? (
              <div className="m-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
                <span role="alert">{getApiErrorMessage(activityQuery.error, t('failedToLoadRecentActivity'))}</span>
                <Button variant="outline" size="sm" disabled={activityQuery.isFetching} onClick={() => void activityQuery.refetch()}>
                  {t('retry')}
                </Button>
              </div>
            ) : recentActivities.length === 0 ? (
              <div className="text-center py-12 px-4">
                <div className="w-16 h-16 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center mx-auto mb-3">
                  <Calendar className="h-8 w-8 text-gray-400" />
                </div>
                <p className="text-sm font-medium text-gray-900 dark:text-white mb-1">{t('noRecentActivity')}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">{t('activityWillAppear')}</p>
              </div>
            ) : (
              <div className="divide-y divide-gray-100 dark:divide-gray-800">
                {recentActivities.map((activity) => (
                  <button
                    key={activity.id}
                    type="button"
                    aria-busy={openingActivity?.id === activity.id && openingActivity.projectId === projectId}
                    className="group flex w-full cursor-pointer items-center gap-3 p-4 text-start transition-colors duration-150 hover:bg-gray-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring aria-busy:opacity-60 dark:hover:bg-gray-800/50"
                    onClick={() => void handleActivityClick(activity)}
                  >
                    <span className="shrink-0 w-9 h-9 rounded-lg flex items-center justify-center bg-gray-100 dark:bg-gray-800 group-hover:scale-105 transition-transform">
                      <ActivityIcon activity={activity} />
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-gray-900 dark:text-white font-medium leading-snug">
                        <span>{formatActivityToken(activity.action, t) || t('unknown')}</span>
                        {activity.entity_type && <span className="text-gray-600 dark:text-gray-400 font-normal"> {formatEntityLabel(activity.entity_type, t)}</span>}
                        {activity.description && <span className="text-gray-600 dark:text-gray-400 font-normal">: {formatActivityDescription(activity.description, t)}</span>}
                      </span>
                      <span className="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">
                        {(activity.user_full_name || activity.username) && (
                          <>{activity.user_full_name || activity.username} · </>
                        )}
                        {formatDateTime(activity.created_at) || t('unknownTime')}
                      </span>
                    </span>
                    <span className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true">
                      <ExternalLink className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Quick Actions */}
        {showQuickActions && <Card className="rounded-2xl border-gray-200/80 shadow-xs lg:self-start dark:border-gray-800">
          <CardHeader className="border-b border-gray-200 dark:border-gray-800">
            <CardTitle className="text-base font-semibold text-gray-900 dark:text-white">{t('quickActions')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 p-3">
            {!selectedProject && (
              <Button variant="outline" className="w-full" onClick={() => navigate('/projects')}>
                {t('goToProjects')}
              </Button>
            )}
            {quickActions.map((action) => {
              const Icon = action.icon;
              return (
                <button
                  key={action.id}
                  type="button"
                  onClick={action.onClick}
                  className="group flex w-full items-center gap-3 rounded-xl border border-transparent p-3 text-start transition-all duration-200 hover:border-gray-200 hover:bg-gray-50 hover:shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring dark:hover:border-gray-800 dark:hover:bg-gray-900"
                >
                  <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${TONES[action.tone]} transition-transform group-hover:scale-105`}>
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">{action.title}</p>
                    <p className="truncate text-xs text-gray-500 dark:text-gray-400">{action.description}</p>
                  </div>
                  <ArrowUpRight className={`h-4 w-4 shrink-0 text-gray-300 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 dark:text-gray-600 ${isRTL ? 'rotate-[-90deg]' : ''}`} aria-hidden="true" />
                </button>
              );
            })}
          </CardContent>
        </Card>}
      </div>
      )}
    </div>
  );
}
