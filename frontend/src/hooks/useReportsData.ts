import { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from '@/hooks/useTranslation';
import { useToast } from '@/hooks/use-toast';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { analyticsAPI, auditAPI } from '@/lib/api';
import {
  DashboardWidgetDef,
  LoadKey,
  SectionKey,
  DEFAULT_WIDGETS,
  LAYOUT_WIDGET_TYPE,
  loadWidgetLayout,
  saveWidgetLayout,
  reconcileLayoutIds,
} from '@/components/reports/reportsUtils';

const timeRangeToDays = (timeRange: string) =>
  timeRange === '24h' ? 1 : timeRange === '7d' ? 7 : timeRange === '30d' ? 30 : 90;

const sectionPanels: Record<SectionKey, LoadKey[]> = {
  overview: ['dashboard'],
  'coverage-risk': ['coverage', 'traceability', 'granular'],
  activity: ['activity', 'test-activity'],
};
const SHAREABLE_PAGE_SIZE = 25;

export interface TraceabilityFilters {
  priority: string;
  coverage_status: string;
  test_status: string;
  search: string;
}

/** Data and view state shared by the report tabs for one project. */
export function useReportsData(selectedProject: number | null, activeSection: SectionKey) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { user: currentUser, canWrite } = useProjectPermissions(selectedProject);
  const userId = currentUser?.id;

  const [layoutWidgetId, setLayoutWidgetId] = useState<number | null>(null);
  const [layoutLoading, setLayoutLoading] = useState(Boolean(userId && canWrite));
  const [layoutSaving, setLayoutSaving] = useState(false);
  const layoutLookupSucceeded = useRef(false);
  const lastAppliedLayoutIds = useRef<string[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  const [timeRangeState, setTimeRangeState] = useState(() => {
    const fromUrl = searchParams.get('time_range');
    return fromUrl && ['24h', '7d', '30d', '90d'].includes(fromUrl) ? fromUrl : '7d';
  });
  const timeRange = timeRangeState;
  // Keep the range in the URL (linkable / refresh-safe); replace so no history spam.
  const setTimeRange = useCallback((value: string) => {
    setTimeRangeState(value);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value === '7d') next.delete('time_range'); else next.set('time_range', value);
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const [isEditMode, setIsEditMode] = useState(false);
  const [loadingByTab, setLoadingByTab] = useState<Partial<Record<LoadKey, boolean>>>({});
  const setTabLoading = (tab: LoadKey, value: boolean) =>
    setLoadingByTab((prev) => ({ ...prev, [tab]: value }));
  const [errorByTab, setErrorByTab] = useState<Partial<Record<LoadKey, string | null>>>({});
  const setError = (tab: LoadKey, value: string | null) =>
    setErrorByTab((prev) => ({ ...prev, [tab]: value }));
  const sectionErrors = sectionPanels[activeSection].map((panel) => errorByTab[panel]).filter(Boolean);
  const error = sectionErrors.join(' ');

  const requestSeq = useRef(0);
  // Each panel may run independently. Only its most recent request can commit
  // data or clear its loading flag.
  const tabSeq = useRef<Partial<Record<LoadKey, number>>>({});

  const beginRequest = (tab: LoadKey): number => {
    const seq = ++requestSeq.current;
    tabSeq.current[tab] = seq;
    setTabLoading(tab, true);
    return seq;
  };

  const endRequest = (tab: LoadKey, seq: number) => {
    if (tabSeq.current[tab] === seq) setTabLoading(tab, false);
  };

  const isLatestRequest = (tab: LoadKey, seq: number) => tabSeq.current[tab] === seq;

  // Real data states
  const [dashboardAnalytics, setDashboardAnalytics] = useState<any>(null);
  const [analyticsTimeSeries, setAnalyticsTimeSeries] = useState<any>(null);
  const [granularInsights, setGranularInsights] = useState<any>(null);
  const [shareableReports, setShareableReports] = useState<any[]>([]);
  const [shareablePage, setShareablePage] = useState(0);
  const [shareableHasNext, setShareableHasNext] = useState(false);
  const [dashboardWidgets, setDashboardWidgets] = useState<DashboardWidgetDef[]>(
    () => selectedProject == null ? DEFAULT_WIDGETS : loadWidgetLayout(selectedProject, userId).widgets,
  );

  const [traceabilityData, setTraceabilityData] = useState<any>(null);
  const [coverageReports, setCoverageReports] = useState<any[]>([]);
  const [testExecutionStatus, setTestExecutionStatus] = useState<any>(null);
  const [activityStats, setActivityStats] = useState<any>(null);
  const [testActivity, setTestActivity] = useState<any>(null);

  const [granularFilter, setGranularFilter] = useState<'all' | 'failed' | 'slow'>('all');

  const [traceabilityFilters, setTraceabilityFilters] = useState<TraceabilityFilters>({
    priority: 'all',
    coverage_status: 'all',
    test_status: 'all',
    search: '',
  });
  const [traceabilityPage, setTraceabilityPage] = useState(0);
  const TRACEABILITY_PAGE_SIZE = 25;

  // The layout remounts this hook when the route's project changes.
  useEffect(() => {
    const id = selectedProject;
    if (id == null) return;
    const localLayout = loadWidgetLayout(id, userId);
    setDashboardWidgets(localLayout.widgets);
    setLayoutWidgetId(null);
    lastAppliedLayoutIds.current = null;
    layoutLookupSucceeded.current = false;

    if (!userId || !canWrite) {
      setLayoutLoading(false);
      return;
    }
    setLayoutLoading(true);
    let cancelled = false;
    analyticsAPI
      .getDashboardWidgets(id)
      .then((widgets: any[]) => {
        if (cancelled) return;
        layoutLookupSucceeded.current = true;
        const layoutWidget = (widgets || []).find(
          (w: any) => w?.widget_type === LAYOUT_WIDGET_TYPE,
        );
        if (layoutWidget) {
          setLayoutWidgetId(layoutWidget.id);
          const ids = layoutWidget.widget_config?.ids;
          if (Array.isArray(ids) && !localLayout.pendingSync) {
            const applied = reconcileLayoutIds(ids);
            setDashboardWidgets(applied);
            lastAppliedLayoutIds.current = applied.map((w) => w.id);
          }
        }
        if (!lastAppliedLayoutIds.current) {
          lastAppliedLayoutIds.current = localLayout.widgets.map((w) => w.id);
        }
      })
      .catch((err) => {
        // Failure is non-fatal — localStorage layout already applied.
        console.error('Failed to load dashboard layout from backend:', err);
      })
      .finally(() => {
        if (!cancelled) setLayoutLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedProject, userId, canWrite]);

  const loadDashboardAnalytics = async (): Promise<boolean> => {
    if (!selectedProject) return false;
    const seq = beginRequest('dashboard');
    setError('dashboard', null);
    try {
      const [data, timeSeries] = await Promise.allSettled([
        analyticsAPI.getDashboardAnalytics(selectedProject, timeRange),
        analyticsAPI.getAnalyticsTimeSeries(selectedProject, timeRange),
      ]);
      if (!isLatestRequest('dashboard', seq)) return false;
      // Keep previously loaded data on a failed refresh (stale + error banner beats blank).
      setDashboardAnalytics((prev) => data.status === 'fulfilled' ? data.value : prev);
      setAnalyticsTimeSeries((prev) => timeSeries.status === 'fulfilled' ? timeSeries.value : prev);
      return recordPartialFailures('dashboard', t('reports_errorDashboardAnalytics'), [data, timeSeries]);
    } finally {
      endRequest('dashboard', seq);
    }
  };

  const recordPartialFailures = (tab: LoadKey, message: string, results: PromiseSettledResult<unknown>[]): boolean => {
    const failures = results.filter((result) => result.status === 'rejected');
    if (!failures.length) return true;
    console.error(message, failures.map((failure) => failure.reason));
    setError(tab, message);
    return false;
  };

  const loadGranularInsights = async (): Promise<boolean> => {
    if (!selectedProject) return false;
    const seq = beginRequest('granular');
    setError('granular', null);
    try {
      const data = await analyticsAPI.getGranularInsights({
        project_id: selectedProject,
        filter_type: granularFilter,
        time_range: timeRange,
      });
      if (!isLatestRequest('granular', seq)) return false;
      setGranularInsights(data);
      return true;
    } catch (err) {
      console.error('Failed to load granular insights:', err);
      if (!isLatestRequest('granular', seq)) return false;
      // keep previous insights on transient failure
      setError('granular', t('reports_errorGranularInsights'));
      return false;
    } finally {
      endRequest('granular', seq);
    }
  };

  const loadShareableReports = async (page = shareablePage): Promise<boolean> => {
    if (!selectedProject) return false;
    const seq = beginRequest('shareable');
    setError('shareable', null);
    setShareablePage(page);
    setShareableHasNext(false);
    try {
      const loadPage = (index: number) => analyticsAPI.getShareableReports(selectedProject, {
        skip: index * SHAREABLE_PAGE_SIZE,
        limit: SHAREABLE_PAGE_SIZE + 1,
      });
      let data = await loadPage(page);
      if (!isLatestRequest('shareable', seq)) return false;
      if (page > 0 && data.length === 0) {
        setShareablePage(0);
        data = await loadPage(0);
        if (!isLatestRequest('shareable', seq)) return false;
      }
      setShareableReports(data.slice(0, SHAREABLE_PAGE_SIZE));
      setShareableHasNext(data.length > SHAREABLE_PAGE_SIZE);
      return true;
    } catch (err) {
      console.error('Failed to load shareable reports:', err);
      if (!isLatestRequest('shareable', seq)) return false;
      setShareableReports([]);
      setError('shareable', t('reports_errorShareableReports'));
      return false;
    } finally {
      endRequest('shareable', seq);
    }
  };

  const loadTraceabilityData = async (): Promise<boolean> => {
    if (!selectedProject) return false;
    const seq = beginRequest('traceability');
    setError('traceability', null);
    try {
      const data = await analyticsAPI.getTraceabilityMatrix(selectedProject, {
        priority: traceabilityFilters.priority === 'all' ? undefined : traceabilityFilters.priority,
        coverage_status: traceabilityFilters.coverage_status === 'all' ? undefined : traceabilityFilters.coverage_status,
        test_status: traceabilityFilters.test_status === 'all' ? undefined : traceabilityFilters.test_status,
        search: traceabilityFilters.search.trim() || undefined,
        skip: traceabilityPage * TRACEABILITY_PAGE_SIZE,
        limit: TRACEABILITY_PAGE_SIZE,
      });
      if (!isLatestRequest('traceability', seq)) return false;
      const matched = data?.matched_requirements;
      if (typeof matched === 'number') {
        const lastPage = Math.max(0, Math.ceil(matched / TRACEABILITY_PAGE_SIZE) - 1);
        if (traceabilityPage > lastPage) {
          setTraceabilityPage(lastPage);
          const clamped = await analyticsAPI.getTraceabilityMatrix(selectedProject, {
            priority: traceabilityFilters.priority === 'all' ? undefined : traceabilityFilters.priority,
            coverage_status: traceabilityFilters.coverage_status === 'all' ? undefined : traceabilityFilters.coverage_status,
            test_status: traceabilityFilters.test_status === 'all' ? undefined : traceabilityFilters.test_status,
            search: traceabilityFilters.search.trim() || undefined,
            skip: lastPage * TRACEABILITY_PAGE_SIZE,
            limit: TRACEABILITY_PAGE_SIZE,
          });
          if (!isLatestRequest('traceability', seq)) return false;
          setTraceabilityData(clamped);
          return true;
        }
      }
      setTraceabilityData(data);
      return true;
    } catch (err) {
      console.error('Failed to load traceability data:', err);
      if (!isLatestRequest('traceability', seq)) return false;
      // keep previous traceability data on transient failure
      setError('traceability', t('reports_errorTraceabilityData'));
      return false;
    } finally {
      endRequest('traceability', seq);
    }
  };

  // Coverage panel needs the coverage report and the execution status together.
  const loadCoverageData = async (generate = false): Promise<boolean> => {
    if (!selectedProject) return false;
    const seq = beginRequest('coverage');
    setError('coverage', null);
    try {
      const [coverage, executionStatus] = await Promise.allSettled([
        generate
          ? analyticsAPI.generateCoverageReport(selectedProject)
          : analyticsAPI.getCoverageReports(selectedProject),
        analyticsAPI.getTestExecutionStatus(selectedProject),
      ]);
      if (!isLatestRequest('coverage', seq)) return false;
      const reports = coverage.status === 'fulfilled' ? coverage.value : null;
      if (coverage.status === 'fulfilled') setCoverageReports((Array.isArray(reports) ? reports : [reports]).filter(Boolean));
      setTestExecutionStatus((prev) => executionStatus.status === 'fulfilled' ? executionStatus.value : prev);
      return recordPartialFailures('coverage', t('reports_errorCoverageData'), [coverage, executionStatus]);
    } finally {
      endRequest('coverage', seq);
    }
  };

  const loadActivityStatistics = async (): Promise<boolean> => {
    if (!selectedProject) return false;
    const seq = beginRequest('activity');
    setError('activity', null);
    try {
      const days = timeRangeToDays(timeRange);
      const data = await auditAPI.getProjectActivitySummary(selectedProject, days);
      if (!isLatestRequest('activity', seq)) return false;
      setActivityStats(data);
      return true;
    } catch (err) {
      console.error('Failed to load activity statistics:', err);
      if (!isLatestRequest('activity', seq)) return false;
      // keep previous activity stats on transient failure
      setError('activity', t('reports_errorActivityStatistics'));
      return false;
    } finally {
      endRequest('activity', seq);
    }
  };

  const loadTestActivity = async (): Promise<boolean> => {
    if (!selectedProject) return false;
    const seq = beginRequest('test-activity');
    setError('test-activity', null);
    try {
      const days = timeRangeToDays(timeRange);
      const endDate = new Date().toISOString();
      const startDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const data = await analyticsAPI.getTestActivity(selectedProject, startDate, endDate, 'day');
      if (!isLatestRequest('test-activity', seq)) return false;
      setTestActivity(data);
      return true;
    } catch (err) {
      console.error('Failed to load test activity:', err);
      if (!isLatestRequest('test-activity', seq)) return false;
      // keep previous test activity on transient failure
      setError('test-activity', t('reports_errorTestActivity'));
      return false;
    } finally {
      endRequest('test-activity', seq);
    }
  };

  const handleGenerateCoverageReport = () => loadCoverageData(true);

  const loadSection = async (section: SectionKey): Promise<boolean> => {
    switch (section) {
      case 'overview':
        return loadDashboardAnalytics();
      case 'coverage-risk': {
        const results = await Promise.all([loadTraceabilityData(), loadCoverageData(true), loadGranularInsights()]);
        return results.every(Boolean);
      }
      case 'activity': {
        const results = await Promise.all([loadActivityStatistics(), loadTestActivity()]);
        return results.every(Boolean);
      }
    }
  };

  const sectionLoading = (section: SectionKey): boolean =>
    sectionPanels[section].some((panel) => Boolean(loadingByTab[panel]));

  // Toggle dashboard edit mode; persist the widget layout when leaving edit mode.
  const handleToggleEditMode = async () => {
    if (layoutLoading || layoutSaving || selectedProject == null) return;
    if (!isEditMode) {
      setIsEditMode(true);
      return;
    }
    setLayoutSaving(true);
    const shouldSync = Boolean(userId && canWrite);
    const local = saveWidgetLayout(selectedProject, userId, dashboardWidgets, shouldSync);
    let synced = false;
    try {
      if (userId && canWrite) {
        const ids = dashboardWidgets.map((w) => w.id);
        let widgetId = layoutWidgetId;
        if (!layoutLookupSucceeded.current) {
          const widgets = await analyticsAPI.getDashboardWidgets(selectedProject);
          widgetId = widgets.find((widget: { widget_type: string }) => widget.widget_type === LAYOUT_WIDGET_TYPE)?.id ?? null;
          layoutLookupSucceeded.current = true;
          setLayoutWidgetId(widgetId);
        }
        if (widgetId) {
          await analyticsAPI.updateDashboardWidget(widgetId, { widget_config: { ids } });
        } else {
          const created = await analyticsAPI.createDashboardWidget({
            user_id: userId,
            project_id: selectedProject,
            widget_type: LAYOUT_WIDGET_TYPE,
            widget_title: t('reports_customize'),
            widget_config: { ids },
            position_x: 0,
            position_y: 0,
            width: 1,
            height: 1,
            is_visible: true,
          });
          if (created?.id) setLayoutWidgetId(created.id);
        }
        synced = true;
        lastAppliedLayoutIds.current = ids;
        saveWidgetLayout(selectedProject, userId, dashboardWidgets, false);
      }
    } catch (err) {
      layoutLookupSucceeded.current = false;
      console.error('Failed to sync layout to backend:', err);
    } finally {
      setLayoutSaving(false);
    }
    const saved = synced || local;
    // Stay in edit mode on total failure so the user can retry the save or
    // explicitly cancel, instead of silently exiting with an unsaved order.
    if (saved) setIsEditMode(false);
    toast({
      title: !saved ? t('reports_toast_couldNotSaveLayout')
        : shouldSync && !synced ? t('reports_toast_layoutSavedLocallyOnly') : t('reports_toast_layoutSaved'),
      description: synced ? t('reports_toast_layoutSavedSynced')
        : !local ? t('reports_toast_browserStorageUnavailable')
          : shouldSync ? t('reports_toast_layoutPartialSave') : t('reports_toast_layoutSavedLocal'),
      variant: saved ? 'default' : 'destructive',
    });
  };

  // Discard in-progress reorder: restore the last saved local layout.
  const handleCancelEditMode = () => {
    // Restore the last applied (backend-synced or saved) layout, not merely
    // the localStorage copy, which may lag the synced layout.
    if (lastAppliedLayoutIds.current) setDashboardWidgets(reconcileLayoutIds(lastAppliedLayoutIds.current));
    else if (selectedProject != null) setDashboardWidgets(loadWidgetLayout(selectedProject, userId).widgets);
    setIsEditMode(false);
  };

  // Refresh the data for the active section and report the outcome honestly.
  const handleGenerateAnalytics = async () => {
    const section = activeSection;
    const ok = await loadSection(section);
    toast({
      title: ok ? t('reports_toast_analyticsUpdated') : t('reports_toast_updateFailed'),
      description: ok
        ? t('reports_toast_analyticsUpdatedDesc')
        : t('reports_toast_updateFailedDesc'),
      variant: ok ? 'default' : 'destructive',
    });
  };

  // Build an export payload for the current section. Returns null when there's
  // nothing to export.
  const exportStamp = `${new Date().toISOString().slice(0, 10)}-${timeRange}`;
  const buildExport = (section: SectionKey): { data: any; filename: string } | null => {
    if (section === 'overview') {
      if (!dashboardAnalytics && !analyticsTimeSeries) return null;
      return { data: { dashboard: dashboardAnalytics, timeSeries: analyticsTimeSeries }, filename: `overview-analytics-project-${selectedProject}-${exportStamp}.json` };
    }
    if (section === 'coverage-risk') {
      const hasData = coverageReports.length || traceabilityData || granularInsights || testExecutionStatus;
      if (!hasData) return null;
      return {
        data: {
          coverage: coverageReports,
          traceability: traceabilityData,
          granular_insights: granularInsights,
          test_execution_status: testExecutionStatus,
        },
        filename: `coverage-and-risk-project-${selectedProject}-${exportStamp}.json`,
      };
    }
    if (section === 'activity') {
      if (!activityStats && !testActivity) return null;
      return { data: { activity: activityStats, test_activity: testActivity }, filename: `activity-report-project-${selectedProject}-${exportStamp}.json` };
    }
    return null;
  };

  const handleExportReport = async () => {
    if (sectionLoading(activeSection)) return;
    let entry = buildExport(activeSection);
    if (!entry) {
      toast({
        title: t('reports_toast_nothingToExport'),
        description: t('reports_toast_loadDataFirst'),
        variant: 'destructive',
      });
      return;
    }
    try {
      // The coverage export must contain the whole filtered matrix, not just
      // the page currently on screen.
      const matched = traceabilityData?.matched_requirements as number | undefined;
      if (activeSection === 'coverage-risk' && selectedProject != null && typeof matched === 'number' && matched > TRACEABILITY_PAGE_SIZE) {
        const requirements = [...(traceabilityData.requirements || [])];
        const pages = Math.min(Math.ceil(matched / TRACEABILITY_PAGE_SIZE), 40);
        for (let page = 1; page < pages; page += 1) {
          const data = await analyticsAPI.getTraceabilityMatrix(selectedProject, {
            priority: traceabilityFilters.priority === 'all' ? undefined : traceabilityFilters.priority,
            coverage_status: traceabilityFilters.coverage_status === 'all' ? undefined : traceabilityFilters.coverage_status,
            test_status: traceabilityFilters.test_status === 'all' ? undefined : traceabilityFilters.test_status,
            search: traceabilityFilters.search.trim() || undefined,
            skip: page * TRACEABILITY_PAGE_SIZE,
            limit: TRACEABILITY_PAGE_SIZE,
          });
          requirements.push(...(data?.requirements || []));
        }
        entry = { ...entry, data: { ...entry.data, traceability: { ...traceabilityData, requirements } } };
      }
      const blob = new Blob([JSON.stringify(entry.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = entry.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      // Revoking synchronously can cancel the download in some browsers.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      console.error('Failed to prepare report export:', err);
      toast({
        title: t('reports_toast_exportFailed'),
        description: t('reports_toast_exportFailedDesc'),
        variant: 'destructive',
      });
      return;
    }
    toast({
      title: t('reports_toast_exportReady'),
      description: t('reports_toast_exportReadyDesc', { filename: entry.filename }),
    });
  };

  // Back/forward or a hand-edited URL must move the range too; setTimeRange
  // writes the URL, so this only fires for external navigations.
  useEffect(() => {
    const fromUrl = searchParams.get('time_range');
    if (fromUrl && ['24h', '7d', '30d', '90d'].includes(fromUrl) && fromUrl !== timeRangeState) {
      setTimeRangeState(fromUrl);
    }
  }, [searchParams, timeRangeState]);

  useEffect(() => {
    if (activeSection === 'overview') void loadDashboardAnalytics();
    if (activeSection === 'activity') {
      void loadActivityStatistics();
      void loadTestActivity();
    }
  }, [activeSection, selectedProject, timeRange]);

  useEffect(() => {
    if (activeSection === 'coverage-risk') void loadCoverageData();
  }, [activeSection, selectedProject]);

  useEffect(() => {
    if (activeSection !== 'coverage-risk') return;
    void loadGranularInsights();
  }, [activeSection, selectedProject, timeRange, granularFilter]);

  useEffect(() => {
    if (activeSection !== 'coverage-risk') return;
    void loadTraceabilityData();
  }, [activeSection, selectedProject, traceabilityFilters, traceabilityPage]);

  // Debounce free-text traceability search → applied filter (server-side).
  useEffect(() => {
    const search = searchQuery.trim();
    if (traceabilityFilters.search === search) return;
    const handle = setTimeout(() => {
      setTraceabilityFilters((prev) => ({ ...prev, search }));
      setTraceabilityPage(0);
    }, 350);
    return () => clearTimeout(handle);
  }, [searchQuery, traceabilityFilters.search]);

  return {
    // identity / view state
    selectedProject,
    activeSection,
    searchQuery,
    setSearchQuery,
    timeRange,
    setTimeRange,
    isEditMode,
    layoutLoading,
    layoutSaving,
    setIsEditMode,
    error,
    errorByTab,
    loadingByTab,
    sectionLoading,
    // data
    dashboardAnalytics,
    analyticsTimeSeries,
    granularInsights,
    shareableReports,
    shareablePage,
    shareableHasNext,
    dashboardWidgets,
    setDashboardWidgets,
    traceabilityData,
    coverageReports,
    testExecutionStatus,
    activityStats,
    testActivity,
    // filters
    granularFilter,
    setGranularFilter,
    traceabilityFilters,
    setTraceabilityFilters,
    traceabilityPage,
    setTraceabilityPage,
    TRACEABILITY_PAGE_SIZE,
    // loaders / actions
    loadDashboardAnalytics,
    loadGranularInsights,
    loadShareableReports,
    loadTraceabilityData,
    loadCoverageData,
    loadActivityStatistics,
    loadTestActivity,
    handleGenerateCoverageReport,
    handleToggleEditMode,
    handleCancelEditMode,
    canWrite,
    handleGenerateAnalytics,
    handleExportReport,
  };
}

export type ReportsData = ReturnType<typeof useReportsData>;
