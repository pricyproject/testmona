import { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  ArrowLeft,
  CheckCircle,
  XCircle,
  AlertCircle,
  AlertTriangle,
  Bug,
  Clock,
  User,
  Calendar,
  BarChart3,
  Download,
  RefreshCw,
  PlayCircle,
  Plus,
  Trash2,
  Search,
  MessageSquare,
  Edit,
  Save,
  X,
  RotateCcw,
  ChevronUp,
  ChevronDown,
  ChevronsUpDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Loader2,
  Link2,
  Unlink,
  Zap,
  Filter,
  Upload,
  FileUp,
  Server,
} from 'lucide-react';
import { SearchableDefectSelect } from '@/components/Defects/SearchableDefectSelect';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TestRunPieChart, TestRunBarChart, TestRunTrendChart } from '@/components/ui/chart';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { defectsAPI, environmentsAPI, getApiErrorMessage, sectionsAPI, testCasesAPI, testRunsAPI, testResultsAPI, usersAPI } from '@/lib/api';
import { useResolvedEntityId } from '@/hooks/useResolvedEntityId';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CustomFieldsPanel } from '@/components/CustomFieldsPanel';
import { useProjectStore } from '@/stores/projectStore';
import { isFeatureEnabled } from '@/lib/projectFeatures';
import { useToast } from '@/hooks/use-toast';
import { TestResult, TestRun, User as UserRecord } from '@/types/index';
import { formatDurationSeconds } from '@/utils/timeFormat';
import { useAuthStore } from '@/stores/authStore';
import { isViewerRole } from '@/utils/roles';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';

const NO_SECTION = '__no_section__';
const resultSectionKey = (result: TestResult): string =>
  result.test_case?.section ? `section:${result.test_case.section.id}` : NO_SECTION;

const RESULT_STATUS_ALIASES: Record<string, TestResult['status']> = {
  pass: 'pass', passed: 'pass',
  fail: 'fail', failed: 'fail',
  block: 'block', blocked: 'block',
  skip: 'skip', skipped: 'skip',
  not_started: 'not_started', pending: 'not_started',
};
const normalizeResultStatus = (status?: string | null) =>
  RESULT_STATUS_ALIASES[(status || '').trim().toLowerCase().replace(/[-\s]/g, '_')] ?? 'not_started';

export function TestRunDetail() {
  const { id, projectId } = useParams();
  return <RunDetailPage key={`${projectId}/${id}`} />;
}

function RunDetailPage() {
  const { id, projectId } = useParams<{ id: string; projectId: string }>();
  // The URL carries the per-project sequence; resolve it to the global test-run id.
  const { id: runGlobalId, loading: runIdLoading, error: resolutionError, retry: retryResolution } =
    useResolvedEntityId(projectId, 'test-runs', id);
  const navigate = useNavigate();
  const { t, isRTL, language } = useTranslation();
  const { formatDateTime } = useDateFormat();
  const currentUser = useAuthStore((state) => state.user);
  const shouldLoadUsers = Boolean(currentUser?.is_superuser) || !isViewerRole(currentUser?.role);
  const { canWrite, canDelete } = useProjectPermissions(parseInt(projectId || '0', 10));
  const numericRouteProjectId = parseInt(projectId || '0', 10);
  const projectFeatures = useProjectStore((state) => (
    state.selectedProject?.id === numericRouteProjectId
      ? state.selectedProject.features
      : state.projects.find((project) => project.id === numericRouteProjectId)?.features
  ));
  const { toast } = useToast();
  const [testRun, setTestRun] = useState<TestRun | null>(null);
  const [testResults, setTestResults] = useState<TestResult[]>([]);
  const [defectCoverage, setDefectCoverage] = useState<any>(null);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [searchParams, setSearchParams] = useSearchParams();
  const [filter, setFilter] = useState<string>(() => searchParams.get('status') || 'all');
  const [resultSearchQuery, setResultSearchQuery] = useState(() => searchParams.get('q') || '');
  const [isAddTestCasesOpen, setIsAddTestCasesOpen] = useState(false);
  const [selectedTestCasesForRemoval, setSelectedTestCasesForRemoval] = useState<number[]>([]);
  const [availableTestCases, setAvailableTestCases] = useState<any[]>([]);
  const [isLoadingAvailable, setIsLoadingAvailable] = useState(false);
  const [availableCasesError, setAvailableCasesError] = useState<string | null>(null);
  const [availableCasesAttempt, setAvailableCasesAttempt] = useState(0);
  const [selectedTestCasesToAdd, setSelectedTestCasesToAdd] = useState<number[]>([]);
  const [isAddingTestCases, setIsAddingTestCases] = useState(false);
  const [searchTestCases, setSearchTestCases] = useState('');
  // Section keys the picker has collapsed. Absent = expanded, so a freshly
  // opened dialog shows everything and collapsing is an explicit choice.
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  const [isRemoveDialogOpen, setIsRemoveDialogOpen] = useState(false);
  const [isRemovingResults, setIsRemovingResults] = useState(false);
  const [isResetTimeDialogOpen, setIsResetTimeDialogOpen] = useState(false);
  const [sections, setSections] = useState<any[]>([]);
  const [isResettingTime, setIsResettingTime] = useState(false);
  const [isAssigningRun, setIsAssigningRun] = useState(false);
  const [environments, setEnvironments] = useState<any[]>([]);
  const [isSettingEnvironment, setIsSettingEnvironment] = useState(false);
  const [isRenamingName, setIsRenamingName] = useState(false);
  const [renameNameValue, setRenameNameValue] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeletingRun, setIsDeletingRun] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  // Set while the user holds local state a background refresh would discard.
  const pausePollingRef = useRef(false);
  const resultWriteVersion = useRef(0);
  const priorPollFingerprint = useRef<string | null>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Column sorting
  const [sortColumn, setSortColumn] = useState<string | null>(() => searchParams.get('sort') || null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(() => (searchParams.get('dir') === 'desc' ? 'desc' : 'asc'));

  // Column visibility (optional columns only; checkbox/testCase/status/actions are always visible).
  // Persisted locally like the rest of the table state (which lives in the URL).
  type OptionalCol = 'section' | 'priority' | 'defects' | 'executedBy' | 'executedAt' | 'duration' | 'comments';
  const OPTIONAL_COLS: OptionalCol[] = ['section', 'priority', 'defects', 'executedBy', 'executedAt', 'duration', 'comments'];
  const [hiddenCols, setHiddenCols] = useState<Set<OptionalCol>>(() => {
    try {
      const raw = localStorage.getItem('testRunDetailHiddenCols');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return new Set(parsed.filter((col): col is OptionalCol => OPTIONAL_COLS.includes(col)));
        }
      }
    } catch { /* storage unavailable: start with every column visible */ }
    return new Set();
  });
  useEffect(() => {
    try { localStorage.setItem('testRunDetailHiddenCols', JSON.stringify([...hiddenCols])); } catch { /* ignore */ }
  }, [hiddenCols]);
  const isVisible = (col: OptionalCol) => !hiddenCols.has(col);
  const toggleCol = (col: OptionalCol) => {
    setHiddenCols(prev => {
      const next = new Set(prev);
      if (next.has(col)) {
        next.delete(col);
      } else {
        next.add(col);
      }
      return next;
    });
  };

  // Faceted + quick filters
  const [sectionFilter, setSectionFilter] = useState<string>(() => searchParams.get('section') || 'all');
  const [priorityFilter, setPriorityFilter] = useState<string>(() => searchParams.get('priority') || 'all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>(() => searchParams.get('assignee') || 'all');
  // attention: all | untested | failed_no_defect | retest
  const [attentionFilter, setAttentionFilter] = useState<string>(() => searchParams.get('attention') || 'all');

  // Pagination
  const PAGE_SIZE = 25;
  const [page, setPage] = useState<number>(() => Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1));

  // Inline defect linking from the table
  const [defectsCatalog, setDefectsCatalog] = useState<any[]>([]);
  const [defectsCatalogError, setDefectsCatalogError] = useState<string | null>(null);
  const [defectsCatalogLoading, setDefectsCatalogLoading] = useState(false);
  const [defectsCatalogAttempt, setDefectsCatalogAttempt] = useState(0);
  const [pollError, setPollError] = useState(false);
  const [sectionsError, setSectionsError] = useState(false);
  const [sectionsAttempt, setSectionsAttempt] = useState(0);
  const [unlinkingIds, setUnlinkingIds] = useState<number[]>([]);
  const [pendingBulkAction, setPendingBulkAction] = useState<null | { label: string; run: () => void }>(null);
  const [pendingEditResultId, setPendingEditResultId] = useState<number | null>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const [linkDialogResultId, setLinkDialogResultId] = useState<number | null>(null);
  const [linkDefectId, setLinkDefectId] = useState('');
  const [linkType, setLinkType] = useState('found');
  const [isLinkingDefect, setIsLinkingDefect] = useState(false);

  // Cross-run flakiness, keyed by test case id
  const [flakiness, setFlakiness] = useState<Record<string, { runs: number; fails: number; flaky: boolean }>>({});

  // Inline / bulk save progress
  const [savingResultId, setSavingResultId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Bumped whenever results are mutated, to refresh backend-computed rollups
  const [derivedRefreshKey, setDerivedRefreshKey] = useState(0);
  const bumpDerived = () => {
    resultWriteVersion.current += 1;
    setDerivedRefreshKey((key) => key + 1);
  };
  // Server-side search term for the inline defect picker
  const [defectSearch, setDefectSearch] = useState('');

  // CI result import
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importFormat, setImportFormat] = useState<'auto' | 'junit' | 'ctrf'>('auto');
  const [importAutoCreate, setImportAutoCreate] = useState(false);
  const [importStrict, setImportStrict] = useState(false);
  const [importBuildId, setImportBuildId] = useState('');
  const [importCommitSha, setImportCommitSha] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<any>(null);

  // Prepare chart data. The result is memoised at the call site below — this
  // walks every result three times, and it used to re-run on every keystroke.
  const prepareChartData = () => {
    if (!testResults.length) {
      return { pieData: [], sectionData: [], trendData: [] };
    }

    // Calculate status counts - normalize status values
    const statusCounts = testResults.reduce((acc: any, result) => {
      const normalizedStatus = normalizeResultStatus(result.status);
      acc[normalizedStatus] = (acc[normalizedStatus] || 0) + 1;
      return acc;
    }, {});

    // Pie chart data
    const pieData = [
      { key: 'pass', name: t('passed'), value: statusCounts.pass || 0, color: '#10b981' },
      { key: 'fail', name: t('failed'), value: statusCounts.fail || 0, color: '#ef4444' },
      { key: 'block', name: t('blocked'), value: statusCounts.block || 0, color: '#f59e0b' },
      { key: 'skip', name: t('skipped'), value: statusCounts.skip || 0, color: '#64748b' },
      { key: 'not_started', name: t('notStarted'), value: statusCounts.not_started || 0, color: '#94a3b8' },
    ].filter(item => item.value > 0);

    // Bar chart data by section. Group on the same identity the results table
    // filters by (section ID, or a "no section" sentinel) so that clicking a
    // bar narrows the table to exactly the rows that bar represents. `filterValue`
    // is what the table's sectionFilter compares against; `name` is the label.
    const sectionMap = new Map<string, any>();
    testResults.forEach((result) => {
      const rawName = result.test_case?.section?.name?.trim();
      const filterValue = resultSectionKey(result);
      const normalizedStatus = normalizeResultStatus(result.status);

      let entry = sectionMap.get(filterValue);
      if (!entry) {
        entry = {
          name: rawName || t('noSection'),
          filterValue,
          pass: 0,
          fail: 0,
          block: 0,
          skip: 0,
          not_started: 0,
          total: 0,
        };
        sectionMap.set(filterValue, entry);
      }
      entry[normalizedStatus] = (entry[normalizedStatus] || 0) + 1;
      entry.total++;
    });
    const sectionData = Array.from(sectionMap.values());

    // Pass rate per section, expressed over executed results only (pending tests
    // aren't failures, so they must not drag the rate toward 0).
    sectionData.forEach(section => {
      const executed = section.total - section.not_started;
      section.passRate = executed > 0 ? Math.round((section.pass / executed) * 100) : 0;
    });

    // The trend shows how the pass rate evolved as tests were *executed*, with
    // one point per execution day. Tests that haven't run yet have no point on
    // the timeline. Aggregating by day (rather than per result) is what keeps the
    // chart stable: a calendar date appears exactly once, so it never shows two
    // conflicting values, and editing a result only moves it between day buckets
    // instead of reshuffling a positional index across the whole series.
    const executedResults = testResults.filter((result) => isResultComplete(result.status));
    const resultTimestamp = (result: any) => {
      // No updated_at fallback: editing an old result bumps updated_at and
      // would silently move its trend point to the edit day.
      const time = new Date(
        result.executed_at || result.created_at || testRun?.created_at || 0,
      ).getTime();
      return Number.isNaN(time) ? 0 : time;
    };

    // Bucket executed results by calendar day using a stable, locale-independent key.
    const dayBuckets = new Map<string, { time: number; label: string; passed: number; total: number }>();
    executedResults.forEach((result) => {
      const day = new Date(resultTimestamp(result));
      const dayKey = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      let bucket = dayBuckets.get(dayKey);
      if (!bucket) {
        bucket = { time: day.getTime(), label: day.toLocaleDateString(language), passed: 0, total: 0 };
        dayBuckets.set(dayKey, bucket);
      }
      bucket.total += 1;
      if (normalizeResultStatus(result.status) === 'pass') {
        bucket.passed += 1;
      }
    });

    const sortedDays = Array.from(dayBuckets.values()).sort((a, b) => a.time - b.time);
    let cumulativeTotal = 0;
    let cumulativePassed = 0;
    const trendData = sortedDays.map((bucket, index) => {
      cumulativeTotal += bucket.total;
      cumulativePassed += bucket.passed;
      return {
        // `order` is the unique X position (day sequence); `date` is the label.
        order: index + 1,
        date: bucket.label,
        passRate: cumulativeTotal > 0 ? Math.round((cumulativePassed / cumulativeTotal) * 100) : 0,
        totalTests: cumulativeTotal,
      };
    });

    return { pieData, sectionData, trendData };
  };
  
  // Load defect-linking coverage rollup for traceability reporting
  useEffect(() => {
    if (!runGlobalId) return;
    let cancelled = false;
    testRunsAPI.getDefectCoverage(runGlobalId)
      .then((data) => { if (!cancelled) setDefectCoverage(data); })
      .catch((err) => { console.error('Failed to load defect coverage:', err); });
    return () => { cancelled = true; };
  }, [runGlobalId, testResults.length, derivedRefreshKey]);

  // Load cross-run flakiness for the test cases in this run
  useEffect(() => {
    if (!runGlobalId) return;
    let cancelled = false;
    testRunsAPI.getFlakiness(runGlobalId)
      .then((data) => { if (!cancelled) setFlakiness(data || {}); })
      .catch((err) => { console.error('Failed to load flakiness:', err); });
    return () => { cancelled = true; };
  }, [runGlobalId, testResults.length, derivedRefreshKey]);

  // Load the project's defect catalog for inline defect linking.
  // Empty search → 100 most recent; otherwise server-side filtered (debounced).
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    const query = defectSearch.trim();
    const handle = window.setTimeout(() => {
      setDefectsCatalogLoading(true);
      setDefectsCatalogError(null);
      defectsAPI.getAll(parseInt(projectId), 0, 100, query ? { search: query } : {})
        .then((data) => { if (!cancelled) setDefectsCatalog(Array.isArray(data) ? data : []); })
        .catch((err) => {
          console.error('Failed to load defects catalog:', err);
          if (!cancelled) setDefectsCatalogError(t('failedToLoadDefects'));
        })
        .finally(() => { if (!cancelled) setDefectsCatalogLoading(false); });
    }, query ? 250 : 0);
    return () => { cancelled = true; window.clearTimeout(handle); };
  }, [projectId, defectSearch, defectsCatalogAttempt, t]);

  // Keep filter/search/sort/page state in the URL (shareable + survives reload)
  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    const sync = (key: string, value: string, fallback: string) => {
      if (value && value !== fallback) next.set(key, value);
      else next.delete(key);
    };
    sync('status', filter, 'all');
    sync('q', resultSearchQuery.trim(), '');
    sync('section', sectionFilter, 'all');
    sync('priority', priorityFilter, 'all');
    sync('assignee', assigneeFilter, 'all');
    sync('attention', attentionFilter, 'all');
    sync('sort', sortColumn || '', '');
    sync('dir', sortColumn ? sortDir : '', '');
    sync('page', page > 1 ? String(page) : '', '');
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });

  }, [filter, resultSearchQuery, sectionFilter, priorityFilter, assigneeFilter, attentionFilter, sortColumn, sortDir, page]);

  // Adopt URL changes from browser Back/Forward. The filter state above only
  // reads the URL on mount, so without this the next local sync would
  // silently overwrite the history entry the user navigated back to.
  // Values written by the sync effect above re-apply as identical state and
  // bail out, so this does not loop.
  useEffect(() => {
    setFilter(searchParams.get('status') || 'all');
    setResultSearchQuery(searchParams.get('q') || '');
    setSectionFilter(searchParams.get('section') || 'all');
    setPriorityFilter(searchParams.get('priority') || 'all');
    setAssigneeFilter(searchParams.get('assignee') || 'all');
    setAttentionFilter(searchParams.get('attention') || 'all');
    setSortColumn(searchParams.get('sort') || null);
    setSortDir(searchParams.get('dir') === 'desc' ? 'desc' : 'asc');
    setPage(Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1));
  }, [searchParams]);

  // Reset to the first page whenever the filter set changes (but not on mount,
  // so a page number provided in the URL survives the initial render). Also
  // prune the selection to rows still visible, so bulk actions never hit
  // filtered-out (invisible) results.
  const filterFingerprint = JSON.stringify([filter, resultSearchQuery, sectionFilter, priorityFilter, assigneeFilter, attentionFilter]);
  const previousFilters = useRef(filterFingerprint);
  useEffect(() => {
    if (previousFilters.current === filterFingerprint) return;
    previousFilters.current = filterFingerprint;
    setPage(1);
    const visibleIds = new Set(filteredResults.map((r) => r.id));
    setSelectedTestCasesForRemoval((prev) => prev.filter((rid) => visibleIds.has(rid)));

  }, [filterFingerprint]);

  const normalizeRunStatus = (status?: string | null) => (status || '').toLowerCase().replace(/[-\s]/g, '_');

  const isResultComplete = (status?: string | null) => {
    const normalizedStatus = normalizeRunStatus(status);
    return ['pass', 'passed', 'fail', 'failed', 'block', 'blocked', 'skip', 'skipped'].includes(normalizedStatus);
  };

  const getResultExecutorName = (result: any) => {
    const executor = result.executor;
    if (executor?.full_name || executor?.username || executor?.email) {
      return executor.full_name || executor.username || executor.email;
    }

    return t('notExecuted');
  };

  useEffect(() => {
    if (runIdLoading) {
      setLoading(true);
      return;
    }
    if (!id || !projectId || !Number.isFinite(runGlobalId)) {
      setError(getApiErrorMessage(resolutionError, t('testRunNotFound')));
      setLoading(false);
      return;
    }

    let cancelled = false;
    let inFlight = false;
    const loadData = async (initial: boolean) => {
      if (inFlight || (!initial && (document.hidden || pausePollingRef.current))) return;
      inFlight = true;
      const observedWriteVersion = resultWriteVersion.current;
      try {
        if (initial) setLoading(true);
        const testRunData = await testRunsAPI.getById(runGlobalId);
        if (cancelled) return;
        if (Number(testRunData.project_id) !== Number(projectId)) {
          setError(t('testRunNotFoundInProject'));
          return;
        }
        const testResultsData = await testResultsAPI.getAllPages(runGlobalId);
        if (cancelled || (!initial && (pausePollingRef.current || observedWriteVersion !== resultWriteVersion.current))) return;
        const fingerprint = JSON.stringify(testResultsData.map((result) => [
          result.id, result.status, result.retest_needed, result.updated_at, result.defect_links,
        ]));
        if (priorPollFingerprint.current !== fingerprint) {
          priorPollFingerprint.current = fingerprint;
          setDerivedRefreshKey((key) => key + 1);
        }
        setTestRun(testRunData);
        setTestResults(testResultsData);
        setError(null);
        setPollError(false);
      } catch (err) {
        if (cancelled) return;
        console.error('Failed to load test run data:', err);
        if (initial) setError(getApiErrorMessage(err, t('failedToLoadData')));
        else setPollError(true);
      } finally {
        inFlight = false;
        if (initial && !cancelled) setLoading(false);
      }
    };

    void loadData(true);
    const interval = setInterval(() => void loadData(false), 5000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [id, projectId, runGlobalId, runIdLoading, resolutionError, loadAttempt, t]);

  useEffect(() => {
    if (!shouldLoadUsers && !canWrite) return;
    let cancelled = false;
    usersAPI.getAll().then((rows) => {
      if (!cancelled) setUsers(rows);
    }).catch((err: unknown) => console.warn('Failed to load users for test run detail:', err));
    return () => { cancelled = true; };
  }, [shouldLoadUsers, canWrite]);

  // Load sections for chart data
  useEffect(() => {
    const loadSections = async () => {
      if (projectId) {
        try {
          const sectionsData = await sectionsAPI.getProjectSectionHierarchy(parseInt(projectId));
          const allSections: any[] = [];
          
          // Flatten sections from hierarchy
          const flattenSections = (hierarchy: any[]) => {
            hierarchy.forEach((item: any) => {
              if (item.sections) {
                item.sections.forEach((section: any) => {
                  allSections.push({
                    id: section.id,
                    name: section.name,
                    test_suite_id: item.test_suite?.id
                  });
                  if (section.subsections) {
                    const flattenSubsections = (subsections: any[], parentName: string) => {
                      subsections.forEach((sub: any) => {
                        allSections.push({
                          id: sub.id,
                          name: `${parentName} > ${sub.name}`,
                          test_suite_id: item.test_suite?.id
                        });
                        if (sub.subsections) {
                          flattenSubsections(sub.subsections, `${parentName} > ${sub.name}`);
                        }
                      });
                    };
                    flattenSubsections(section.subsections, section.name);
                  }
                });
              }
            });
          };
          
          flattenSections(sectionsData.hierarchy || []);
          setSections(allSections);
          setSectionsError(false);
        } catch (err) {
          console.error('Failed to load sections:', err);
          setSectionsError(true);
        }
      }
    };

    loadSections();
  }, [projectId, sectionsAttempt]);

  // Load the project's execution environments so a run can be pointed at one
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    environmentsAPI.getAll(parseInt(projectId))
      .then((data) => { if (!cancelled) setEnvironments(Array.isArray(data) ? data : []); })
      .catch((err) => {
        console.error('Failed to load environments:', err);
        if (!cancelled) toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToLoadData')), variant: 'destructive' });
      });
    return () => { cancelled = true; };
  }, [projectId]);

  // Load the project's test cases when the picker opens.
  //
  // Two things this must get right: the request has to be scoped to *this*
  // project (an unscoped call returns cases from every project the user can
  // read) and it has to walk every page (the API returns 100 rows by default,
  // which silently hid most of the catalogue). `testResults` is deliberately
  // not a dependency — the run polls every few seconds, and depending on it
  // re-fetched the whole catalogue on each tick; the already-in-run cases are
  // excluded at render time instead.
  useEffect(() => {
    if (!isAddTestCasesOpen || !projectId) return;
    const numericProjectId = parseInt(projectId, 10);
    if (!Number.isFinite(numericProjectId)) return;

    const controller = new AbortController();
    setIsLoadingAvailable(true);
    setAvailableCasesError(null);
    testCasesAPI.getAllPages(numericProjectId, { maxPages: Infinity, signal: controller.signal })
      .then((cases) => { if (!controller.signal.aborted) setAvailableTestCases(cases); })
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.error('Failed to load available test cases:', err);
        setAvailableTestCases([]);
        setAvailableCasesError(getApiErrorMessage(err, t('failedToLoadTestCasesForSelection')));
      })
      .finally(() => { if (!controller.signal.aborted) setIsLoadingAvailable(false); });
    return () => controller.abort();
  }, [isAddTestCasesOpen, projectId, availableCasesAttempt, t]);

  const normalizeStatusKey = (status?: string) => (status || '').toLowerCase().replace(/[-\s]/g, '_');

  const getStatusIcon = (status: string) => {
    const normalizedStatus = normalizeStatusKey(status);
    switch (normalizedStatus) {
      case 'pass':
      case 'passed':
      case 'completed':
        return <CheckCircle className="h-4 w-4 text-green-600" />;
      case 'fail':
      case 'failed':
      case 'cancelled':
        return <XCircle className="h-4 w-4 text-red-600" />;
      case 'block':
      case 'blocked':
        return <AlertCircle className="h-4 w-4 text-orange-600" />;
      case 'running':
      case 'in_progress':
        return <PlayCircle className="h-4 w-4 text-blue-600" />;
      case 'skip':
      case 'skipped':
        return <Clock className="h-4 w-4 text-gray-600" />;
      case 'pending':
      case 'not_started':
        return <Clock className="h-4 w-4 text-gray-400" />;
      default:
        return <Clock className="h-4 w-4 text-gray-600" />;
    }
  };

  const getStatusBadge = (status: string) => {
    const normalizedStatus = normalizeStatusKey(status);
    const variants: Record<string, string> = {
      pass: 'border border-green-200 bg-green-100 text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-300',
      passed: 'border border-green-200 bg-green-100 text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-300',
      completed: 'border border-emerald-200 bg-emerald-100 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
      fail: 'border border-red-200 bg-red-100 text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300',
      failed: 'border border-red-200 bg-red-100 text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300',
      cancelled: 'border border-red-200 bg-red-100 text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300',
      block: 'border border-orange-200 bg-orange-100 text-orange-800 dark:border-orange-800 dark:bg-orange-900/30 dark:text-orange-300',
      blocked: 'border border-orange-200 bg-orange-100 text-orange-800 dark:border-orange-800 dark:bg-orange-900/30 dark:text-orange-300',
      running: 'border border-blue-200 bg-blue-100 text-blue-800 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-300',
      in_progress: 'border border-blue-200 bg-blue-100 text-blue-800 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-300',
      skip: 'border border-slate-200 bg-slate-100 text-slate-800 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300',
      skipped: 'border border-slate-200 bg-slate-100 text-slate-800 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300',
      pending: 'border border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-400',
      not_started: 'border border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-400',
    };
    return variants[normalizedStatus] || 'border border-slate-200 bg-slate-100 text-slate-800 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300';
  };

  const formatStatusLabel = (status: string) => {
    const normalizedStatus = status.toLowerCase();
    const labels: Record<string, string> = {
      not_started: t('statusNotStarted'),
      pass: t('statusPassed'),
      passed: t('statusPassed'),
      fail: t('statusFailed'),
      failed: t('statusFailed'),
      block: t('statusBlocked'),
      blocked: t('statusBlocked'),
      skip: t('statusSkipped'),
      skipped: t('statusSkipped'),
      pending: t('statusPending'),
      in_progress: t('statusInProgress'),
      running: t('testRunStatusRunning'),
      completed: t('statusCompleted'),
      cancelled: t('cancelled'),
    };
    return labels[normalizedStatus] || status.replace(/[-_]/g, ' ');
  };

  const formatPriorityLabel = (priority?: string | null) => {
    const key = String(priority || 'medium').toLowerCase();
    return ['low', 'medium', 'high', 'critical', 'urgent'].includes(key) ? t(key) : (priority || t('medium'));
  };

  const getPriorityBadge = (priority: string) => {
    const variants: Record<string, string> = {
      low: 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400',
      medium: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400',
      high: 'bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400',
      critical: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400',
    };
    return variants[priority] || 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400';
  };

  const PRIORITY_ORDER: Record<string, number> = { low: 0, medium: 1, high: 2, critical: 3 };

  const handleSort = (col: string) => {
    if (sortColumn === col) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortColumn(col);
      setSortDir('asc');
    }
  };

  // --- Row-level defect / flakiness helpers --------------------------------
  const getResultDefectLinks = (result: any): any[] =>
    Array.isArray(result?.defect_links) ? result.defect_links : [];
  const isFailedOrBlocked = (result: any) =>
    ['fail', 'block'].includes(normalizeRunStatus(result?.status));
  const isUnlinkedFailure = (result: any) =>
    isFailedOrBlocked(result)
    && getResultDefectLinks(result).length === 0
    && !String(result?.defect_link || '').trim();
  const getFlakiness = (result: any) =>
    result?.test_case_id != null ? flakiness[String(result.test_case_id)] : undefined;

  // Facet option lists derived from the loaded results
  const sectionOptions = useMemo(() => {
    const names = new Map<string, string>();
    testResults.forEach((result) => names.set(resultSectionKey(result), result.test_case?.section?.name || t('noSection')));
    return [...names].sort((a, b) => a[1].localeCompare(b[1], language));
  }, [testResults, t, language]);
  const assigneeOptions = useMemo(() => {
    const ids = new Set<string>();
    let hasUnassigned = false;
    testResults.forEach((r) => {
      if (r.executed_by) ids.add(String(r.executed_by));
      else hasUnassigned = true;
    });
    return { ids: Array.from(ids), hasUnassigned };
  }, [testResults]);

  const filteredResults = useMemo(() => testResults.filter(result => {
    const resultStatus = normalizeResultStatus(result.status);
    if (filter !== 'all' && resultStatus !== normalizeResultStatus(filter)) return false;

    // Faceted filters
    if (sectionFilter !== 'all' && resultSectionKey(result) !== sectionFilter &&
      result.test_case?.section?.name !== sectionFilter) return false;
    if (priorityFilter !== 'all' && (result.test_case?.priority || 'medium') !== priorityFilter) return false;
    if (assigneeFilter !== 'all') {
      const execId = result.executed_by ? String(result.executed_by) : 'unassigned';
      if (execId !== assigneeFilter) return false;
    }

    // Quick "needs attention" filters
    if (attentionFilter === 'untested' && isResultComplete(result.status)) return false;
    if (attentionFilter === 'failed_no_defect' && !isUnlinkedFailure(result)) return false;
    if (attentionFilter === 'retest' && !result.retest_needed) return false;

    // Free-text search
    const normalizedQuery = resultSearchQuery.trim().toLowerCase();
    if (!normalizedQuery) return true;

    const searchableFields = [
      result.test_case?.title,
      result.test_case?.project_seq ? `tc-${result.test_case.project_seq}` : '',
      result.test_case_id ? `tc-${result.test_case_id}` : '',
      result.test_case?.section?.name,
      result.test_case?.priority,
      result.comments,
      result.actual_result,
      result.logs,
      result.blocker_reason,
      getResultExecutorName(result),
      formatStatusLabel(result.status),
      ...getResultDefectLinks(result).map((link: any) => link?.defect?.defect_id),
    ];

    return searchableFields.some((field) =>
      String(field || '').toLowerCase().includes(normalizedQuery)
    );
  }), [testResults, filter, sectionFilter, priorityFilter, assigneeFilter, attentionFilter, resultSearchQuery, flakiness, testRun?.assignee, t]);

  const sortedFilteredResults = useMemo(() => (sortColumn
    ? [...filteredResults].sort((a, b) => {
        const dir = sortDir === 'asc' ? 1 : -1;
        switch (sortColumn) {
          case 'testCase':
            return dir * (a.test_case?.title || '').localeCompare(b.test_case?.title || '', language);
          case 'section':
            return dir * (a.test_case?.section?.name || '').localeCompare(b.test_case?.section?.name || '', language);
          case 'priority': {
            const pa = PRIORITY_ORDER[a.test_case?.priority || 'medium'] ?? 1;
            const pb = PRIORITY_ORDER[b.test_case?.priority || 'medium'] ?? 1;
            return dir * (pa - pb);
          }
          case 'status': {
            const STATUS_ORDER = ['not_started', 'pass', 'fail', 'block', 'skip'];
            const rank = (s?: string | null) => { const i = STATUS_ORDER.indexOf(normalizeResultStatus(s)); return i === -1 ? STATUS_ORDER.length : i; };
            return dir * (rank(a.status) - rank(b.status));
          }
          case 'executedBy':
            return dir * getResultExecutorName(a).localeCompare(getResultExecutorName(b), language);
          case 'executedAt':
            return dir * (new Date(a.executed_at || 0).getTime() - new Date(b.executed_at || 0).getTime());
          case 'duration':
            return dir * ((Number(a.execution_time) || 0) - (Number(b.execution_time) || 0));
          case 'defects':
            return dir * (getResultDefectLinks(a).length - getResultDefectLinks(b).length);
          default:
            return 0;
        }
      })
    : filteredResults), [filteredResults, sortColumn, sortDir]);

  // Pagination over the filtered + sorted results
  const totalPages = Math.max(1, Math.ceil(sortedFilteredResults.length / PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const pagedResults = sortedFilteredResults.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  // Fold the display clamp back into state so a page number that no longer
  // exists doesn't linger in the URL and reappear on reload.
  useEffect(() => {
    if (!loading && page !== currentPage) setPage(currentPage);
  }, [loading, page, currentPage]);

  // How much of the *current page* is selected — drives the header checkbox.
  const selectedPageCount = useMemo(() => {
    const selected = new Set(selectedTestCasesForRemoval);
    return pagedResults.reduce((count, r) => (selected.has(r.id) ? count + 1 : count), 0);
  }, [pagedResults, selectedTestCasesForRemoval]);

  const statusCounts = testResults.reduce((acc: any, result) => {
    const normalizedStatus = normalizeRunStatus(result.status) || 'not_started';
    acc[normalizedStatus] = (acc[normalizedStatus] || 0) + 1;
    return acc;
  }, {});
  
  const totalTests = testResults.length;
  const passedTests = (statusCounts.pass || 0) + (statusCounts.passed || 0);
  const failedTests = (statusCounts.fail || 0) + (statusCounts.failed || 0);
  const blockedTests = (statusCounts.block || 0) + (statusCounts.blocked || 0);
  const skippedTests = (statusCounts.skip || 0) + (statusCounts.skipped || 0);
  const notStartedTests = (statusCounts.not_started || 0) + (statusCounts.pending || 0);
  const unlinkedFailureCount = testResults.filter(isUnlinkedFailure).length;
  const retestCount = testResults.filter((r) => r.retest_needed).length;
  const flakyCount = testResults.filter((r) => getFlakiness(r)?.flaky).length;
  const executedTests = passedTests + failedTests + blockedTests + skippedTests;
  const passRate = executedTests > 0 ? Math.round((passedTests / executedTests) * 100) : 0;
  const totalExecutionSeconds = testResults.reduce((total, result) => total + (normalizeResultStatus(result.status) === 'not_started' ? 0 : (Number(result.execution_time) || 0)), 0);
  const timedCompletedResults = testResults.filter((result) => isResultComplete(result.status) && result.execution_time != null);
  const averageExecutionSeconds = timedCompletedResults.length
    ? Math.round(timedCompletedResults.reduce((total, result) => total + Number(result.execution_time), 0) / timedCompletedResults.length)
    : 0;
  const { pieData, sectionData, trendData } = useMemo(
    prepareChartData,
    [testResults, testRun?.created_at, language, t],
  );
  const runDescription = testRun?.description?.trim() || t('noDescriptionProvided');
  // Add/Import/Reset are canWrite, Delete is canDelete, Export/View always show.
  const headerActionCount = (canWrite ? 3 : 0) + 2 + (canDelete ? 1 : 0);
  const formattedCreatedDate = testRun?.created_at
    ? formatDateTime(testRun.created_at)
    : t('notAvailableShort');
  const formattedUpdatedDate = testRun?.updated_at
    ? formatDateTime(testRun.updated_at)
    : t('notAvailableShort');
  const formattedRunStatus = testRun?.status
    ? formatStatusLabel(testRun.status)
    : t('notAvailableShort');

  const refreshRun = async () => {
    try {
      setTestRun(await testRunsAPI.getById(runGlobalId));
    } catch (err) {
      console.error('Failed to refresh test run:', err);
    }
  };

  // Reload the run after any change that adds or removes rows.
  const reloadResults = async () => {
    const updatedTestResults = await testResultsAPI.getAllPages(runGlobalId);
    await commitResults(updatedTestResults);
  };

  // Handle adding/removing test cases. Each case is created independently and
  // settled separately: one rejection (a case deleted meanwhile, a duplicate)
  // must not discard the ones that succeeded, and the user needs to be told
  // exactly how many landed.
  const handleAddTestCases = async () => {
    if (!canWrite || isLoadingAvailable || availableCasesError) return;
    if (selectedTestCasesToAdd.length === 0) {
      setIsAddTestCasesOpen(false);
      return;
    }
    if (isAddingTestCases) return; // re-entry guard against double-submit
    if (!Number.isFinite(runGlobalId)) return; // seq -> id not resolved yet

    setIsAddingTestCases(true);
    try {
      const outcomes = await Promise.allSettled(
        selectedTestCasesToAdd.map(testCaseId =>
          testResultsAPI.create({
            test_run_id: runGlobalId,
            test_case_id: testCaseId,
            status: 'not_started',
            actual_result: undefined,
            comments: undefined,
            execution_time: undefined,
            executed_by: undefined,
          })
        ),
      );
      const added = outcomes.filter((o) => o.status === 'fulfilled').length;
      const failed = outcomes.length - added;

      if (failed === 0) {
        toast({ title: t('success'), description: t('testCasesAddedToRun', { count: added }) });
        setIsAddTestCasesOpen(false);
        setSelectedTestCasesToAdd([]);
        setSearchTestCases('');
        setCollapsedSections(new Set());
      } else {
        // Keep the dialog open with only the failures still selected, so the
        // user can see what didn't land and retry just those.
        const failedIds = selectedTestCasesToAdd.filter((_, i) => outcomes[i].status === 'rejected');
        setSelectedTestCasesToAdd(failedIds);
        toast({
          title: t('error'),
          description: t('testCasesAddedPartial', { ok: added, failed }),
          variant: 'destructive',
        });
      }
      await reloadResults();
    } catch (err) {
      console.error('Failed to add test cases:', err);
      toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToAddTestCases')), variant: 'destructive' });
    } finally {
      setIsAddingTestCases(false);
    }
  };

  const handleRemoveTestCases = async () => {
    if (selectedTestCasesForRemoval.length === 0) return;
    if (isRemovingResults) return;

    setIsRemovingResults(true);
    try {
      // Only rows that still exist: selection ids can outlive a poll refresh
      // that deleted them, and acting on phantoms only produces failures.
      const targets = selectedResults().map((r) => r.id);
      if (targets.length === 0) return;
      const outcomes = await Promise.allSettled(targets.map((resultId) => testResultsAPI.delete(resultId)));
      const removed = outcomes.filter((o) => o.status === 'fulfilled').length;
      const failed = outcomes.length - removed;

      // Keep only the rows that failed selected, so a retry targets just those.
      setSelectedTestCasesForRemoval(targets.filter((_, i) => outcomes[i].status === 'rejected'));
      if (failed === 0) setIsRemoveDialogOpen(false);

      if (failed === 0) {
        toast({ title: t('success'), description: t('testResultsRemoved', { count: removed }) });
      } else {
        toast({
          title: t('error'),
          description: t('testResultsRemovedPartial', { ok: removed, failed }),
          variant: 'destructive',
        });
      }
      await reloadResults();
    } catch (err) {
      console.error('Failed to remove test cases:', err);
      toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToUpdateResult')), variant: 'destructive' });
    } finally {
      setIsRemovingResults(false);
    }
  };

  const handleSelectTestCaseForRemoval = (resultId: number) => {
    setSelectedTestCasesForRemoval(prev => 
      prev.includes(resultId) 
        ? prev.filter(id => id !== resultId)
        : [...prev, resultId]
    );
  };

  // Handle chart clicks for filtering
  const handleChartClick = (filterData: any) => {
    if (filterData.type === 'status') {
      // Pie slices carry their stable status key (`key`/`status` on the datum,
      // surfaced by recharts as `payload`); never map the localized label.
      const rawValue = filterData.payload?.key ?? filterData.payload?.status ?? filterData.key ?? filterData.status ?? filterData.value;
      const mappedStatus = normalizeResultStatus(typeof rawValue === 'string' ? rawValue : '');
      // Toggle like the section chart: clicking the active slice clears it.
      setFilter((prev) => (prev === mappedStatus ? 'all' : mappedStatus));
    } else if (filterData.type === 'section' && filterData.value) {
      // Toggle the table's section facet so a second click clears it
      setSectionFilter((prev) => (prev === filterData.value ? 'all' : filterData.value));
    }
  };

  // Handle inline editing
  const [editingResult, setEditingResult] = useState<number | null>(null);
  const [editValues, setEditValues] = useState<Record<number, any>>({});

  // Keep the poll's stand-down flag in sync with the states whose local data a
  // background refresh would silently discard.
  pausePollingRef.current = editingResult !== null
    || savingResultId !== null
    || bulkBusy
    || isAddTestCasesOpen
    || isRemovingResults
    || isRenamingName
    || isResettingTime
    || isImporting
    || isDeletingRun
    || isAssigningRun
    || isSettingEnvironment
    || isLinkingDefect;

  const handleEdit = (resultId: number, field: string, value: any) => {
    setEditingResult(resultId);
    setEditValues(prev => ({ ...prev, [resultId]: { ...prev[resultId], [field]: value } }));
  };

  const isEditingRowDirty = (rowId: number) => {
    const pending = editValues[rowId];
    if (!pending) return false;
    const base = testResults.find((r) => r.id === rowId);
    if (!base) return false;
    return Object.entries(pending).some(([field, value]) => {
      const original = field === 'executed_by' ? (base.executed_by?.toString() ?? 'unassigned') : (base as any)[field];
      return String(value ?? '') !== String(original ?? '');
    });
  };

  const requestStartEdit = (resultId: number) => {
    if (editingResult !== null && editingResult !== resultId && isEditingRowDirty(editingResult)) {
      setPendingEditResultId(resultId);
      return;
    }
    setEditingResult(resultId);
  };

  const handleSave = async (resultId: number) => {
    if (!canWrite || savingResultId !== null) return;
    const result = testResults.find((item) => item.id === resultId);
    const pendingValues = editValues[resultId];

    if (!result || !pendingValues) {
      setEditingResult(null);
      return;
    }

    setSavingResultId(resultId);
    try {
      const payload = { ...pendingValues };
      if (pendingValues.executed_by !== undefined) {
        payload.executed_by = pendingValues.executed_by === 'unassigned' ? null : Number(pendingValues.executed_by);
      }
      const updatedResult = await testResultsAPI.update(resultId, payload);
      const updatedTestResults = testResults.map((item) =>
        String(item.id) === String(resultId) ? { ...item, ...updatedResult } : item
      );

      await commitResults(updatedTestResults);
      setEditValues((prev) => {
        const nextValues = { ...prev };
        delete nextValues[resultId];
        return nextValues;
      });
      setEditingResult(null);
    } catch (err) {
      console.error('Failed to update test result:', err);
      toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToUpdateResult')), variant: 'destructive' });
    } finally {
      setSavingResultId(null);
    }
  };

  // Show accepted result writes even if refreshing the header fails.
  const commitResults = async (updatedTestResults: TestResult[]) => {
    setTestResults(updatedTestResults);
    bumpDerived();
    await refreshRun();
  };

  const selectedResults = () => testResults.filter((r) => selectedTestCasesForRemoval.includes(r.id));

  // One-click status change straight from the table
  const quickUpdateStatus = async (result: any, status: string) => {
    if (!canWrite || savingResultId !== null || bulkBusy ||
      normalizeResultStatus(result.status) === normalizeResultStatus(status)) return;
    setSavingResultId(result.id);
    try {
      const normalizedNewStatus = normalizeResultStatus(status);
      const payload: Record<string, unknown> = { status, retest_needed: false };
      if (normalizedNewStatus === 'not_started') {
        payload.execution_time = null;
      } else if (currentUser?.id != null) {
        payload.executed_by = currentUser.id;
      }
      const updated = await testResultsAPI.update(Number(result.id), payload);
      await commitResults(testResults.map((item) => (item.id === result.id ? { ...item, ...updated } : item)));
    } catch (err) {
      console.error('Failed to update status:', err);
      toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToUpdateResult')), variant: 'destructive' });
    } finally {
      setSavingResultId(null);
    }
  };

  // Bulk operations on the selected rows. Each row is updated independently so a
  // single failure doesn't discard the rows that succeeded.
  const runBulk = async (buildPayload: (result: any) => any) => {
    const targets = selectedResults();
    if (!canWrite || bulkBusy || savingResultId !== null || targets.length === 0) return;
    setBulkBusy(true);
    try {
      const outcomes = await Promise.allSettled(
        targets.map((r) => testResultsAPI.update(Number(r.id), buildPayload(r))),
      );
      const succeeded = outcomes
        .filter((o): o is PromiseFulfilledResult<any> => o.status === 'fulfilled')
        .map((o) => o.value);
      const failed = outcomes.length - succeeded.length;

      if (succeeded.length > 0) {
        const byId = new Map(succeeded.map((u: any) => [u.id, u]));
        await commitResults(testResults.map((r) => (byId.has(r.id) ? { ...r, ...byId.get(r.id) } : r)));
      }
      // Keep only the rows that failed selected, so the user can retry them
      const failedIds = new Set(
        targets.filter((_, i) => outcomes[i].status === 'rejected').map((r) => r.id),
      );
      setSelectedTestCasesForRemoval((prev) => prev.filter((rid) => failedIds.has(rid)));

      if (failed === 0) {
        toast({ title: t('success'), description: t('bulkUpdateApplied', { count: succeeded.length }) });
      } else {
        toast({
          title: t('error'),
          description: t('bulkUpdatePartial', { ok: succeeded.length, failed }),
          variant: 'destructive',
        });
      }
    } catch (err) {
      console.error('Bulk update failed:', err);
      toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToUpdateResult')), variant: 'destructive' });
    } finally {
      setBulkBusy(false);
    }
  };

  const bulkUpdateStatus = (status: string) => runBulk(() => ({ status }));
  const bulkAssign = (userId: string) =>
    runBulk(() => ({ executed_by: userId ? parseInt(userId, 10) : null }));
  const bulkMarkRetest = () => runBulk(() => ({ retest_needed: true }));

  // Inline defect linking
  const openLinkDialog = (resultId: number) => {
    setLinkDialogResultId(resultId);
    setLinkDefectId('');
    setLinkType('found');
    setDefectSearch('');
  };

  // The result the Link Defect dialog is acting on, used to show which test case
  // the defect is being attached to.
  const linkTargetResult = linkDialogResultId !== null
    ? testResults.find((result) => result.id === linkDialogResultId) || null
    : null;

  const refreshResultLinks = async (resultId: number) => {
    const links = await testResultsAPI.getDefectLinks(resultId);
    setTestResults((prev) => prev.map((r) => (r.id === resultId ? { ...r, defect_links: links } : r)));
    // Linking/unlinking changes the run's defect-coverage rollup
    bumpDerived();
  };

  const handleLinkDefectSave = async () => {
    if (!canWrite || !linkDialogResultId || !linkDefectId || isLinkingDefect) return;
    setIsLinkingDefect(true);
    try {
      const link = await testResultsAPI.linkDefect(linkDialogResultId, {
        defect_id: parseInt(linkDefectId, 10),
        link_type: linkType,
      });
      setTestResults((rows) => rows.map((row) => row.id === linkDialogResultId ? {
        ...row,
        defect_links: [...(row.defect_links ?? []).filter((entry) => entry.id !== link.id), link],
      } : row));
      bumpDerived();
      toast({ title: t('success'), description: t('defectLinkedSuccessfully') });
      setLinkDialogResultId(null);
    } catch (err) {
      console.error('Failed to link defect:', err);
      toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToLinkDefect')), variant: 'destructive' });
    } finally {
      setIsLinkingDefect(false);
    }
  };

  const handleUnlinkDefect = async (result: any, linkId: number) => {
    if (!canWrite || unlinkingIds.includes(linkId)) return;
    setUnlinkingIds((prev) => [...prev, linkId]);
    try {
      await testResultsAPI.unlinkDefect(result.id, linkId);
      await refreshResultLinks(result.id);
      toast({ title: t('success'), description: t('defectUnlinkedSuccessfully') });
    } catch (err) {
      console.error('Failed to unlink defect:', err);
      toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToUnlinkDefect')), variant: 'destructive' });
    } finally {
      setUnlinkingIds((prev) => prev.filter((id) => id !== linkId));
    }
  };

  // Jump straight into the next not-yet-executed test case
  const runNextUntested = () => {
    const next = sortedFilteredResults.find((r) => !isResultComplete(r.status))
      || testResults.find((r) => !isResultComplete(r.status));
    if (next?.test_case_id) {
      // Link by the case's per-project seq (the URL identity); fall back to the
      // global id only when the seq is unavailable. Passing the global id where a
      // seq is expected mis-resolves to a different case when they collide.
      navigate(`/projects/${projectId}/test-runs/${id}/test-cases/${next.test_case?.project_seq ?? next.test_case_id}`);
    }
  };

  // Compact relative timestamp ("3m ago", "2h ago", …)
  const relativeTime = (dateStr?: string | null) => {
    if (!dateStr) return null;
    const then = new Date(dateStr).getTime();
    if (Number.isNaN(then)) return null;
    const mins = Math.round((Date.now() - then) / 60000);
    if (mins < 1) return t('justNow');
    if (mins < 60) return t('minutesAgoShort', { count: mins });
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return t('hoursAgoShort', { count: hrs });
    const days = Math.round(hrs / 24);
    if (days < 30) return t('daysAgoShort', { count: days });
    return new Date(dateStr).toLocaleDateString(language);
  };

  // Handle View Reports and Export Results
  const handleViewReports = () => {
    // Navigate to dedicated report page
    navigate(`/projects/${projectId}/test-runs/${id}/report`);
  };

  // RFC 4180 escape: wrap in quotes, double inner quotes. Also defuse CSV
  // formula injection by prefixing a single quote when a value starts with a
  // character spreadsheets treat as a formula opener.
  const csvCell = (value: unknown): string => {
    if (value === null || value === undefined) return '""';
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) {
      text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
  };

  const handleExportResults = () => {
    if (!testRun) return;

    const statusLabel = (status?: string): string => {
      const key = normalizeStatusKey(status);
      const labels: Record<string, string> = {
        pass: t('passed'),
        passed: t('passed'),
        fail: t('failed'),
        failed: t('failed'),
        block: t('blocked'),
        blocked: t('blocked'),
        skip: t('skipped'),
        skipped: t('skipped'),
        not_started: t('notStarted'),
        pending: t('notStarted'),
      };
      return labels[key] || status || '';
    };

    const headers = [
      t('testCaseId'),
      t('testCaseTitle'),
      t('section'),
      t('priority'),
      t('status'),
      t('executedBy'),
      t('executedAt'),
      t('duration'),
      t('comments'),
    ];

    // Export exactly what the table is showing: filtering the view and then
    // exporting the unfiltered set silently hands back the wrong document.
    const rows = sortedFilteredResults.map((result) => [
      // The per-project sequence is the id shown everywhere else in the UI;
      // exporting the global id produces a CSV nobody can cross-reference.
      result.test_case_id != null ? `TC-${result.test_case?.project_seq ?? result.test_case_id}` : '',
      result.test_case?.title || '',
      result.test_case?.section?.name || '',
      result.test_case?.priority || '',
      statusLabel(result.status),
      getResultExecutorName(result),
      result.executed_at || '',
      result.execution_time != null
        ? formatDurationSeconds(result.execution_time, t)
        : '',
      result.comments || '',
    ]);

    // RFC 4180: CRLF line breaks, every field quoted. Prepend a UTF-8 BOM so
    // Excel on Windows renders non-ASCII (Persian/Arabic) test case titles
    // correctly instead of as mojibake.
    const csvBody = [headers, ...rows]
      .map((row) => row.map(csvCell).join(','))
      .join('\r\n');
    const csvContent = '﻿' + csvBody + '\r\n';

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `test-run-${testRun.project_seq ?? testRun.id}-results.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    toast({
      title: t('exportCompleted'),
      description: rows.length === totalTests
        ? t('resultsExportedSuccessfully', { count: String(rows.length) })
        : t('exportedFilteredResults', { count: String(rows.length) }),
    });
  };

  const handleCancel = (resultId: number) => {
    setEditingResult(null);
    setEditValues(prev => {
      const newValues = { ...prev };
      delete newValues[resultId];
      return newValues;
    });
  };

  const handleResetTime = async () => {
    if (!canWrite || !runGlobalId || isResettingTime) return;

    try {
      setIsResettingTime(true);
      await testRunsAPI.resetTime(runGlobalId);
      resultWriteVersion.current += 1;
      setIsResetTimeDialogOpen(false);
      
      // Reload test run and results to get updated data
      const [updatedTestRun, updatedTestResults] = await Promise.all([
        testRunsAPI.getById(runGlobalId),
        testResultsAPI.getAllPages(runGlobalId)
      ]);
      
      setTestRun(updatedTestRun);
      setTestResults(updatedTestResults);

      toast({
        title: t('success'),
        description: t('testRunTimeResetSuccess'),
      });
    } catch (error) {
      console.error('Failed to reset test run time:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToResetTestRunTime')),
        variant: 'destructive',
      });
    } finally {
      setIsResettingTime(false);
    }
  };

  const handleDeleteRun = async () => {
    if (!canDelete || !runGlobalId || isDeletingRun) return;

    try {
      setIsDeletingRun(true);
      await testRunsAPI.delete(runGlobalId);
      toast({
        title: t('success'),
        description: t('testRunDeletedSuccessfully'),
      });
      if (mountedRef.current) navigate(`/projects/${projectId}/test-runs`);
    } catch (error) {
      console.error('Failed to delete test run:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToDeleteTestRun')),
        variant: 'destructive',
      });
    } finally {
      setIsDeletingRun(false);
    }
  };

  const resetImportDialog = () => {
    setImportFile(null);
    setImportFormat('auto');
    setImportAutoCreate(false);
    setImportStrict(false);
    setImportBuildId('');
    setImportCommitSha('');
    setImportSummary(null);
  };

  const handleImportResults = async () => {
    if (!canWrite || !runGlobalId || !importFile || isImporting || importSummary) return;
    try {
      setIsImporting(true);
      setImportSummary(null);
      const summary = await testRunsAPI.importResults(runGlobalId, importFile, {
        format: importFormat === 'auto' ? undefined : importFormat,
        autoCreate: importAutoCreate,
        strict: importStrict,
        buildId: importBuildId,
        commitSha: importCommitSha,
      });
      setImportSummary(summary);

      // Reload run + results so the table reflects the new statuses.
      toast({
        title: t('importCompleted'),
        description: t('importResultsSummary', {
          matched: String(summary.matched ?? 0),
          unmatched: String(summary.unmatched ?? 0),
        }),
      });
      await reloadResults();
    } catch (error) {
      // Strict-mode failures roll back but return the full summary in the
      // error detail — surface it in the dialog instead of discarding it.
      const detail = (error as any)?.response?.data?.detail;
      if (detail && typeof detail === 'object' && detail.summary) {
        setImportSummary({ ...detail.summary, format: detail.summary.format ?? (importFormat === 'auto' ? '' : importFormat) });
      }
      console.error('Failed to import results:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToImportResults')),
        variant: 'destructive',
      });
    } finally {
      setIsImporting(false);
    }
  };

  const getUserDisplayName = (userId?: number | null) => {
    if (!userId) return t('unassigned');
    const assignee = users.find((user) => Number(user.id) === Number(userId));
    return assignee?.full_name || assignee?.username || assignee?.email || t('unknown');
  };

  const handleAssignRun = async (value: string) => {
    if (!canWrite || isAssigningRun || !runGlobalId) return;

    const nextAssigneeId = value === 'unassigned' ? null : parseInt(value, 10);
    const normalizedId = Number.isInteger(nextAssigneeId) ? nextAssigneeId : null;
    const prevAssignedTo = testRun?.assigned_to ?? null;
    if (normalizedId === prevAssignedTo) return;

    // Optimistically reflect the choice so the field doesn't flicker back to the
    // old value while the request is in flight.
    setTestRun((prev: any) => (prev ? { ...prev, assigned_to: normalizedId } : prev));

    try {
      setIsAssigningRun(true);
      const updatedRun = await testRunsAPI.assign(runGlobalId, normalizedId);
      setTestRun((prev: any) => ({ ...prev, ...updatedRun }));
    } catch (error) {
      console.error('Failed to assign test run:', error);
      toast({ title: t('error'), description: getApiErrorMessage(error, t('failedToAssignTestRun')), variant: 'destructive' });
      // Revert the optimistic change if the server rejected it.
      setTestRun((prev: any) => (prev ? { ...prev, assigned_to: prevAssignedTo } : prev));
    } finally {
      setIsAssigningRun(false);
    }
  };

  const handleSetEnvironment = async (value: string) => {
    if (!canWrite || isSettingEnvironment || !runGlobalId) return;

    const nextEnvironmentId = value === 'none' ? null : parseInt(value, 10);
    const normalizedId = Number.isInteger(nextEnvironmentId) ? nextEnvironmentId : null;
    const prevEnvironmentId = testRun?.environment_id ?? null;
    if (normalizedId === prevEnvironmentId) return;

    // Optimistically reflect the choice so the field doesn't flicker back to the
    // old value while the request is in flight.
    setTestRun((prev: any) => (prev ? { ...prev, environment_id: normalizedId } : prev));

    try {
      setIsSettingEnvironment(true);
      const updatedRun = await testRunsAPI.update(runGlobalId, { environment_id: normalizedId });
      setTestRun((prev: any) => ({ ...prev, ...updatedRun }));
    } catch (error) {
      console.error('Failed to set test run environment:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToSetEnvironment')),
        variant: 'destructive',
      });
      // Revert the optimistic change if the server rejected it.
      setTestRun((prev: any) => (prev ? { ...prev, environment_id: prevEnvironmentId } : prev));
    } finally {
      setIsSettingEnvironment(false);
    }
  };

  const startRenameName = () => {
    setRenameNameValue(testRun?.name ?? '');
    setIsRenamingName(true);
  };

  const cancelRenameName = () => {
    setIsRenamingName(false);
    setRenameNameValue('');
    setIsSavingName(false);
  };

  const handleSaveName = async () => {
    const trimmed = renameNameValue.trim();
    if (!trimmed || trimmed.length > 200) {
      toast({ title: t('error'), description: t('testRunNameRequired'), variant: 'destructive' });
      return;
    }
    if (trimmed === testRun?.name) {
      cancelRenameName();
      return;
    }
    if (!runGlobalId) return;

    setIsSavingName(true);
    try {
      const updatedRun = await testRunsAPI.update(runGlobalId, { name: trimmed });
      setTestRun(prev => (prev ? { ...prev, ...updatedRun } : prev));
      setIsRenamingName(false);
      setRenameNameValue('');
      toast({ title: t('success'), description: t('testRunRenamed') });
    } catch (err) {
      console.error('Failed to rename test run:', err);
      toast({ title: t('error'), description: getApiErrorMessage(err, t('testRunRenameFailed')), variant: 'destructive' });
    } finally {
      setIsSavingName(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center space-x-4 rtl:space-x-reverse">
          <Button variant="ghost" size="sm" onClick={() => navigate(`/projects/${projectId}/test-runs`)}>
            <ArrowLeft className={`h-4 w-4 ${isRTL ? 'ml-2 rotate-180' : 'mr-2'}`} />
            {t('backToTestRuns')}
          </Button>
        </div>
        <div className="animate-pulse" role="status" aria-label={t('loading')}>
          <div className="h-8 bg-gray-200 rounded w-1/3 mb-4"></div>
          <div className="h-4 bg-gray-200 rounded w-1/2 mb-8"></div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="h-24 bg-gray-200 rounded"></div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error || !testRun) {
    return (
      <div className="space-y-6">
        <div className="flex items-center space-x-4 rtl:space-x-reverse">
          <Button variant="ghost" size="sm" onClick={() => navigate(`/projects/${projectId}/test-runs`)}>
            <ArrowLeft className={`h-4 w-4 ${isRTL ? 'ml-2 rotate-180' : 'mr-2'}`} />
            {t('backToTestRuns')}
          </Button>
        </div>
        <div className="space-y-3 text-center py-12" role="alert">
          <h2 className="text-2xl font-semibold text-gray-900 mb-2">
             {t('testRunNotFound')}
          </h2>
           <p className="text-gray-600">
             {error || t('testRunNotFoundDescription')}
           </p>
           <Button type="button" variant="outline" onClick={() => {
             if (resolutionError) retryResolution();
             else setLoadAttempt((attempt) => attempt + 1);
           }}>
             {t('retry')}
           </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {pollError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
          <span>{t('failedToLoadData')}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => setLoadAttempt((a) => a + 1)}>{t('retry')}</Button>
        </div>
      )}
      {/* Header */}
      <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-linear-to-br from-white via-cyan-50 to-slate-100 p-5 text-slate-950 shadow-xl shadow-slate-200/70 dark:border-slate-800 dark:from-slate-950 dark:via-slate-900 dark:to-blue-950 dark:text-white dark:shadow-black/30 sm:p-6">
        <div className="pointer-events-none absolute -top-24 h-56 w-56 rounded-full bg-cyan-300/40 blur-3xl dark:bg-cyan-400/20 ltr:right-10 rtl:left-10" />
        <div className="pointer-events-none absolute -bottom-24 h-56 w-56 rounded-full bg-amber-200/40 blur-3xl dark:bg-amber-300/10 ltr:left-10 rtl:right-10" />

        <div className="relative flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
          <div className="min-w-0 flex-1 space-y-4">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(`/projects/${projectId}/test-runs`)}
              className="w-fit bg-slate-900/5 text-slate-700 hover:bg-slate-900/10 hover:text-slate-950 dark:bg-white/10 dark:text-white dark:hover:bg-white/20 dark:hover:text-white"
            >
              <ArrowLeft className={`h-4 w-4 ${isRTL ? 'ml-2 rotate-180' : 'mr-2'}`} />
              {t('backToTestRuns')}
            </Button>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <Badge className="border border-cyan-200 bg-cyan-100/80 px-3 py-1 text-cyan-800 shadow-xs backdrop-blur-sm dark:border-cyan-200/30 dark:bg-cyan-300/15 dark:text-cyan-50">
                  {t('runId')}: {testRun.project_seq ?? testRun.id}
                </Badge>
                <Badge className={`${getStatusBadge(testRun.status)} px-3 py-1 shadow-xs backdrop-blur-sm`}>
                  {formattedRunStatus}
                </Badge>
                <Badge className="border border-emerald-200 bg-emerald-100/80 px-3 py-1 text-emerald-800 shadow-xs backdrop-blur-sm dark:border-emerald-200/30 dark:bg-emerald-300/15 dark:text-emerald-50">
                  {t('passRateWithValue', { value: passRate })}
                </Badge>
              </div>

              <div className="max-w-4xl space-y-2">
                {isRenamingName ? (
                  <div dir={isRTL ? 'rtl' : 'ltr'} className="flex items-center gap-2">
                    <Input
                      ref={renameInputRef}
                      value={renameNameValue}
                      onChange={(e) => setRenameNameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          handleSaveName()
                        } else if (e.key === 'Escape') {
                          cancelRenameName()
                        }
                      }}
                      placeholder={testRun.name}
                      maxLength={200}
                      autoFocus
                      disabled={isSavingName}
                      className="h-auto max-w-2xl py-1 text-3xl font-black leading-tight tracking-tight text-slate-950 dark:text-white sm:text-4xl"
                    />
                    <Button
                      type="button"
                      size="icon"
                      onClick={handleSaveName}
                      disabled={isSavingName}
                      className="h-9 w-9 shrink-0"
                      aria-label={t('renameTestRun')}
                    >
                      {isSavingName ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      onClick={cancelRenameName}
                      disabled={isSavingName}
                      className="h-9 w-9 shrink-0 text-slate-500 hover:bg-slate-900/10 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
                      aria-label={t('cancel')}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <h1 className="text-3xl font-black leading-tight tracking-tight text-slate-950 dark:text-white sm:text-4xl" title={testRun.name}>
                      {testRun.name}
                    </h1>
                    {canWrite && (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        onClick={startRenameName}
                        className="h-9 w-9 shrink-0 text-slate-500 hover:bg-slate-900/10 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
                        aria-label={t('renameTestRun')}
                      >
                        <Edit className="h-[18px] w-[18px]" />
                      </Button>
                    )}
                  </div>
                )}
                <p className="max-w-3xl text-sm leading-6 text-slate-600 dark:text-slate-200 sm:text-base" title={runDescription}>
                  {runDescription}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300 sm:text-sm">
                <span className="inline-flex items-center gap-2 rounded-full bg-white/75 px-3 h-9 shadow-xs ring-1 ring-slate-200/80 backdrop-blur-sm dark:bg-white/10 dark:ring-white/10">
                  <Calendar className="h-4 w-4 text-cyan-600 dark:text-cyan-200" />
                  {t('createdLabel')}: {formattedCreatedDate}
                </span>
                <span className="inline-flex items-center gap-2 rounded-full bg-white/75 px-3 h-9 shadow-xs ring-1 ring-slate-200/80 backdrop-blur-sm dark:bg-white/10 dark:ring-white/10">
                  <RefreshCw className="h-4 w-4 text-cyan-600 dark:text-cyan-200" />
                  {t('lastUpdated')}: {formattedUpdatedDate}
                </span>
                <span className="inline-flex items-center gap-2 rounded-full bg-white/75 px-3 h-9 shadow-xs ring-1 ring-slate-200/80 backdrop-blur-sm dark:bg-white/10 dark:ring-white/10">
                  <BarChart3 className="h-4 w-4 text-cyan-600 dark:text-cyan-200" />
                  {t('totalTestsWithCount', { count: totalTests })}
                </span>
                <div className="inline-flex items-center gap-2 rounded-full bg-white/75 px-3 h-9 shadow-xs ring-1 ring-slate-200/80 backdrop-blur-sm dark:bg-white/10 dark:ring-white/10">
                  <User className="h-4 w-4 text-cyan-600 dark:text-cyan-200" />
                  <span className="shrink-0">{t('assignedToLabel')}:</span>
                  <Select
                    value={testRun.assigned_to ? String(testRun.assigned_to) : 'unassigned'}
                    onValueChange={handleAssignRun}
                    disabled={!canWrite || isAssigningRun}
                    aria-label={t('assignedToLabel')}
                  >
                    <SelectTrigger className="h-7 w-[170px] border-0 bg-transparent px-1 py-0 text-xs font-semibold shadow-none sm:text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">{t('unassigned')}</SelectItem>
                      {users.map((user) => (
                        <SelectItem key={user.id} value={String(user.id)}>
                          {user.full_name || user.username || user.email}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {/* Fixed slot keeps the pill width stable so the row doesn't
                      reflow when the spinner toggles during assignment. */}
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                    {isAssigningRun && <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-600 dark:text-cyan-200" />}
                  </span>
                </div>
                <div className="inline-flex items-center gap-2 rounded-full bg-white/75 px-3 h-9 shadow-xs ring-1 ring-slate-200/80 backdrop-blur-sm dark:bg-white/10 dark:ring-white/10">
                  <Server className="h-4 w-4 text-cyan-600 dark:text-cyan-200" />
                  <span className="shrink-0">{t('environmentLabel')}:</span>
                  <Select
                    value={testRun.environment_id ? String(testRun.environment_id) : 'none'}
                    onValueChange={handleSetEnvironment}
                    disabled={!canWrite || isSettingEnvironment}
                    aria-label={t('environmentLabel')}
                  >
                    <SelectTrigger className="h-7 w-[170px] border-0 bg-transparent px-1 py-0 text-xs font-semibold shadow-none sm:text-sm">
                      <SelectValue placeholder={t('selectTestEnvironment')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t('noEnvironment')}</SelectItem>
                      {environments.length === 0 ? (
                        <SelectItem value="__no_envs__" disabled>{t('noEnvironmentsAvailable')}</SelectItem>
                      ) : (
                        environments.map((environment) => (
                          <SelectItem key={environment.id} value={String(environment.id)}>
                            {environment.name}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                  {/* Fixed slot keeps the pill width stable so the row doesn't
                      reflow when the spinner toggles while saving. */}
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                    {isSettingEnvironment && <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-600 dark:text-cyan-200" />}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className={`grid w-full gap-2 ${headerActionCount > 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} xl:w-auto ${headerActionCount >= 5 ? 'xl:min-w-[520px]' : headerActionCount === 4 ? 'xl:min-w-[440px]' : headerActionCount === 3 ? 'xl:min-w-[380px]' : 'xl:min-w-[300px]'}`}>
            {canWrite && (
              <Button
                size="sm"
                onClick={() => setIsAddTestCasesOpen(true)}
                className="h-11 justify-center rounded-xl bg-slate-950 text-white hover:bg-slate-800 dark:bg-cyan-300 dark:text-slate-950 dark:hover:bg-cyan-200"
              >
                <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                {t('addTestCases')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportResults}
              className="h-11 justify-center rounded-xl border-slate-200 bg-white/80 text-slate-700 hover:bg-white hover:text-slate-950 dark:border-white/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/20 dark:hover:text-white"
            >
              <Download className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t('exportResults')}
            </Button>
            {canWrite && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  resetImportDialog();
                  setIsImportOpen(true);
                }}
                className="h-11 justify-center rounded-xl border-slate-200 bg-white/80 text-slate-700 hover:bg-white hover:text-slate-950 dark:border-white/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/20 dark:hover:text-white"
              >
                <Upload className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                {t('importCIResults')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleViewReports}
              className="h-11 justify-center rounded-xl border-slate-200 bg-white/80 text-slate-700 hover:bg-white hover:text-slate-950 dark:border-white/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/20 dark:hover:text-white"
            >
              <BarChart3 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t('viewReport')}
            </Button>
            {canWrite && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsResetTimeDialogOpen(true)}
                disabled={isResettingTime}
                className="h-11 justify-center rounded-xl border-orange-200 bg-white/80 text-orange-700 hover:bg-orange-50 hover:text-orange-950 dark:border-orange-800/30 dark:bg-orange-950/10 dark:text-orange-400 dark:hover:bg-orange-950/20 dark:hover:text-orange-300"
              >
                <RotateCcw className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                {isResettingTime ? t('resettingTime') : t('resetTime')}
              </Button>
            )}
            {canDelete && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsDeleteDialogOpen(true)}
                className="h-11 justify-center rounded-xl border-rose-200 bg-white/80 text-rose-700 hover:bg-rose-50 hover:text-rose-950 dark:border-rose-800/30 dark:bg-rose-950/10 dark:text-rose-400 dark:hover:bg-rose-950/20 dark:hover:text-rose-300"
              >
                <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                {t('deleteTestRun')}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Test run timeline. The header already carries created/updated, so this
          strip shows the execution window instead: when the run actually
          started and whether it has finished. */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-950">
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <PlayCircle className="h-4 w-4 shrink-0 text-slate-400" />
            <span>
              {t('startedLabel')}: {testRun.started_at ? formatDateTime(testRun.started_at) : t('notAvailableShort')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 shrink-0 text-slate-400" />
            <span>
              {testRun.completed_at
                ? t('completedOn', { date: formatDateTime(testRun.completed_at) })
                : t('notCompleted')}
            </span>
          </div>
          {testRun.updated_at && testRun.updated_at !== testRun.created_at && (
            <div className="flex items-center gap-2">
              <RefreshCw className="h-4 w-4 shrink-0 text-slate-400" />
              <span>{t('lastUpdated')}: {formatDateTime(testRun.updated_at)}</span>
            </div>
          )}
          {testRun.environment?.name && (
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 shrink-0 text-slate-400" />
              <span>{t('environmentLabel')}: {testRun.environment.name}</span>
            </div>
          )}
        </div>
      </div>

      {/* Status and Overview */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('statusLabel')}</CardTitle>
            {getStatusIcon(testRun.status)}
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formattedRunStatus}</div>
            <p className="text-xs text-gray-500">
              {testRun.status === 'completed'
                ? t('completedOn', { date: testRun.completed_at ? formatDateTime(testRun.completed_at) : t('notAvailableShort') })
                : testRun.started_at
                  ? `${t('started')}: ${formatDateTime(testRun.started_at)}`
                  : `${t('createdLabel')}: ${testRun.created_at ? formatDateTime(testRun.created_at) : t('notAvailableShort')}`
              }
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('passRate')}</CardTitle>
            <CheckCircle className="h-4 w-4 text-green-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{passRate}%</div>
            <p className="text-xs text-gray-500">
              {passedTests} {t('of')} {executedTests} {t('passed')}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('totalTests')}</CardTitle>
            <BarChart3 className="h-4 w-4 text-blue-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{totalTests}</div>
            <div className="text-xs text-gray-500 space-y-1 mt-1">
              <div className="flex items-center gap-1">
                <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                <span>{passedTests} {t('passed')}</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-2 h-2 bg-red-500 rounded-full"></div>
                <span>{failedTests} {t('failed')}</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-2 h-2 bg-yellow-500 rounded-full"></div>
                <span>{blockedTests} {t('blocked')}</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-2 h-2 bg-gray-500 rounded-full"></div>
                <span>{skippedTests} {t('skipped')}</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-2 h-2 bg-gray-400 rounded-full"></div>
                <span>{notStartedTests} {t('notStarted')}</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('duration')}</CardTitle>
            <Clock className="h-4 w-4 text-gray-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {totalExecutionSeconds > 0
                ? formatDurationSeconds(totalExecutionSeconds, t)
                : t('notAvailableShort')
              }
            </div>
            <p className="text-xs text-gray-500">
              {testRun?.estimated_duration ? `${t('estimatedDuration')}: ${t('minutesShort', { count: testRun.estimated_duration })} · ` : ''}
              {t('averageCaseTime')}: {timedCompletedResults.length > 0 ? formatDurationSeconds(averageExecutionSeconds, t) : t('notAvailableShort')}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Defect Coverage / Traceability Rollup */}
      {defectCoverage && defectCoverage.failed_or_blocked > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <Bug className="h-4 w-4 text-orange-600" />
              {t('defectCoverage')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div>
                <div className="text-2xl font-bold">
                  {defectCoverage.linked}/{defectCoverage.failed_or_blocked}
                </div>
                <p className="text-xs text-gray-500">{t('defectCoverageLinked')}</p>
              </div>
              <div>
                <div className={`text-2xl font-bold ${defectCoverage.unlinked > 0 ? 'text-red-600 dark:text-red-400' : ''}`}>
                  {defectCoverage.unlinked}
                </div>
                <p className="text-xs text-gray-500">{t('defectCoverageUnlinked')}</p>
              </div>
              <div>
                <div className="text-2xl font-bold">{defectCoverage.open_defects}</div>
                <p className="text-xs text-gray-500">{t('defectCoverageOpenDefects')}</p>
              </div>
              <div>
                <div className={`text-2xl font-bold ${defectCoverage.retest_needed > 0 ? 'text-amber-600 dark:text-amber-400' : ''}`}>
                  {defectCoverage.retest_needed}
                </div>
                <p className="text-xs text-gray-500">{t('defectCoverageRetestNeeded')}</p>
              </div>
            </div>
            {defectCoverage.unlinked > 0 && (
              <p className="mt-3 flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {t('defectCoverageUnlinkedWarning', { count: defectCoverage.unlinked })}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* Charts Section */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <TestRunPieChart 
          data={pieData} 
          title={t('testResultsDistribution')} 
          onChartClick={handleChartClick}
        />
        <TestRunBarChart
          data={sectionData}
          title={t('resultsBySection')}
          onChartClick={handleChartClick}
          activeSection={sectionFilter}
        />
        <TestRunTrendChart data={trendData} title={t('passRateTrend')} />
      </div>

      {/* Test Results */}
      <Card className="overflow-hidden border-slate-200/80 shadow-xs dark:border-slate-800">
        <CardHeader className="border-b border-slate-100 bg-linear-to-r from-slate-50 to-white dark:border-slate-800 dark:from-slate-950 dark:to-slate-900">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <CardTitle className="text-xl font-bold text-slate-950 dark:text-slate-50">{t('testResultsTitle')}</CardTitle>
                <Badge variant="outline" className="border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300">
                  {t('filteredResultsCount', { shown: filteredResults.length, total: totalTests })}
                </Badge>
                {selectedResults().length > 0 && (
                  <Badge variant="outline" className="border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300">
                    {t('selectedResultsCount', { count: selectedResults().length })}
                  </Badge>
                )}
              </div>
              {/* Dynamic, actionable summary — each segment is a one-click filter */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                {notStartedTests === 0 && unlinkedFailureCount === 0 && retestCount === 0 ? (
                  <span className="text-slate-500 dark:text-slate-400">{t('testResultsTableDescription')}</span>
                ) : (
                  <>
                    <span className="text-slate-500 dark:text-slate-400">{t('needsAttention')}:</span>
                    {notStartedTests > 0 && (
                      <button
                        type="button"
                        onClick={() => setAttentionFilter(attentionFilter === 'untested' ? 'all' : 'untested')}
                        className={`rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${attentionFilter === 'untested' ? 'bg-slate-700 text-white dark:bg-slate-200 dark:text-slate-900' : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'}`}
                      >
                        {t('summaryUntested', { count: notStartedTests })}
                      </button>
                    )}
                    {unlinkedFailureCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setAttentionFilter(attentionFilter === 'failed_no_defect' ? 'all' : 'failed_no_defect')}
                        className={`rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${attentionFilter === 'failed_no_defect' ? 'bg-red-600 text-white' : 'bg-red-100 text-red-700 hover:bg-red-200 dark:bg-red-950/50 dark:text-red-300'}`}
                      >
                        {t('summaryFailedNoDefect', { count: unlinkedFailureCount })}
                      </button>
                    )}
                    {retestCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setAttentionFilter(attentionFilter === 'retest' ? 'all' : 'retest')}
                        className={`rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${attentionFilter === 'retest' ? 'bg-amber-600 text-white' : 'bg-amber-100 text-amber-700 hover:bg-amber-200 dark:bg-amber-950/50 dark:text-amber-300'}`}
                      >
                        {t('summaryRetest', { count: retestCount })}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="grid w-full gap-3 sm:grid-cols-2 xl:w-auto xl:min-w-[560px]">
              <div className="relative">
                <Search className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 ${isRTL ? 'right-3' : 'left-3'}`} />
                <Input
                  value={resultSearchQuery}
                  onChange={(event) => setResultSearchQuery(event.target.value)}
                  aria-label={t('searchTestResultsPlaceholder')}
                  placeholder={t('searchTestResultsPlaceholder')}
                  className={isRTL ? 'pr-9' : 'pl-9'}
                />
              </div>
              <div className="flex gap-2">
                <Select value={filter} onValueChange={setFilter}>
                  <SelectTrigger className="flex-1" aria-label={t('status')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('allTestsCount', { count: totalTests })}</SelectItem>
                    <SelectItem value="pass">{t('passedCount', { count: passedTests })}</SelectItem>
                    <SelectItem value="fail">{t('failedCount', { count: failedTests })}</SelectItem>
                    <SelectItem value="block">{t('blockedCount', { count: blockedTests })}</SelectItem>
                    <SelectItem value="skip">{t('skippedCount', { count: skippedTests })}</SelectItem>
                    <SelectItem value="not_started">{t('notStartedCount', { count: notStartedTests })}</SelectItem>
                  </SelectContent>
                </Select>
                {notStartedTests > 0 && (
                  <Button variant="outline" size="sm" className="shrink-0 gap-1.5 px-3" onClick={runNextUntested}>
                    <PlayCircle className="h-4 w-4 text-emerald-600" />
                    <span className="hidden sm:inline">{t('runNextUntested')}</span>
                  </Button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="shrink-0 gap-1.5 px-3">
                      <Columns3 className="h-4 w-4" />
                      <span className="hidden sm:inline">{t('columns')}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40">
                    {([
                      { key: 'section', label: t('section') },
                      { key: 'priority', label: t('priority') },
                      { key: 'defects', label: t('defects') },
                      { key: 'executedBy', label: t('executedBy') },
                      { key: 'executedAt', label: t('executedAt') },
                      { key: 'duration', label: t('duration') },
                      { key: 'comments', label: t('comments') },
                    ] as { key: OptionalCol; label: string }[]).map(({ key, label }) => (
                      <DropdownMenuCheckboxItem
                        key={key}
                        checked={isVisible(key)}
                        onCheckedChange={() => toggleCol(key)}
                      >
                        {label}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </div>

          {/* Faceted filters */}
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            <Filter className="h-4 w-4 text-slate-400" />
            <Select value={sectionFilter} onValueChange={setSectionFilter}>
              <SelectTrigger className="h-8 w-auto min-w-[140px] text-xs" aria-label={t('section')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('allSections')}</SelectItem>
                {sectionOptions.map(([key, name]) => (
                  <SelectItem key={key} value={key}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={priorityFilter} onValueChange={setPriorityFilter}>
              <SelectTrigger className="h-8 w-auto min-w-[120px] text-xs" aria-label={t('priority')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('allPriorities')}</SelectItem>
                <SelectItem value="critical">{t('critical')}</SelectItem>
                <SelectItem value="high">{t('high')}</SelectItem>
                <SelectItem value="medium">{t('medium')}</SelectItem>
                <SelectItem value="low">{t('low')}</SelectItem>
              </SelectContent>
            </Select>
            <Select value={assigneeFilter} onValueChange={setAssigneeFilter}>
              <SelectTrigger className="h-8 w-auto min-w-[140px] text-xs" aria-label={t('executedBy')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('allAssignees')}</SelectItem>
                {assigneeOptions.hasUnassigned && <SelectItem value="unassigned">{t('unassigned')}</SelectItem>}
                {assigneeOptions.ids.map((uid) => {
                  const u = users.find((x) => String(x.id) === uid);
                  return <SelectItem key={uid} value={uid}>{u ? (u.full_name || u.username) : `#${uid}`}</SelectItem>;
                })}
              </SelectContent>
            </Select>
            {(sectionFilter !== 'all' || priorityFilter !== 'all' || assigneeFilter !== 'all' || attentionFilter !== 'all' || filter !== 'all') && (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs text-slate-500"
                onClick={() => {
                  setFilter('all'); setSectionFilter('all'); setPriorityFilter('all');
                  setAssigneeFilter('all'); setAttentionFilter('all');
                }}
              >
                <X className="mr-1 h-3.5 w-3.5" />
                {t('clearFilters')}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {/* Bulk-action bar */}
          {selectedResults().length > 0 && canWrite && (
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-blue-50/70 px-4 py-2.5 dark:border-slate-800 dark:bg-blue-950/20">
              <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                {t('selectedResultsCount', { count: selectedResults().length })}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={bulkBusy}>
                    <CheckCircle className="h-3.5 w-3.5" />
                    {t('bulkSetStatus')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {([
                    ['pass', t('passed')], ['fail', t('failed')], ['block', t('blocked')],
                    ['skip', t('skipped')], ['not_started', t('notStarted')],
                  ] as [string, string][]).map(([val, label]) => (
                    <DropdownMenuItem key={val} onClick={() => setPendingBulkAction({ label: t('bulkSetStatus'), run: () => bulkUpdateStatus(val) })}>{label}</DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={bulkBusy}>
                    <User className="h-3.5 w-3.5" />
                    {t('bulkAssign')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="max-h-64 overflow-y-auto">
                  <DropdownMenuItem onClick={() => setPendingBulkAction({ label: t('bulkAssign'), run: () => bulkAssign('') })}>{t('unassigned')}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {users.map((u) => (
                    <DropdownMenuItem key={u.id} onClick={() => setPendingBulkAction({ label: t('bulkAssign'), run: () => bulkAssign(String(u.id)) })}>
                      {u.full_name || u.username}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={bulkBusy} onClick={() => setPendingBulkAction({ label: t('bulkMarkRetest'), run: bulkMarkRetest })}>
                <RefreshCw className="h-3.5 w-3.5" />
                {t('bulkMarkRetest')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 text-red-600 hover:text-red-700 dark:text-red-400"
                disabled={bulkBusy || isRemovingResults}
                onClick={() => setIsRemoveDialogOpen(true)}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t('removeFromRun')}
              </Button>
              {bulkBusy && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
              <Button
                variant="ghost"
                size="sm"
                className={`h-8 px-2 text-xs text-slate-500 ${isRTL ? 'mr-auto' : 'ml-auto'}`}
                onClick={() => setSelectedTestCasesForRemoval([])}
              >
                {t('clearSelection')}
              </Button>
            </div>
          )}
          {totalTests === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <PlayCircle className="mb-3 h-10 w-10 text-slate-300" />
              <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100">{t('runHasNoTestCases')}</h3>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t('runHasNoTestCasesDesc')}</p>
              {canWrite && (
                <Button size="sm" className="mt-4" onClick={() => setIsAddTestCasesOpen(true)}>
                  <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                  {t('addTestCases')}
                </Button>
              )}
            </div>
          ) : filteredResults.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <Search className="mb-3 h-10 w-10 text-slate-300" />
              <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100">{t('noMatchingTestResults')}</h3>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t('tryDifferentResultSearch')}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-4"
                onClick={() => {
                  setFilter('all'); setSectionFilter('all'); setPriorityFilter('all');
                  setAssigneeFilter('all'); setAttentionFilter('all'); setResultSearchQuery('');
                }}
              >
                <X className={`h-3.5 w-3.5 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                {t('clearFilters')}
              </Button>
            </div>
          ) : (
            <div className="overflow-x-auto" ref={tableContainerRef} tabIndex={-1}>
              <Table>
                <TableHeader className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-900">
                  <TableRow className="border-slate-200 dark:border-slate-800">
                    {canWrite && (
                    <TableHead className="w-12">
                      <Checkbox
                        checked={
                          pagedResults.length > 0 && selectedPageCount === pagedResults.length
                            ? true
                            : selectedPageCount > 0
                              ? 'indeterminate'
                              : false
                        }
                        onCheckedChange={(checked) => {
                          const pageIds = pagedResults.map(r => r.id);
                          setSelectedTestCasesForRemoval((prev) => checked
                            ? Array.from(new Set([...prev, ...pageIds]))
                            : prev.filter((id) => !pageIds.includes(id)));
                        }}
                        aria-label={t('selectAllOnPage')}
                      />
                    </TableHead>
                    )}
                    {/* Sortable helper rendered inline */}
                    {(() => {
                      const SortIcon = ({ col }: { col: string }) => {
                        if (sortColumn !== col) return <ChevronsUpDown className="h-3 w-3 text-slate-300 shrink-0" />;
                        return sortDir === 'asc'
                          ? <ChevronUp className="h-3 w-3 shrink-0" />
                          : <ChevronDown className="h-3 w-3 shrink-0" />;
                      };
                      const SortHead = ({ col, className, children }: { col: string; className?: string; children: React.ReactNode }) => (
                        <TableHead className={`select-none ${className || ''}`} aria-sort={sortColumn === col ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                          <button
                            type="button"
                            onClick={() => handleSort(col)}
                            aria-label={t('sortBy', { column: String(children) })}
                            className="-mx-1 flex items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            {children}<SortIcon col={col} />
                          </button>
                        </TableHead>
                      );
                      return (
                        <>
                          <SortHead col="testCase" className="min-w-[260px]">{t('testCase')}</SortHead>
                          {isVisible('section') && <SortHead col="section" className="min-w-[130px]">{t('section')}</SortHead>}
                          {isVisible('priority') && <SortHead col="priority">{t('priority')}</SortHead>}
                          <SortHead col="status" className="min-w-[150px]">{t('status')}</SortHead>
                          {isVisible('defects') && <SortHead col="defects" className="min-w-[170px]">{t('defects')}</SortHead>}
                          {isVisible('executedBy') && <SortHead col="executedBy" className="min-w-[160px]">{t('executedBy')}</SortHead>}
                          {isVisible('executedAt') && <SortHead col="executedAt" className="min-w-[150px]">{t('executedAt')}</SortHead>}
                          {isVisible('duration') && <SortHead col="duration">{t('duration')}</SortHead>}
                          {isVisible('comments') && <TableHead className="min-w-[180px]">{t('comments')}</TableHead>}
                          <TableHead className="min-w-[160px] text-right">{t('actions')}</TableHead>
                        </>
                      );
                    })()}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedResults.map((result) => {
                    const isEditing = editingResult === result.id;
                    const testCaseTitle = result.test_case?.title || t('unknownTestCase');
                    const sectionName = result.test_case?.section?.name || t('noSection');
                    const executedBy = getResultExecutorName(result);
                    const defectLinks = getResultDefectLinks(result);
                    const flaky = getFlakiness(result);
                    const isSaving = savingResultId === result.id;

                    return (
                      <TableRow key={result.id} className="group border-slate-100 transition-colors hover:bg-blue-50/40 dark:border-slate-800 dark:hover:bg-blue-950/20">
                        {canWrite && (
                          <TableCell className="align-top pt-5">
                            <Checkbox
                              checked={selectedTestCasesForRemoval.includes(result.id)}
                              onCheckedChange={() => handleSelectTestCaseForRemoval(result.id)}
                              aria-label={`${t('select')} ${testCaseTitle}`}
                            />
                          </TableCell>
                        )}
                        <TableCell className="align-top">
                          <div className="space-y-1">
                            <Button
                              variant="link"
                              className="h-auto max-w-[260px] justify-start p-0 text-left font-semibold text-blue-700 hover:text-blue-900 dark:text-blue-400 dark:hover:text-blue-300"
                              onClick={() => {
                                if (result.test_case_id) {
                                  navigate(`/projects/${projectId}/test-runs/${id}/test-cases/${result.test_case?.project_seq ?? result.test_case_id}`);
                                }
                              }}
                              title={testCaseTitle}
                            >
                              <span className="truncate">{testCaseTitle}</span>
                            </Button>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                {result.test_case_id ? `TC-${result.test_case?.project_seq ?? result.test_case_id}` : '-'}
                              </span>
                              {result.test_case?.test_type && <span>{result.test_case.test_type}</span>}
                              {result.retest_needed && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
                                  <RefreshCw className="h-3 w-3" />
                                  {t('retest')}
                                </span>
                              )}
                              {flaky?.flaky && (
                                <span
                                  className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2 py-0.5 font-medium text-purple-700 dark:bg-purple-950/50 dark:text-purple-300"
                                  title={t('flakyTooltip', { fails: flaky.fails, runs: flaky.runs })}
                                >
                                  <Zap className="h-3 w-3" />
                                  {t('flaky')}
                                </span>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        {isVisible('section') && (
                          <TableCell className="align-top">
                            <span className="inline-flex max-w-[150px] items-center rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300" title={sectionName}>
                              <span className="truncate">{sectionName}</span>
                            </span>
                          </TableCell>
                        )}
                        {isVisible('priority') && (
                          <TableCell className="align-top">
                            <Badge className={getPriorityBadge(result.test_case?.priority || 'medium')}>
                              {formatPriorityLabel(result.test_case?.priority)}
                            </Badge>
                          </TableCell>
                        )}
                        <TableCell className="align-top">
                          {!canWrite ? (
                            <div className="flex items-center gap-1.5">
                              {getStatusIcon(result.status)}
                              <Badge className={getStatusBadge(result.status)}>
                                {formatStatusLabel(result.status)}
                              </Badge>
                            </div>
                          ) : isEditing ? (
                            <Select
                              value={editValues[result.id]?.status || result.status}
                              onValueChange={(value) => handleEdit(result.id, 'status', value)}
                            >
                              <SelectTrigger className="w-36">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="pass">{t('passed')}</SelectItem>
                                <SelectItem value="fail">{t('failed')}</SelectItem>
                                <SelectItem value="block">{t('blocked')}</SelectItem>
                                <SelectItem value="skip">{t('skipped')}</SelectItem>
                                <SelectItem value="not_started">{t('notStarted')}</SelectItem>
                              </SelectContent>
                            </Select>
                          ) : (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  title={t('clickToChangeStatus')}
                                  className="-mx-1 flex items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-slate-100 disabled:opacity-60 dark:hover:bg-slate-800"
                                >
                                  {isSaving
                                    ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
                                    : getStatusIcon(result.status)}
                                  <Badge className={getStatusBadge(result.status)}>
                                    {formatStatusLabel(result.status)}
                                  </Badge>
                                  <ChevronDown className="h-3 w-3 text-slate-400" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="start">
                                <DropdownMenuLabel>{t('setStatus')}</DropdownMenuLabel>
                                {([
                                  ['pass', t('passed')], ['fail', t('failed')], ['block', t('blocked')],
                                  ['skip', t('skipped')], ['not_started', t('notStarted')],
                                ] as [string, string][]).map(([val, label]) => (
                                  <DropdownMenuItem key={val} onClick={() => quickUpdateStatus(result, val)}>
                                    {getStatusIcon(val)}
                                    <span className="ml-2">{label}</span>
                                  </DropdownMenuItem>
                                ))}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </TableCell>
                        {isVisible('defects') && (
                          <TableCell className="align-top">
                            <div className="flex flex-wrap items-center gap-1">
                              {defectLinks.map((link: any) => (
                                <span
                                  key={link.id}
                                  className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                  title={link.defect?.title || ''}
                                >
                                  <Bug className="h-3 w-3" />
                                  {link.defect?.project_seq != null ? (
                                    <Link
                                      to={`/projects/${projectId}/defects/${link.defect.project_seq}`}
                                      className="font-mono text-blue-600 hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-blue-400 dark:text-blue-300"
                                    >
                                      {link.defect?.defect_id || `#${link.defect_id}`}
                                    </Link>
                                  ) : (
                                    // No per-project seq: the global id in the seq
                                    // URL slot would resolve to a different defect.
                                    <span className="font-mono text-slate-700 dark:text-slate-200">
                                      {link.defect?.defect_id || `#${link.defect_id}`}
                                    </span>
                                  )}
                                  {canWrite && (
                                    <button
                                      type="button"
                                      onClick={() => handleUnlinkDefect(result, link.id)}
                                      disabled={unlinkingIds.includes(link.id)}
                                      title={t('unlinkDefect')}
                                      aria-label={`${t('unlinkDefect')} ${link.defect?.defect_id || ''}`}
                                      className="-m-1 rounded p-2 text-slate-400 hover:text-red-500 focus-visible:text-red-500 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-red-400 disabled:opacity-50"
                                    >
                                      <Unlink className="h-3 w-3" />
                                    </button>
                                  )}
                                </span>
                              ))}
                              {isUnlinkedFailure(result) && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950/50 dark:text-red-300">
                                  <AlertTriangle className="h-3 w-3" />
                                  {t('noDefect')}
                                </span>
                              )}
                              {canWrite && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-6 gap-1 px-1.5 text-xs text-blue-600 hover:text-blue-700 dark:text-blue-400"
                                  onClick={() => openLinkDialog(result.id)}
                                >
                                  <Link2 className="h-3 w-3" />
                                  {t('link')}
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        )}
                        {isVisible('executedBy') && (
                          <TableCell className="align-top">
                            {isEditing ? (
                              <Select
                                 value={editValues[result.id]?.executed_by || result.executed_by?.toString() || 'unassigned'}
                                onValueChange={(value) => handleEdit(result.id, 'executed_by', value)}
                              >
                                <SelectTrigger className="w-40">
                                  <SelectValue placeholder={t('selectUser')} />
                                </SelectTrigger>
                                 <SelectContent>
                                   <SelectItem value="unassigned">{t('unassigned')}</SelectItem>
                                  {users.map((user) => (
                                    <SelectItem key={user.id} value={user.id.toString()}>
                                      {user.full_name || user.username}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <div className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
                                <User className="h-4 w-4 shrink-0 text-slate-400" />
                                <span className="max-w-[130px] truncate" title={executedBy}>{executedBy}</span>
                              </div>
                            )}
                          </TableCell>
                        )}
                        {isVisible('executedAt') && (
                          <TableCell className="align-top">
                            <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                              <Calendar className="h-4 w-4 shrink-0 text-slate-400" />
                              <span className="max-w-[130px] truncate" title={isResultComplete(result.status) && result.executed_at ? formatDateTime(result.executed_at) : t('notExecuted')}>
                                {isResultComplete(result.status) && result.executed_at ? relativeTime(result.executed_at) : t('notExecuted')}
                              </span>
                            </div>
                          </TableCell>
                        )}
                        {isVisible('duration') && (
                          <TableCell className="align-top">
                            <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
                              {formatDurationSeconds(result.execution_time, t)}
                            </span>
                          </TableCell>
                        )}
                        {isVisible('comments') && (
                          <TableCell className="align-top">
                            {isEditing ? (
                              <Textarea
                                value={editValues[result.id]?.comments ?? result.comments ?? ''}
                                onChange={(e) => handleEdit(result.id, 'comments', e.target.value)}
                                placeholder={t('comments')}
                                rows={2}
                                className="min-h-[40px] w-[200px] resize-y text-sm"
                              />
                            ) : (
                              <div className="flex max-w-[200px] items-start gap-2 text-sm text-slate-600 dark:text-slate-300" title={result.comments || ''}>
                                <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                                <span className="line-clamp-2">{result.comments || '-'}</span>
                              </div>
                            )}
                          </TableCell>
                        )}
                        <TableCell className="align-top text-right">
                          <div className="flex justify-end gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                if (result.test_case_id) {
                                  navigate(`/projects/${projectId}/test-runs/${id}/test-cases/${result.test_case?.project_seq ?? result.test_case_id}`);
                                }
                              }}
                            >
                              <PlayCircle className="h-4 w-4 mr-1" />
                              {t('execute')}
                            </Button>
                            {canWrite && (isEditing ? (
                              <>
                                <Button size="sm" onClick={() => handleSave(result.id)} disabled={isSaving}>
                                  {isSaving
                                    ? <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                                    : <Save className="h-4 w-4 mr-1" />}
                                  {t('save')}
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => handleCancel(result.id)} disabled={isSaving} aria-label={t('cancel')}>
                                  <X className="h-4 w-4" />
                                </Button>
                              </>
                            ) : (
                              <Button size="sm" variant="ghost" onClick={() => requestStartEdit(result.id)}>
                                <Edit className="h-4 w-4 mr-1" />
                                {t('edit')}
                              </Button>
                            ))}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {/* Pagination */}
          {filteredResults.length > PAGE_SIZE && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 dark:border-slate-800">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {t('paginationRange', {
                  start: (currentPage - 1) * PAGE_SIZE + 1,
                  end: Math.min(currentPage * PAGE_SIZE, sortedFilteredResults.length),
                  total: sortedFilteredResults.length,
                })}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1"
                  disabled={currentPage <= 1}
                  onClick={() => { setPage((p) => Math.max(1, p - 1)); requestAnimationFrame(() => tableContainerRef.current?.focus()); }}
                >
                  <ChevronLeft className={`h-4 w-4 ${isRTL ? 'rotate-180' : ''}`} />
                  {t('previous')}
                </Button>
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300" aria-current="page">
                  {t('pageOf', { current: currentPage, total: totalPages })}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1"
                  disabled={currentPage >= totalPages}
                  onClick={() => { setPage((p) => Math.min(totalPages, p + 1)); requestAnimationFrame(() => tableContainerRef.current?.focus()); }}
                >
                  {t('next')}
                  <ChevronRight className={`h-4 w-4 ${isRTL ? 'rotate-180' : ''}`} />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Add Test Cases picker */}
      <Dialog
        open={isAddTestCasesOpen}
        onOpenChange={(open) => {
          if (open || isAddingTestCases) return;
          setIsAddTestCasesOpen(false);
          setSelectedTestCasesToAdd([]);
          setSearchTestCases('');
          setCollapsedSections(new Set());
        }}
      >
        <DialogContent isRTL={isRTL} className="flex max-h-[85vh] flex-col sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t('addTestCasesToRunTitle')}</DialogTitle>
            <DialogDescription>{t('addTestCasesToRunDesc')}</DialogDescription>
          </DialogHeader>

          {(() => {
            // Cases already in the run are excluded here rather than at fetch
            // time, so the catalogue survives a background refresh of results.
            const existingTestCaseIds = new Set(testResults.map((r) => r.test_case_id));
            const selectableTestCases = availableTestCases.filter((tc) => !existingTestCaseIds.has(tc.id));

            // One lookup table instead of a linear scan per case per keystroke.
            const sectionNames = new Map<number, string>(sections.map((sec) => [sec.id, sec.name]));
            const query = searchTestCases.trim().toLowerCase();
            const sectionNameFor = (tc: any) => sectionNames.get(tc.section_id) || '';
            const matchesQuery = (tc: any) => {
              if (!query) return true;
              // Match what the row actually shows — title, id badge and section —
              // so searching for "TC-14" or a section name finds the case.
              const haystack = [
                tc.title,
                tc.description,
                `tc-${tc.project_seq ?? tc.id}`,
                String(tc.project_seq ?? tc.id),
                sectionNameFor(tc),
              ];
              return haystack.some((field) => String(field || '').toLowerCase().includes(query));
            };
            const filteredTestCases = selectableTestCases.filter(matchesQuery);
            const alreadyInRunMatches = query
              ? availableTestCases.filter((tc) => existingTestCaseIds.has(tc.id) && matchesQuery(tc)).length
              : 0;

            // Group by section, keeping an explicit bucket for unsectioned cases.
            const groupedTestCases = new Map<string, any[]>();
            filteredTestCases.forEach((tc) => {
              const key = sectionNames.has(tc.section_id) ? String(tc.section_id) : NO_SECTION;
              const bucket = groupedTestCases.get(key);
              if (bucket) bucket.push(tc);
              else groupedTestCases.set(key, [tc]);
            });

            const sortedSectionKeys = Array.from(groupedTestCases.keys()).sort((a, b) => {
              if (a === NO_SECTION) return 1;
              if (b === NO_SECTION) return -1;
              const nameA = sectionNames.get(parseInt(a, 10)) || '';
              const nameB = sectionNames.get(parseInt(b, 10)) || '';
              return nameA.localeCompare(nameB, language);
            });

            const filteredIds = filteredTestCases.map((tc) => tc.id);
            const selectedSet = new Set(selectedTestCasesToAdd);
            const selectedVisibleCount = filteredIds.filter((tcId) => selectedSet.has(tcId)).length;
            const allVisibleSelected = filteredIds.length > 0 && selectedVisibleCount === filteredIds.length;
            const allCollapsed = sortedSectionKeys.length > 0
              && sortedSectionKeys.every((key) => collapsedSections.has(key));

            const setSelection = (ids: number[], selected: boolean) => {
              setSelectedTestCasesToAdd((prev) => {
                if (selected) {
                  const next = new Set(prev);
                  ids.forEach((tcId) => next.add(tcId));
                  return Array.from(next);
                }
                const removing = new Set(ids);
                return prev.filter((tcId) => !removing.has(tcId));
              });
            };

            const toggleSection = (key: string) => {
              setCollapsedSections((prev) => {
                const next = new Set(prev);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              });
            };

            return (
              <>
                {/* Search + bulk selection / expansion controls */}
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="relative flex-1">
                    <Search className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 ${isRTL ? 'right-3' : 'left-3'}`} />
                    <Input
                      autoFocus
                      value={searchTestCases}
                      onChange={(e) => setSearchTestCases(e.target.value)}
                      placeholder={t('searchTestCasesPlaceholder')}
                      className={isRTL ? 'pr-9' : 'pl-9'}
                    />
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9"
                      disabled={sortedSectionKeys.length === 0}
                      onClick={() => setCollapsedSections(allCollapsed ? new Set() : new Set(sortedSectionKeys))}
                    >
                      {allCollapsed
                        ? <ChevronDown className={`h-3.5 w-3.5 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} />
                        : <ChevronUp className={`h-3.5 w-3.5 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} />}
                      {allCollapsed ? t('expandAll') : t('collapseAll')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9"
                      disabled={filteredIds.length === 0}
                      onClick={() => setSelection(filteredIds, !allVisibleSelected)}
                    >
                      {allVisibleSelected ? t('clearSelection') : t('selectAllFiltered')}
                    </Button>
                  </div>
                </div>

                {sectionsError && (
                  <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
                    <span>{t('failedToLoadSections')}</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => setSectionsAttempt((a) => a + 1)}>{t('retry')}</Button>
                  </div>
                )}

                {/* Test cases, grouped by section */}
                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto rounded-md border border-slate-200 p-2 dark:border-slate-800">
                  {availableCasesError ? (
                    <div className="space-y-2 p-4 text-center" role="alert">
                      <p>{availableCasesError}</p>
                      <Button type="button" variant="outline" onClick={() => setAvailableCasesAttempt((attempt) => attempt + 1)}>
                        {t('retry')}
                      </Button>
                    </div>
                  ) : isLoadingAvailable ? (
                    <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t('loadingAvailableTestCases')}
                    </div>
                  ) : selectableTestCases.length === 0 ? (
                    <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                      {t('noAvailableTestCases')}
                    </p>
                  ) : filteredTestCases.length === 0 ? (
                    <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                      {alreadyInRunMatches > 0 ? t('testCasesAlreadyInRun') : t('noMatchingTestCases')}
                    </p>
                  ) : (
                    sortedSectionKeys.map((sectionKey) => {
                      const casesInSection = groupedTestCases.get(sectionKey) || [];
                      const sectionIds = casesInSection.map((tc) => tc.id);
                      const sectionName = sectionKey === NO_SECTION
                        ? t('noSection')
                        : sectionNames.get(parseInt(sectionKey, 10)) || t('noSection');
                      const selectedInSection = sectionIds.filter((tcId) => selectedSet.has(tcId)).length;
                      const allSelected = selectedInSection === sectionIds.length && sectionIds.length > 0;
                      const someSelected = selectedInSection > 0 && !allSelected;
                      const isCollapsed = collapsedSections.has(sectionKey);

                      return (
                        <div key={sectionKey} className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800">
                          {/* Section header: the chevron expands/collapses, the
                              checkbox selects the whole section. They are separate
                              targets so neither action can be triggered by accident. */}
                          <div className="flex items-center gap-2 bg-slate-50 px-2 py-2 dark:bg-slate-900">
                            <button
                              type="button"
                              onClick={() => toggleSection(sectionKey)}
                              aria-expanded={!isCollapsed}
                              aria-label={isCollapsed ? t('expandAll') : t('collapseAll')}
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
                            >
                              {isCollapsed
                                ? <ChevronRight className={`h-4 w-4 ${isRTL ? 'rotate-180' : ''}`} />
                                : <ChevronDown className="h-4 w-4" />}
                            </button>
                            <Checkbox
                              checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                              onCheckedChange={(checked) => setSelection(sectionIds, checked === true)}
                              aria-label={`${t('select')} ${sectionName}`}
                            />
                            <button
                              type="button"
                              onClick={() => toggleSection(sectionKey)}
                              className="flex min-w-0 flex-1 items-center gap-2 text-start"
                            >
                              <span className="truncate text-sm font-medium text-slate-800 dark:text-slate-100" title={sectionName}>
                                {sectionName}
                              </span>
                              <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">
                                {t('sectionCaseCount', { count: sectionIds.length })}
                              </span>
                            </button>
                            {selectedInSection > 0 && (
                              <span className="shrink-0 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                                {t('sectionSelectedCount', { selected: selectedInSection, total: sectionIds.length })}
                              </span>
                            )}
                          </div>

                          {!isCollapsed && (
                            <div className="divide-y divide-slate-100 dark:divide-slate-800">
                              {casesInSection.map((testCase) => {
                                const isSelected = selectedSet.has(testCase.id);
                                return (
                                  <label
                                    key={testCase.id}
                                    className="flex cursor-pointer items-center gap-3 p-2 transition-colors hover:bg-slate-50 dark:hover:bg-slate-900/60"
                                  >
                                    <Checkbox
                                      checked={isSelected}
                                      onCheckedChange={(checked) => setSelection([testCase.id], checked === true)}
                                      className={isRTL ? 'mr-5' : 'ml-5'}
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate text-sm font-medium text-slate-800 dark:text-slate-100" title={testCase.title}>
                                        {testCase.title}
                                      </div>
                                      <div className="text-xs text-slate-500 dark:text-slate-400">
                                        TC-{testCase.project_seq ?? testCase.id}
                                      </div>
                                    </div>
                                    <Badge className={`${getPriorityBadge(testCase.priority || 'medium')} shrink-0 text-xs`}>
                                      {formatPriorityLabel(testCase.priority)}
                                    </Badge>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                <DialogFooter className="items-center sm:justify-between">
                  <span className="text-sm text-slate-600 dark:text-slate-400">
                    {t('testCasesSelectedCount', { count: selectedTestCasesToAdd.length })}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      disabled={isAddingTestCases}
                      onClick={() => {
                        setIsAddTestCasesOpen(false);
                        setSelectedTestCasesToAdd([]);
                        setSearchTestCases('');
                        setCollapsedSections(new Set());
                      }}
                    >
                      {t('cancel')}
                    </Button>
                    <Button
                      onClick={handleAddTestCases}
                      disabled={selectedTestCasesToAdd.length === 0 || isAddingTestCases || isLoadingAvailable || Boolean(availableCasesError)}
                    >
                      {isAddingTestCases
                        ? <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />
                        : <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />}
                      {isAddingTestCases
                        ? t('addingTestCases')
                        : t('addSelectedTestCases', { count: selectedTestCasesToAdd.length })}
                    </Button>
                  </div>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>


      {/* Link Defect Dialog */}
      <Dialog open={linkDialogResultId !== null} onOpenChange={(open) => {
        if (!open && !isLinkingDefect) setLinkDialogResultId(null);
      }}>
        <DialogContent
          isRTL={isRTL}
          className="sm:max-w-[480px]"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && linkDefectId && !isLinkingDefect) {
              e.preventDefault();
              void handleLinkDefectSave();
            }
          }}
        >
          <DialogHeader className="min-w-0">
            <DialogTitle className="truncate">{t('linkDefectToResult')}</DialogTitle>
            <DialogDescription>{t('linkDefectToResultDesc')}</DialogDescription>
          </DialogHeader>
          {/* min-w-0 lets this column shrink inside the grid-based DialogContent so
              a long defect/test-case title truncates instead of widening the modal. */}
          <div className="min-w-0 space-y-4 py-2">
            {linkTargetResult && (
              <div className="min-w-0 rounded-md border bg-muted/40 px-3 py-2 dark:border-gray-700">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  {t('testCaseLabel')}
                </p>
                <p className="truncate text-sm font-medium" title={linkTargetResult.test_case?.title || `TC-${linkTargetResult.test_case_id}`}>
                  {linkTargetResult.test_case?.title || `TC-${linkTargetResult.test_case_id}`}
                </p>
              </div>
            )}
            <div className="min-w-0 space-y-1.5">
              <label htmlFor="runLinkDefectSelect" className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {t('defect')}
              </label>
              <SearchableDefectSelect
                id="runLinkDefectSelect"
                value={linkDefectId}
                onChange={setLinkDefectId}
                defects={defectsCatalog}
                onSearchChange={setDefectSearch}
              />
              {defectsCatalogLoading && <p className="text-xs text-slate-500">{t('loading')}</p>}
              {defectsCatalogError && (
                <div role="alert" className="flex items-center gap-2 text-xs text-red-600">
                  <span>{defectsCatalogError}</span>
                  <Button type="button" variant="outline" size="sm" className="h-6 px-2" onClick={() => setDefectsCatalogAttempt((a) => a + 1)}>{t('retry')}</Button>
                </div>
              )}
            </div>
            <div className="min-w-0 space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {t('linkType')}
              </label>
              <Select value={linkType} onValueChange={setLinkType}>
                <SelectTrigger className="w-full min-w-0"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="found">{t('linkTypeFound')}</SelectItem>
                  <SelectItem value="blocked_by">{t('linkTypeBlockedBy')}</SelectItem>
                  <SelectItem value="related">{t('linkTypeRelated')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={isLinkingDefect} onClick={() => setLinkDialogResultId(null)}>{t('cancel')}</Button>
            <Button onClick={handleLinkDefectSave} disabled={!linkDefectId || isLinkingDefect}>
              <Link2 className="mr-1.5 h-4 w-4" />
              {isLinkingDefect ? t('linking') : t('link')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={isImportOpen}
        onOpenChange={(open) => {
          if (!open && !isImporting) {
            setIsImportOpen(false);
            resetImportDialog();
          }
        }}
      >
        <DialogContent isRTL={isRTL} className="sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileUp className="h-5 w-5" />
              {t('importCIResults')}
            </DialogTitle>
            <DialogDescription>{t('importCIResultsDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="ci-import-file">
                {t('resultsFile')}
              </label>
              <input
                id="ci-import-file"
                type="file"
                accept=".xml,.json,.junit,application/xml,text/xml,application/json"
                onChange={(event) => {
                  const file = event.target.files?.[0] || null;
                  setImportFile(file);
                  setImportSummary(null);
                }}
                className="block w-full cursor-pointer rounded-md border border-input bg-background text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-2 file:text-sm hover:file:bg-muted/80"
              />
              <p className="text-xs text-muted-foreground">{t('importCIResultsHint')}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="ci-import-build">{t('ciBuildId')}</label>
                <Input
                  id="ci-import-build"
                  value={importBuildId}
                  onChange={(event) => setImportBuildId(event.target.value)}
                  maxLength={120}
                  disabled={isImporting}
                  dir="ltr"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="ci-import-commit">{t('ciCommitSha')}</label>
                <Input
                  id="ci-import-commit"
                  value={importCommitSha}
                  onChange={(event) => setImportCommitSha(event.target.value)}
                  maxLength={64}
                  disabled={isImporting}
                  dir="ltr"
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="ci-import-format">
                  {t('format')}
                </label>
                <Select value={importFormat} onValueChange={(value) => setImportFormat(value as any)}>
                  <SelectTrigger id="ci-import-format">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t('autoDetect')}</SelectItem>
                    <SelectItem value="junit">JUnit XML</SelectItem>
                    <SelectItem value="ctrf">CTRF JSON</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">{t('newCases')}</label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={importAutoCreate}
                    onCheckedChange={(value) => setImportAutoCreate(Boolean(value))}
                  />
                  <span>{t('importAutoCreateLabel')}</span>
                </label>
                <label className="mt-2 flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={importStrict}
                    onCheckedChange={(value) => setImportStrict(Boolean(value))}
                  />
                  <span>{t('importStrictLabel')}</span>
                </label>
                <p className="mt-1 text-xs text-muted-foreground">{t('importStrictDescription')}</p>
              </div>
            </div>

            {importSummary && (
              <div className="rounded-md border bg-muted/40 p-3 text-sm">
                <div className="mb-2 font-medium">
                  {t('importSummaryTitle')} — {String(importSummary.format).toUpperCase()}
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-5">
                  <div>{t('total')}: <strong>{importSummary.total}</strong></div>
                  <div>{t('matched')}: <strong className="text-emerald-600">{importSummary.matched}</strong></div>
                  <div>{t('updated')}: <strong>{importSummary.updated}</strong></div>
                  <div>{t('created')}: <strong>{importSummary.created}</strong></div>
                  <div>{t('unmatched')}: <strong className="text-amber-600">{importSummary.unmatched}</strong></div>
                </div>
                {Array.isArray(importSummary.results) && importSummary.results.length > 0 && (
                  <div className="mt-3 max-h-48 overflow-auto rounded border bg-background p-2 font-mono text-[11px] leading-relaxed">
                    {importSummary.results.map((row: any, idx: number) => (
                      <div key={idx} className="flex justify-between gap-2 py-0.5">
                        <span className="truncate" title={row.name}>{row.name}</span>
                        <span
                          className={
                            row.action === 'updated' || row.action === 'created'
                              ? 'text-emerald-600'
                              : row.action === 'unmatched'
                                ? 'text-amber-600'
                                : 'text-muted-foreground'
                          }
                        >
                          {row.action}{row.test_case_key ? ` → ${row.test_case_key}` : row.project_seq ? ` → TC-${row.project_seq}` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setIsImportOpen(false);
                resetImportDialog();
              }}
              disabled={isImporting}
            >
              {importSummary ? t('close') : t('cancel')}
            </Button>
             {!importSummary && (
              <Button onClick={handleImportResults} disabled={!importFile || isImporting} className="gap-2">
                {isImporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {isImporting ? t('importing') : t('importResults')}
              </Button>
             )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {testRun?.project_id && testRun?.id && isFeatureEnabled(projectFeatures, 'custom_fields') && (
        <div className="mt-6">
          <CustomFieldsPanel
            projectId={Number(testRun.project_id)}
            entityType="test_run"
            entityId={Number(testRun.id)}
            readOnly={!canWrite}
            canClear={canDelete}
            hideWhenEmpty
          />
        </div>
      )}

      <Dialog open={pendingBulkAction !== null} onOpenChange={(open) => { if (!open) setPendingBulkAction(null); }}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{pendingBulkAction?.label}</DialogTitle>
            <DialogDescription>
              {t('areYouSure')} {t('selectedResultsCount', { count: selectedResults().length })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={bulkBusy} onClick={() => setPendingBulkAction(null)}>{t('cancel')}</Button>
            <Button disabled={bulkBusy} onClick={() => { const action = pendingBulkAction; setPendingBulkAction(null); action?.run(); }}>{t('confirm')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pendingEditResultId !== null} onOpenChange={(open) => { if (!open) setPendingEditResultId(null); }}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t('unsavedChangesTitle')}</DialogTitle>
            <DialogDescription>{t('unsavedChangesMessage')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingEditResultId(null)}>{t('keepEditingModal')}</Button>
            <Button onClick={() => {
              setPendingEditResultId(null);
              if (pendingEditResultId !== null) {
                setEditValues((prev) => { const next = { ...prev }; if (editingResult !== null) delete next[editingResult]; return next; });
                setEditingResult(pendingEditResultId);
              }
            }}>{t('discardChangesModal')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Removing results discards recorded outcomes, so it asks first. */}
      <Dialog open={isRemoveDialogOpen} onOpenChange={(open) => { if (!open && !isRemovingResults) setIsRemoveDialogOpen(false); }}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t('removeFromRunTitle')}</DialogTitle>
            <DialogDescription>
              {t('removeFromRunConfirm', { count: selectedResults().length })}
            </DialogDescription>
          </DialogHeader>
          {selectedResults().length > 0 && (
            <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border px-3 py-2 text-sm">
              {selectedResults().map((r) => (
                <li key={r.id} className="truncate" title={r.test_case?.title || ''}>
                  {r.test_case?.title || `TC-${r.test_case?.project_seq ?? r.test_case_id}`}
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={isRemovingResults} onClick={() => setIsRemoveDialogOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={handleRemoveTestCases} disabled={isRemovingResults}>
              {isRemovingResults && <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />}
              {isRemovingResults ? t('removing') : t('removeFromRun')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isResetTimeDialogOpen} onOpenChange={(open) => { if (!open && !isResettingTime) setIsResetTimeDialogOpen(false); }}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t('resetTimeTitle')}</DialogTitle>
            <DialogDescription>{t('resetTimeConfirm')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={isResettingTime} onClick={() => setIsResetTimeDialogOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={handleResetTime} disabled={isResettingTime}>
              {isResettingTime && <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />}
              {isResettingTime ? t('resettingTime') : t('resetTime')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isDeleteDialogOpen} onOpenChange={(open) => {
        if (!isDeletingRun) setIsDeleteDialogOpen(open);
      }}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>{t('deleteTestRun')}</DialogTitle>
            <DialogDescription>
              {t('confirmDeleteTestRun', { name: testRun?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isDeletingRun}
              onClick={() => setIsDeleteDialogOpen(false)}
            >
              {t('cancel')}
            </Button>
            <Button type="button" variant="destructive" onClick={handleDeleteRun} disabled={isDeletingRun}>
              {isDeletingRun && <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />}
              {t('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
