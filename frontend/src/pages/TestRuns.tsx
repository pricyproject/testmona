import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Plus,
  History,
  Loader2,
  Search,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Edit,
  Folder,
  FileText,
  Calendar,
  User,
  Target,
  CheckCircle2,
  XCircle,
  PlayCircle,
  CircleDot,
  Ban,
  PauseCircle,
  Grid3X3,
  Trash2,
} from 'lucide-react';
import { testRunsAPI, testCasesAPI, sectionsAPI, usersAPI, testSuitesAPI, environmentsAPI, enumsAPI, testPlansAPI, milestonesAPI, getApiErrorMessage, type TestPlanTestCaseScope } from '@/lib/api';
import { TestRun, TestCase, TestCaseSection } from '@/types';
import { entityKey } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { useAuthStore } from '@/stores/authStore';
import { useToast } from '@/hooks/use-toast';

// Define User interface locally since it's not in types
interface User {
  id: number;
  username: string;
  email: string;
  full_name?: string;
  role: string;
  is_active: boolean;
}

interface Section extends TestCaseSection {
  subsections?: Section[];
}

interface PriorityOption {
  value: string;
  label: string;
  weight: number;
  color?: string;
  isDefault?: boolean;
}

export function TestRuns() {
  const { projectId } = useParams();
  return <ProjectTestRuns key={projectId} />;
}

function ProjectTestRuns() {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t, isRTL } = useTranslation();
  const { formatDateTime: fmtDateTime } = useDateFormat();
  const { user: currentUser } = useAuthStore();
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [runName, setRunName] = useState('');
  const [runDescription, setRunDescription] = useState('');
  const [environment, setEnvironment] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [estimatedDuration, setEstimatedDuration] = useState('');
  const [priority, setPriority] = useState('');
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);
  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});
  const runNameInputRef = useRef<HTMLInputElement>(null);
  const [testRuns, setTestRuns] = useState<TestRun[]>([]);
  const [testCases, setTestCases] = useState<TestCase[]>([]);
  const [testSuites, setTestSuites] = useState<any[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [environments, setEnvironments] = useState<any[]>([]);
  const [selectedTestCases, setSelectedTestCases] = useState<number[]>([]);
  const [planScope, setPlanScope] = useState<TestPlanTestCaseScope | null>(null);
  const [isPlanScopeLoading, setIsPlanScopeLoading] = useState(false);
  const [planScopeError, setPlanScopeError] = useState<string | null>(null);
  const planScopeAppliedRef = useRef(false);
  const selectionTouchedRef = useRef(false);
  const renameInFlight = useRef(false);
  const deleteInFlight = useRef(false);
  const [expandedSuites, setExpandedSuites] = useState<Set<number>>(new Set());
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [testRunSearchQuery, setTestRunSearchQuery] = useState(() => searchParams.get('q') || '');
  const [statusFilter, setStatusFilter] = useState(() => searchParams.get('status') || 'all');
  const [priorityFilter, setPriorityFilter] = useState(() => searchParams.get('priority') || 'all');
  const [assigneeFilter, setAssigneeFilter] = useState(() => searchParams.get('assignee') || 'all');
  const [currentPage, setCurrentPage] = useState(() => Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1));
  const [linkedPlanName, setLinkedPlanName] = useState<string | null>(null);
  const [linkedMilestoneName, setLinkedMilestoneName] = useState<string | null>(null);
  const [itemsPerPage, setItemsPerPage] = useState(6);
  const [isLoading, setIsLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const createInFlight = useRef(false);
  const mountedRef = useRef(false);
  const [isPrioritiesLoading, setIsPrioritiesLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [catalogueError, setCatalogueError] = useState<string | null>(null);
  const [catalogueLoading, setCatalogueLoading] = useState(false);
  const [catalogueAttempt, setCatalogueAttempt] = useState(0);
  const [listAttempt, setListAttempt] = useState(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  
  // Validate projectId from URL params
  const currentProjectId = parsePositiveQueryNumber(projectId ?? null) ?? null;
  // `plan_id` is the shared contract name; keep `test_plan_id` as a legacy alias
  // for links created before the contract was documented.
  const linkedTestPlanId = parsePositiveQueryNumber(searchParams.get('plan_id') ?? searchParams.get('test_plan_id'));
  const linkedMilestoneId = parsePositiveQueryNumber(searchParams.get('milestone_id'));
  const createFromQuery = searchParams.get('create') === '1';
  const linkedEnvironmentId = parsePositiveQueryNumber(
    searchParams.get('environment_id') || searchParams.get('environment')
  );

  const { canWrite: projectCanWrite, canDelete: projectCanDelete } = useProjectPermissions(currentProjectId);
  const { toast } = useToast();
  const [renamingRun, setRenamingRun] = useState<TestRun | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renameError, setRenameError] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [runToDelete, setRunToDelete] = useState<TestRun | null>(null);
  const [isDeletingRun, setIsDeletingRun] = useState(false);
  const [deleteRunError, setDeleteRunError] = useState('');

  const totalPages = Math.max(1, Math.ceil(testRuns.length / itemsPerPage));
  const hasActiveTestRunFilters =
    testRunSearchQuery.trim() !== '' ||
    statusFilter !== 'all' ||
    priorityFilter !== 'all' ||
    assigneeFilter !== 'all' ||
    Boolean(linkedEnvironmentId || linkedTestPlanId || linkedMilestoneId);
  const effectivePage = Math.min(currentPage, totalPages);
  const paginatedTestRuns = useMemo(() => {
    const startIndex = (effectivePage - 1) * itemsPerPage;
    return testRuns.slice(startIndex, startIndex + itemsPerPage);
  }, [testRuns, effectivePage, itemsPerPage]);
  const [priorityOptions, setPriorityOptions] = useState<PriorityOption[]>([]);
  const [priorityError, setPriorityError] = useState<string | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
  const paginationStart = testRuns.length === 0 ? 0 : (effectivePage - 1) * itemsPerPage + 1;
  const paginationEnd = Math.min(effectivePage * itemsPerPage, testRuns.length);
  const defaultPriorityValue = useMemo(
    () => priorityOptions.find((option) => option.isDefault)?.value || priorityOptions[0]?.value || '',
    [priorityOptions]
  );

  const getStatusMeta = (status: TestRun['status']) => {
    const normalizedStatus = status || 'pending';
    const statusConfig = {
      pending: {
        label: t('testRunStatusPending'),
        icon: CircleDot,
        badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-900/40 dark:text-slate-300 dark:border-slate-700',
        accentClass: 'from-slate-500 to-slate-400',
      },
      running: {
        label: t('testRunStatusRunning'),
        icon: PlayCircle,
        badgeClass: 'bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/40 dark:text-blue-300 dark:border-blue-700',
        accentClass: 'from-blue-500 to-cyan-400',
      },
      in_progress: {
        label: t('testRunStatusInProgress'),
        icon: PlayCircle,
        badgeClass: 'bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/40 dark:text-blue-300 dark:border-blue-700',
        accentClass: 'from-blue-500 to-cyan-400',
      },
      passed: {
        label: t('testRunStatusPassed'),
        icon: CheckCircle2,
        badgeClass: 'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/40 dark:text-emerald-300 dark:border-emerald-700',
        accentClass: 'from-emerald-500 to-lime-400',
      },
      failed: {
        label: t('testRunStatusFailed'),
        icon: XCircle,
        badgeClass: 'bg-red-100 text-red-700 border-red-200 dark:bg-red-900/40 dark:text-red-300 dark:border-red-700',
        accentClass: 'from-red-500 to-rose-400',
      },
      skipped: {
        label: t('testRunStatusSkipped'),
        icon: PauseCircle,
        badgeClass: 'bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/40 dark:text-amber-300 dark:border-amber-700',
        accentClass: 'from-amber-500 to-yellow-400',
      },
      blocked: {
        label: t('testRunStatusBlocked'),
        icon: Ban,
        badgeClass: 'bg-orange-100 text-orange-700 border-orange-200 dark:bg-orange-900/40 dark:text-orange-300 dark:border-orange-700',
        accentClass: 'from-orange-500 to-red-400',
      },
      completed: {
        label: t('testRunStatusCompleted'),
        icon: CheckCircle2,
        badgeClass: 'bg-indigo-100 text-indigo-700 border-indigo-200 dark:bg-indigo-900/40 dark:text-indigo-300 dark:border-indigo-700',
        accentClass: 'from-indigo-500 to-blue-400',
      },
    } satisfies Record<TestRun['status'], {
      label: string;
      icon: typeof CircleDot;
      badgeClass: string;
      accentClass: string;
    }>;

    return statusConfig[normalizedStatus] || statusConfig.pending;
  };

  const getAssigneeName = (run: TestRun) => {
    if (!run.assigned_to) return t('unassigned');
    const assignee = run.assignee ?? users.find((user) => user.id === run.assigned_to);
    return assignee?.full_name || assignee?.username || assignee?.email || t('unassigned');
  };

  const getProgressMeta = (run: TestRun) => {
    const total = Math.max(0, run.total_tests ?? 0);
    const executed = Math.max(0, run.executed_tests ?? 0);
    const rawPercent = total > 0 ? (run.progress_percent ?? (executed / total) * 100) : 0;
    const percent = Number.isFinite(rawPercent) ? Math.min(100, Math.max(0, Math.round(rawPercent))) : 0;

    return { total, executed, percent };
  };

  const getCompletionLabel = (run: TestRun) => {
    if (run.completed_at) {
      return fmtDateTime(run.completed_at);
    }

    return run.status === 'completed' ? t('completionTimeMissing') : t('notCompleted');
  };

  const getAssigneeFilterValue = (value?: number | 'me') => {
    if (value === 'me') {
      return currentUser?.id ? String(currentUser.id) : 'all';
    }

    return value ? String(value) : 'all';
  };

  const getSelectedAssigneeId = () => {
    if (!assignedTo) return undefined;
    if (assignedTo === 'me') return currentUser?.id;
    const selectedId = parseInt(assignedTo, 10);
    return Number.isInteger(selectedId) ? selectedId : undefined;
  };

  const formatDateTime = (date?: string) => {
    if (!date) return t('notStarted');
    return fmtDateTime(date) || t('unknown');
  };

  const getRunStartedAt = (run: TestRun) => run.started_at || undefined;

  const clearTestRunFilters = () => {
    setTestRunSearchQuery('');
    setStatusFilter('all');
    setPriorityFilter('all');
    setAssigneeFilter('all');
    setCurrentPage(1);
    if ((linkedEnvironmentId || linkedTestPlanId || linkedMilestoneId) && currentProjectId) {
      navigate(`/projects/${currentProjectId}/test-runs`, { replace: true });
    } else {
      setSearchParams((previous) => {
        const next = new URLSearchParams(previous);
        ['q', 'status', 'priority', 'assignee', 'page'].forEach((key) => next.delete(key));
        return next;
      }, { replace: true });
    }
  };

  useEffect(() => {
    setCurrentPage((page) => Math.min(page, totalPages));
  }, [totalPages]);

  useEffect(() => {
    const loadPriorityOptions = async () => {
      try {
        setIsPrioritiesLoading(true);
        const prioritiesData = await enumsAPI.getPriorities(currentProjectId ?? undefined);
        const apiPriorityOptions = (Array.isArray(prioritiesData) ? prioritiesData : [])
          .filter((item: any) => item?.name)
          .sort((a: any, b: any) => Number(b.value || 0) - Number(a.value || 0))
          .map((item: any) => ({
            value: String(item.name).toLowerCase(),
            label: ['low', 'medium', 'high', 'critical'].includes(String(item.name).toLowerCase()) ? t(String(item.name).toLowerCase()) : String(item.name),
            weight: Number(item.value || 0),
            color: item.color,
            isDefault: Boolean(item.is_default),
          }));

        setPriorityOptions(apiPriorityOptions);
        setPriorityError(null);

        const defaultOption =
          apiPriorityOptions.find((option) => option.isDefault) ||
          apiPriorityOptions[0];

        setPriority((currentPriority) =>
          currentPriority && apiPriorityOptions.some((option) => option.value === currentPriority)
            ? currentPriority
            : defaultOption?.value || ''
        );

        setPriorityFilter((currentFilter) =>
          currentFilter === 'all' || apiPriorityOptions.some((option) => option.value === currentFilter)
            ? currentFilter
            : 'all'
        );
      } catch (loadPriorityError) {
        console.error('Failed to load priority options from API:', loadPriorityError);
        setPriorityError(t('failedToLoadData'));
        setPriorityOptions([]);
        setPriority('');
        setPriorityFilter('all');
      } finally {
        setIsPrioritiesLoading(false);
      }
    };

    loadPriorityOptions();
  }, []);

  useEffect(() => {
    // Auto-focus on name input when dialog opens
    if (isCreateDialogOpen && runNameInputRef.current) {
      const timer = window.setTimeout(() => runNameInputRef.current?.focus(), 100);
      return () => window.clearTimeout(timer);
    }
  }, [isCreateDialogOpen]);

  useEffect(() => {
    if (!createFromQuery || !projectCanWrite) return;
    setIsCreateDialogOpen(true);
    // Pre-select environment if provided in URL
    if (linkedEnvironmentId) {
      setEnvironment(linkedEnvironmentId.toString());
    }
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('create');
      return next;
    }, { replace: true });
  }, [createFromQuery, linkedEnvironmentId, projectCanWrite, setSearchParams]);

  useEffect(() => {
    // A different plan means a different scope can be applied on next open.
    planScopeAppliedRef.current = false;
  }, [linkedTestPlanId]);

  // A plan's scope is the union of its linked requirements' test cases. Fetch
  // the whole projection once so the create dialog can preselect and preview it.
  useEffect(() => {
    let cancelled = false;

    if (!linkedTestPlanId) {
      setPlanScope(null);
      setPlanScopeError(null);
      setIsPlanScopeLoading(false);
      return () => { cancelled = true; };
    }

    setIsPlanScopeLoading(true);
    setPlanScope(null);
    setPlanScopeError(null);
    testPlansAPI.getAllTestCaseScope(linkedTestPlanId)
      .then((scope) => {
        if (!cancelled) setPlanScope(scope);
      })
      .catch((err) => {
        if (!cancelled) {
          console.error('Failed to load test plan scope:', err);
          setPlanScope(null);
          setPlanScopeError(getApiErrorMessage(err, t('planScopeLoadFailed')));
        }
      })
      .finally(() => {
        if (!cancelled) setIsPlanScopeLoading(false);
      });

    return () => { cancelled = true; };
  }, [linkedTestPlanId, t]);

  // Apply the plan scope when the create dialog opens. Runs once per opening so
  // a user's later manual deselection is never overwritten.
  useEffect(() => {
    if (!isCreateDialogOpen) {
      planScopeAppliedRef.current = false;
      selectionTouchedRef.current = false;
      return;
    }
    if (!linkedTestPlanId || !planScope || isPlanScopeLoading || planScopeAppliedRef.current || selectionTouchedRef.current) return;

    planScopeAppliedRef.current = true;
    setSelectedTestCases(planScope.items.map((testCase) => testCase.id));
  }, [isCreateDialogOpen, linkedTestPlanId, planScope, isPlanScopeLoading]);

  const scopeIds = planScope?.items.map((testCase) => testCase.id) ?? [];
  const hasUnsavedChanges = Boolean(
    runName.trim() || runDescription.trim() || assignedTo || estimatedDuration ||
    environment !== (linkedEnvironmentId?.toString() ?? '') || priority !== defaultPriorityValue ||
    selectedTestCases.length !== scopeIds.length || scopeIds.some((caseId) => !selectedTestCases.includes(caseId))
  );

  useEffect(() => {
    if (!currentProjectId) {
      setError(t('invalidProjectId'));
      setIsLoading(false);
      return;
    }
    const controller = new AbortController();
    setIsLoading(true);
    setError(null);
    const timeoutId = window.setTimeout(async () => {
      try {
        const runs = await testRunsAPI.getAllPages(currentProjectId, {
          search: testRunSearchQuery.trim(),
          status: statusFilter,
          priority: priorityFilter,
          assigned_to: parsePositiveQueryNumber(assigneeFilter),
          test_plan_id: linkedTestPlanId,
          milestone_id: linkedMilestoneId,
          environment_id: linkedEnvironmentId,
        }, controller.signal);
        if (!controller.signal.aborted) setTestRuns(runs);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Failed to load test runs:', err);
        setError(getApiErrorMessage(err, t('failedToLoadData')));
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    }, 250);

    return () => {
      controller.abort();
      window.clearTimeout(timeoutId);
    };
  }, [currentProjectId, testRunSearchQuery, statusFilter, priorityFilter, assigneeFilter, linkedTestPlanId, linkedMilestoneId, linkedEnvironmentId, listAttempt, t]);

  useEffect(() => {
    setCurrentPage(1);
  }, [testRunSearchQuery, statusFilter, priorityFilter, assigneeFilter, linkedTestPlanId, linkedMilestoneId, linkedEnvironmentId, itemsPerPage]);

  // Keep list filters/page shareable and reload-safe, like the run-detail
  // table. Linked plan/milestone/environment/create params are preserved.
  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    const sync = (key: string, value: string, fallback: string) => {
      if (value && value !== fallback) next.set(key, value);
      else next.delete(key);
    };
    sync('q', testRunSearchQuery.trim(), '');
    sync('status', statusFilter, 'all');
    sync('priority', priorityFilter, 'all');
    sync('assignee', assigneeFilter, 'all');
    sync('page', currentPage > 1 ? String(currentPage) : '', '');
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [testRunSearchQuery, statusFilter, priorityFilter, assigneeFilter, currentPage]);

  // Resolve linked-filter badges to names. Environments were previously only
  // loaded while the create dialog was open, so the badge always showed the
  // raw id; plan/milestone badges showed ids unconditionally.
  useEffect(() => {
    if (!linkedTestPlanId && !linkedMilestoneId && !linkedEnvironmentId) {
      setLinkedPlanName(null);
      setLinkedMilestoneName(null);
      return;
    }
    let cancelled = false;
    if (linkedEnvironmentId && currentProjectId) {
      environmentsAPI.getAll(currentProjectId)
        .then((rows) => { if (!cancelled) setEnvironments(Array.isArray(rows) ? rows : []); })
        .catch(() => { /* badge falls back to the raw id */ });
    }
    if (linkedTestPlanId) {
      testPlansAPI.getById(linkedTestPlanId)
        .then((plan) => { if (!cancelled) setLinkedPlanName(plan?.title || null); })
        .catch(() => { if (!cancelled) setLinkedPlanName(null); });
    }
    if (linkedMilestoneId) {
      milestonesAPI.getById(linkedMilestoneId)
        .then((milestone) => { if (!cancelled) setLinkedMilestoneName(milestone?.title || null); })
        .catch(() => { if (!cancelled) setLinkedMilestoneName(null); });
    }
    return () => { cancelled = true; };
  }, [linkedTestPlanId, linkedMilestoneId, linkedEnvironmentId, currentProjectId]);

  useEffect(() => {
    let cancelled = false;
    usersAPI.getAll().then((rows) => {
      if (!cancelled) setUsers(rows);
    }).catch((err: unknown) => { console.warn('Failed to load test run assignees:', err); setUsersError(t('failedToLoadUsers')); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!currentProjectId || !isCreateDialogOpen) return;
    const controller = new AbortController();
    setCatalogueLoading(true);
    setCatalogueError(null);
    Promise.all([
      testCasesAPI.getAllPages(currentProjectId, { maxPages: Infinity, signal: controller.signal }),
      testSuitesAPI.getAll(currentProjectId),
      sectionsAPI.getByProject(currentProjectId),
      environmentsAPI.getAll(currentProjectId),
    ]).then(([cases, suites, sectionRows, environmentRows]) => {
      if (controller.signal.aborted) return;
      setTestCases(cases);
      setTestSuites(suites);
      setSections(sectionRows);
      setEnvironments(environmentRows);
    }).catch((err: unknown) => {
      if (controller.signal.aborted) return;
      console.error('Failed to load the run case catalogue:', err);
      setCatalogueError(getApiErrorMessage(err, t('failedToLoadTestCasesForSelection')));
    }).finally(() => {
      if (!controller.signal.aborted) setCatalogueLoading(false);
    });
    return () => controller.abort();
  }, [currentProjectId, isCreateDialogOpen, catalogueAttempt, t]);

  const resetCreateForm = () => {
    setRunName('');
    setRunDescription('');
    setEnvironment(linkedEnvironmentId?.toString() ?? '');
    setAssignedTo('');
    setEstimatedDuration('');
    setPriority(defaultPriorityValue);
    setSelectedTestCases([]);
    setSearchQuery('');
    setExpandedSuites(new Set());
    setExpandedSections(new Set());
    setTouchedFields({});
    setCreateError(null);
  };

  const handleCreateTestRun = async () => {
    if (!projectCanWrite) {
      toast({ title: t('error'), description: t('failedToCreateTestRun'), variant: 'destructive' });
      return;
    }
    if (!currentProjectId || createInFlight.current || showUnsavedDialog ||
      catalogueLoading || catalogueError || isPlanScopeLoading || isPrioritiesLoading) return;
    const name = runName.trim();
    if (environment && !environments.some((env) => String(env.id) === environment)) {
      setEnvironment('');
      setCreateError(t('failedToLoadEnvironments'));
      return;
    }
    if (!name || selectedTestCases.length === 0) {
      setCreateError(t('pleaseEnterRunNameAndSelectCases'));
      if (!name) runNameInputRef.current?.focus();
      return;
    }
    const duration = estimatedDuration === '' ? undefined : Number(estimatedDuration);
    if (duration !== undefined && (!Number.isSafeInteger(duration) || duration < 0)) {
      setCreateError(t('invalidEstimatedDuration'));
      return;
    }

    createInFlight.current = true;
    try {
      setIsCreating(true);
      setCreateError(null);
      
      const newTestRun = await testRunsAPI.create({
        name,
        description: runDescription.trim() || undefined,
        project_id: currentProjectId,
        test_plan_id: linkedTestPlanId,
        milestone_id: linkedMilestoneId,
        status: 'pending',
        environment_id: environment ? parseInt(environment) : undefined,
        assigned_to: getSelectedAssigneeId(),
        estimated_duration: duration,
        priority: priority || undefined,
        // The API seeds one not-started result per case, so the run snapshots
        // the selected (or plan-preselected) scope atomically.
        test_case_ids: selectedTestCases,
      });

      if (!mountedRef.current) return;
      resetCreateForm();
      setIsCreateDialogOpen(false);
      
      // Navigate to the new test run detail page
      navigate(`/projects/${currentProjectId}/test-runs/${newTestRun.project_seq ?? newTestRun.id}`);
    } catch (err) {
      console.error('Failed to create test run:', err);
      setCreateError(getApiErrorMessage(err, t('failedToCreateTestRun')));
    } finally {
      createInFlight.current = false;
      setIsCreating(false);
    }
  };

  const openRenameDialog = (run: TestRun) => {
    setRenamingRun(run);
    setRenameName(run.name);
    setRenameError('');
  };

  const handleRenameSave = async () => {
    if (!renamingRun || renameInFlight.current) return;

    const trimmedName = renameName.trim();
    if (!trimmedName) {
      setRenameError(t('testRunNameRequired'));
      return;
    }
    if (trimmedName === renamingRun.name) {
      setRenamingRun(null);
      setRenameName('');
      setRenameError('');
      return;
    }

    renameInFlight.current = true;
    try {
      setIsRenaming(true);
      setRenameError('');
      const updatedRun = await testRunsAPI.update(renamingRun.id, { name: trimmedName });
      setTestRuns((prev) => prev.map((run) => (run.id === updatedRun.id ? { ...run, ...updatedRun } : run)));
      setRenamingRun(null);
      setRenameName('');
    } catch (err) {
      console.error('Failed to rename test run:', err);
      setRenameError(getApiErrorMessage(err, t('testRunRenameFailed')));
    } finally {
      renameInFlight.current = false;
      setIsRenaming(false);
    }
  };

  const handleDeleteRun = async () => {
    if (!runToDelete || deleteInFlight.current) return;

    deleteInFlight.current = true;
    try {
      setIsDeletingRun(true);
      setDeleteRunError('');
      await testRunsAPI.delete(runToDelete.id);
      setTestRuns((prev) => prev.filter((run) => run.id !== runToDelete.id));
      setRunToDelete(null);
      toast({ title: t('success'), description: t('testRunDeletedSuccessfully') });
    } catch (err) {
      console.error('Failed to delete test run:', err);
      setDeleteRunError(getApiErrorMessage(err, t('failedToDeleteTestRun')));
    } finally {
      deleteInFlight.current = false;
      setIsDeletingRun(false);
    }
  };

  const handleDialogClose = (open: boolean) => {
    if (createInFlight.current) return;
    if (!open && hasUnsavedChanges) {
      setIsCreateDialogOpen(false);
      setShowUnsavedDialog(true);
    } else {
      resetCreateForm();
      setIsCreateDialogOpen(open);
    }
  };

  const handleUnsavedConfirm = (discard: boolean) => {
    setShowUnsavedDialog(false);
    if (discard) {
      resetCreateForm();
      setIsCreateDialogOpen(false);
    } else {
      setIsCreateDialogOpen(true);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleCreateTestRun();
    }
  };

  // Helper functions for hierarchical selection
  const toggleSectionExpansion = (sectionId: string) => {
    const newExpanded = new Set(expandedSections);
    if (newExpanded.has(sectionId)) {
      newExpanded.delete(sectionId);
    } else {
      newExpanded.add(sectionId);
    }
    setExpandedSections(newExpanded);
  };

  const toggleTestCaseSelection = (testCaseId: number) => {
    selectionTouchedRef.current = true;
    const newSelected = new Set(selectedTestCases);
    if (newSelected.has(testCaseId)) {
      newSelected.delete(testCaseId);
    } else {
      newSelected.add(testCaseId);
    }
    setSelectedTestCases(Array.from(newSelected));
  };

  const selectAllInSection = (sectionTestCases: TestCase[]) => {
    selectionTouchedRef.current = true;
    const sectionIds = sectionTestCases.map(tc => tc.id);
    const newSelected = new Set(selectedTestCases);
    sectionIds.forEach(id => newSelected.add(id));
    setSelectedTestCases(Array.from(newSelected));
  };

  const deselectAllInSection = (sectionTestCases: TestCase[]) => {
    selectionTouchedRef.current = true;
    const sectionIds = sectionTestCases.map(tc => tc.id);
    const newSelected = selectedTestCases.filter(id => !sectionIds.includes(id));
    setSelectedTestCases(newSelected);
  };

  // Build hierarchical section structure
  const buildSectionHierarchy = (sections: Section[]): Section[] => {
    const sectionMap = new Map<number, Section>();
    const rootSections: Section[] = [];

    // Create map of all sections
    sections.forEach(section => {
      sectionMap.set(section.id, { ...section, subsections: [] });
    });

    // Build hierarchy
    sections.forEach(section => {
      const sectionWithSubs = sectionMap.get(section.id)!;
      const parent = section.parent_section_id ? sectionMap.get(section.parent_section_id) : undefined;
      if (parent && parent.id !== section.id) {
        parent.subsections!.push(sectionWithSubs);
      } else {
        rootSections.push(sectionWithSubs);
      }
    });

    return rootSections;
  };

  // Get test cases for a section (including subsections)
  const getTestCasesForSection = (section: Section): TestCase[] => {
    let sectionTestCases = testCases.filter(tc => {
      // Match test cases to sections using section_id
      return tc.section_id === section.id;
    });
    
    if (section.subsections) {
      section.subsections.forEach(subsection => {
        sectionTestCases = [...sectionTestCases, ...getTestCasesForSection(subsection)];
      });
    }
    
    return sectionTestCases;
  };

  // Toggle section selection
  const caseSearch = searchQuery.trim().toLowerCase();
  const sectionNameById = useMemo(() => new Map(sections.map((section) => [section.id, section.name])), [sections]);
  const suiteNameById = useMemo(() => new Map(testSuites.map((suite) => [suite.id, suite.name])), [testSuites]);
  const selectedCaseSet = useMemo(() => new Set(selectedTestCases), [selectedTestCases]);
  const matchesCase = (testCase: TestCase) => !caseSearch ||
    [testCase.title, testCase.description, String(testCase.project_seq ?? testCase.id),
      testCase.section_id ? sectionNameById.get(testCase.section_id) : undefined,
      testCase.test_suite_id ? suiteNameById.get(testCase.test_suite_id) : undefined]
      .some((value) => value?.toLowerCase().includes(caseSearch));
  const matchingCases = testCases.filter(matchesCase);
  
  // Render section tree recursively
  const renderSection = (section: Section, level = 0) => {
    const totalSectionTestCases = getTestCasesForSection(section);
    const sectionTestCases = caseSearch ? totalSectionTestCases.filter(matchesCase) : totalSectionTestCases;
    if (sectionTestCases.length === 0) return null;
    const isExpanded = Boolean(caseSearch) || expandedSections.has(section.id.toString());
    const isAllSelected = sectionTestCases.length > 0 && sectionTestCases.every(tc => selectedCaseSet.has(tc.id));
    const isPartiallySelected = sectionTestCases.some(tc => selectedCaseSet.has(tc.id));

    return (
      <div key={section.id} className="border-b border-slate-200 last:border-b-0 dark:border-slate-800">
        <div
          className="flex flex-col gap-2 bg-white p-3 transition-colors hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800/60 sm:flex-row sm:items-center sm:justify-between"
          style={{ paddingInlineStart: `${level * 20 + 12}px` }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 w-9 shrink-0 rounded-lg p-0"
              aria-label={`${isExpanded ? t('collapse') : t('expand')}: ${section.name}`}
              aria-expanded={isExpanded}
              disabled={Boolean(caseSearch)}
              onClick={() => toggleSectionExpansion(section.id.toString())}
            >
              {isExpanded ? (
                <ChevronDown className="h-4 w-4 text-slate-500" />
              ) : (
                <ChevronRight className={`h-4 w-4 text-slate-500 ${isRTL ? 'rotate-180' : ''}`} />
              )}
            </Button>
            <Checkbox
              checked={isAllSelected || (isPartiallySelected ? 'indeterminate' : false)}
              aria-label={`${t('selectAllInSection')}: ${section.name}`}
              onCheckedChange={(checked) => checked ? selectAllInSection(sectionTestCases) : deselectAllInSection(sectionTestCases)}
            />
            <Folder className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <span className="truncate text-sm font-semibold text-slate-900 dark:text-white" title={section.name}>{section.name}</span>
            <Badge variant="secondary" className="shrink-0 bg-slate-100 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              {sectionTestCases.length} {t('cases')}
            </Badge>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => selectAllInSection(sectionTestCases)}
              aria-label={`${t('selectAllInSection')}: ${section.name}`}
              className="min-h-9 rounded-lg text-xs"
            >
              {t('selectAll')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => deselectAllInSection(sectionTestCases)}
              aria-label={`${t('deselectAll')}: ${section.name}`}
              className="min-h-9 rounded-lg text-xs"
            >
              {t('deselectAll')}
            </Button>
          </div>
        </div>
        
        {isExpanded && (
          <div className="divide-y divide-slate-100 bg-white dark:divide-slate-800 dark:bg-slate-900">
            {sectionTestCases
              .filter((testCase) => testCase.section_id === section.id)
              .map((testCase) => (
                <label
                  key={testCase.id}
                  className="flex cursor-pointer items-center gap-3 p-3 transition-colors hover:bg-blue-50/70 dark:hover:bg-blue-950/20"
                  style={{ paddingInlineStart: `${(level + 1) * 20 + 12}px` }}
                >
                  <Checkbox
                    checked={selectedCaseSet.has(testCase.id)}
                    aria-label={testCase.title}
                    onCheckedChange={() => toggleTestCaseSelection(testCase.id)}
                    className="shrink-0"
                  />
                  <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-slate-900 dark:text-white" title={testCase.title}>{testCase.title}</div>
                    {testCase.description && (
                      <div className="truncate text-xs text-slate-600 dark:text-slate-300" title={testCase.description}>
                        {testCase.description.length > 80 ? `${testCase.description.substring(0, 80)}...` : testCase.description}
                      </div>
                    )}
                  </div>
                  <Badge variant="outline" className="shrink-0 border-slate-200 text-xs dark:border-slate-700">
                    {t(testCase.priority)}
                  </Badge>
                </label>
              ))}
          </div>
        )}
        
        {isExpanded && section.subsections?.map((subsection) => renderSection(subsection, level + 1))}
      </div>
    );
  };

  const hierarchicalSections = useMemo(() => buildSectionHierarchy(sections), [sections]);
  const knownSections = new Set(sections.map((section) => section.id));
  const knownSuites = new Set(testSuites.map((suite) => suite.id));
  const uncategorizedCases = matchingCases.filter((testCase) =>
    (testCase.section_id == null || !knownSections.has(testCase.section_id)) &&
    (testCase.test_suite_id == null || !knownSuites.has(testCase.test_suite_id)));

  return (
    <div className={`space-y-6 ${isRTL ? 'rtl' : 'ltr'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold">{t('testRunsTitle')}</h1>
          <p className="text-gray-600">{t('testRunsDescription')}</p>
        </div>
        <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => navigate(`/projects/${currentProjectId}/matrix-runs`)}
        >
          <Grid3X3 className="h-4 w-4 me-2" />
          {t('matrixRunsTitle')}
        </Button>
        <Dialog open={isCreateDialogOpen} onOpenChange={handleDialogClose}>
          {projectCanWrite && (
            <DialogTrigger asChild>
              <Button type="button">
                <Plus className="h-4 w-4 me-2" />
                {t('createTestRun')}
              </Button>
            </DialogTrigger>
          )}
          <DialogContent isRTL={isRTL} className={`max-h-[92vh] overflow-hidden p-0 sm:max-w-[1100px] ${isRTL ? 'rtl' : 'ltr'}`} onKeyDown={handleKeyDown}>
            <form onSubmit={(event) => { event.preventDefault(); handleCreateTestRun(); }}>
            <div className="max-h-[92vh] overflow-y-auto bg-slate-50 dark:bg-slate-950">
            <DialogHeader className="border-b border-slate-200 bg-white px-6 py-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-start gap-3">
                <div className="rounded-2xl bg-blue-600 p-3 text-white shadow-lg shadow-blue-600/20">
                  <PlayCircle className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <DialogTitle className="text-2xl font-bold text-slate-950 dark:text-white">{t('createNewTestRun')}</DialogTitle>
                  <DialogDescription className="max-w-3xl text-sm leading-6 text-slate-600 dark:text-slate-400">
                    {t('createTestRunDescription')}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <div className="grid gap-5 p-6 lg:grid-cols-2">
              {/* Basic Information */}
              <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
                <h3 className="flex items-center gap-2 text-lg font-semibold text-slate-950 dark:text-white">
                  <Target className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                  {t('basicInformation')}
                </h3>
                
                <div className="space-y-2">
                  <Label htmlFor="runName" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {t('runName')} *
                  </Label>
                  <div className="space-y-1">
                    <Input
                      ref={runNameInputRef}
                      id="runName"
                      value={runName}
                      onChange={(e) => setRunName(e.target.value)}
                      onBlur={() => setTouchedFields({...touchedFields, runName: true})}
                      aria-invalid={Boolean(touchedFields.runName && runName.trim() === '')}
                      aria-describedby="runNameHint"
                      className={`h-12 rounded-xl bg-white text-base dark:bg-slate-950 ${touchedFields.runName && runName.trim() === '' ? 'border-red-300 focus-visible:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      placeholder={t('enterRunName')}
                      maxLength={200}
                    />
                    <div id="runNameHint" className="flex justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
                      <span>{t('enterRunName')}</span>
                      <span>{runName.length}/200</span>
                    </div>
                  </div>
                </div>
                
                <div className="space-y-2">
                  <Label htmlFor="runDescription" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {t('runDescriptionLabel')}
                  </Label>
                  <div className="space-y-1">
                    <Textarea
                      id="runDescription"
                      value={runDescription}
                      onChange={(e) => setRunDescription(e.target.value)}
                      placeholder={t('enterRunDescription')}
                      rows={5}
                      maxLength={1000}
                      className="rounded-xl border-slate-200 bg-white text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                    <div className="flex justify-between gap-3 text-xs text-slate-500">
                      <span>{t('enterRunDescription')}</span>
                      <span>{runDescription.length}/1000</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Scheduling and Assignment */}
              <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
                <h3 className="flex items-center gap-2 text-lg font-semibold text-slate-950 dark:text-white">
                  <Calendar className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                  {t('testRunAssignment')}
                </h3>
                
                <div className="space-y-2">
                  <Label htmlFor="assignedTo" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {t('assignedToLabel')}
                  </Label>
                  <Select value={assignedTo || 'none'} onValueChange={(value) => setAssignedTo(value === 'none' ? '' : value)}>
                    <SelectTrigger id="assignedTo" className="h-11 rounded-xl border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950">
                      <SelectValue placeholder={t('selectAssignee')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t('unassigned')}</SelectItem>
                      {currentUser && <SelectItem value="me">{t('meCurrentUser')}</SelectItem>}
                      {users.filter((user) => user.id !== currentUser?.id).map((user) => (
                        <SelectItem key={user.id} value={user.id.toString()}>
                          {user.full_name || user.username} ({user.email})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {usersError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{usersError}</p>}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="estimatedDuration" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {t('estimatedDuration')}
                  </Label>
                  <Input
                    id="estimatedDuration"
                    type="number"
                    min={0}
                    step={1}
                    value={estimatedDuration}
                    onChange={(e) => setEstimatedDuration(e.target.value)}
                    className="h-11 rounded-xl border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950"
                    placeholder={t('estimatedDurationPlaceholder')}
                  />
                </div>
              </div>

              {/* Test Configuration */}
              <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
                <h3 className="flex items-center gap-2 text-lg font-semibold text-slate-950 dark:text-white">
                  <Target className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                  {t('testConfiguration')}
                </h3>
                
                <div className="space-y-2">
                  <Label htmlFor="environment" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {t('environmentLabel')}
                  </Label>
                  <Select value={environment || 'none'} onValueChange={(value) => setEnvironment(value === 'none' ? '' : value)}>
                    <SelectTrigger id="environment" className="h-11 rounded-xl border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950">
                      <SelectValue placeholder={t('selectTestEnvironment')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t('noEnvironment')}</SelectItem>
                      {environments.map((env) => (
                        <SelectItem key={env.id} value={env.id.toString()}>
                          {env.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                
                <div className="space-y-2">
                  <Label htmlFor="priority" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {t('priority')}
                  </Label>
                  <Select value={priority} onValueChange={setPriority} disabled={isPrioritiesLoading || priorityOptions.length === 0}>
                    <SelectTrigger id="priority" className="h-11 rounded-xl border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950">
                      <SelectValue placeholder={t('selectPriority')} />
                    </SelectTrigger>
                    <SelectContent>
                      {priorityOptions.length === 0 ? (
                        <SelectItem value="no-priorities" disabled>
                          {isPrioritiesLoading ? t('loading') : t('noData')}
                        </SelectItem>
                      ) : (
                        priorityOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                  {priorityError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{priorityError}</p>}
                </div>
              </div>

              {/* Test Case Selection */}
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem] sm:items-start" dir={isRTL ? 'rtl' : 'ltr'}>
                  <div className="min-w-0" dir={isRTL ? 'rtl' : 'ltr'}>
                    <h3 className="flex items-center gap-2 text-lg font-semibold text-slate-950 dark:text-white" style={{ justifyContent: 'flex-start' }}>
                      <FileText className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                      {t('testCaseSelection')}
                    </h3>
                    <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                      {t('createTestRunDescription')}
                    </p>
                  </div>
                  <div className="flex justify-start sm:justify-end">
                    {selectedTestCases.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => { selectionTouchedRef.current = true; setSelectedTestCases([]); }}
                        className="min-h-9 rounded-xl"
                      >
                        {t('clearAll')}
                      </Button>
                    )}
                  </div>
                </div>
                
                {/* Search */}
                <div className="relative">
                  <Search className={`absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400`} />
                  <Input
                    dir={isRTL ? 'rtl' : 'ltr'}
                    aria-label={t('searchTestCases')}
                    placeholder={t('searchTestCases')}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="h-11 rounded-xl border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950"
                    style={{ paddingInlineStart: '2.75rem' }}
                  />
                </div>

                {/* Selection Summary */}
                <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4 dark:border-blue-900/40 dark:bg-blue-950/30">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <span className="text-sm font-semibold text-blue-900 dark:text-blue-100">
                      {t('selectedCount', { count: selectedTestCases.length })}
                    </span>
                    <span className="text-xs font-medium text-blue-700 dark:text-blue-200">
                      {testCases.length} {t('total')}
                    </span>
                  </div>
                </div>

                {linkedTestPlanId && (
                  <div className="rounded-2xl border border-violet-200 bg-violet-50 p-4 dark:border-violet-900/40 dark:bg-violet-950/30">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-center gap-2 text-sm font-semibold text-violet-900 dark:text-violet-100">
                        <Target className="h-4 w-4" />
                        {t('planScopeLabel')}
                      </div>
                      {isPlanScopeLoading ? (
                        <span className="flex items-center gap-2 text-xs font-medium text-violet-700 dark:text-violet-200">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {t('planScopeLoading')}
                        </span>
                      ) : planScope ? (
                        <span className="text-xs font-medium text-violet-700 dark:text-violet-200">
                          {t('planScopeSummary', {
                            cases: planScope.total,
                            requirements: planScope.requirement_count,
                          })}
                        </span>
                      ) : null}
                    </div>
                    {planScopeError ? (
                      <p className="mt-2 text-xs text-red-600 dark:text-red-400">{planScopeError}</p>
                    ) : planScope && planScope.total === 0 ? (
                      <p className="mt-2 text-xs text-violet-700 dark:text-violet-300">{t('planScopeEmpty')}</p>
                    ) : planScope ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className="border-violet-300 bg-white/70 text-violet-700 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200">
                          {planScope.test_plan_title}
                        </Badge>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="rounded-xl"
                          onClick={() => { selectionTouchedRef.current = true; setSelectedTestCases(planScope.items.map((testCase) => testCase.id)); }}
                        >
                          {t('planScopeApply')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )}

                {/* Hierarchical Selection with improved height and scrolling */}
                <div className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800">
                  <div className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-950">
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="flex items-center gap-1 text-slate-600 dark:text-slate-300">
                        <span className="hidden sm:inline">{t('hoverToSeeDescriptions')}</span>
                        <span className="sm:hidden">{t('tapToSelect')}</span>
                      </span>
                      <span className="font-semibold text-slate-500 dark:text-slate-400">
                        {selectedTestCases.length} {t('selected')}
                      </span>
                    </div>
                  </div>
                  
                  {/* Scrollable content area with max height */}
                  <div className="max-h-[430px] overflow-y-auto bg-white dark:bg-slate-900">
                    {catalogueLoading && <p className="p-4 text-sm" role="status">{t('loading')}</p>}
                    {!catalogueLoading && !catalogueError && matchingCases.length === 0 && (
                      <p className="p-4 text-sm">{t('noTestCasesFound')}</p>
                    )}
                    {/* Sections */}
                    {!catalogueLoading && !catalogueError && hierarchicalSections.length > 0 && (
                      <div className="border-b border-slate-200 dark:border-slate-800">
                        <div className="bg-slate-50 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                          {t('sectionsSubsections')}
                        </div>
                        {hierarchicalSections.map(section => renderSection(section))}
                      </div>
                    )}

                    {/* Test Suites */}
                    {!catalogueLoading && !catalogueError && testSuites.length > 0 && (
                      <div className="border-b border-slate-200 dark:border-slate-800">
                        <div className="bg-slate-50 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                          {t('testSuitesLabel')}
                        </div>
                        {testSuites.map((suite) => {
                          const suiteTestCases = testCases.filter(tc => tc.test_suite_id === suite.id);
                          const filteredSuiteTestCases = suiteTestCases.filter(matchesCase);
                          const displaySuiteTestCases = filteredSuiteTestCases.filter(tc => !(tc.section_id != null && knownSections.has(tc.section_id)));
                          const isSuiteExpanded = expandedSuites.has(suite.id);
                          
                          // Skip suite if no test cases match search
                          if (displaySuiteTestCases.length === 0) {
                            return null;
                          }
                          
                          const isAllSelected = filteredSuiteTestCases.every(tc => selectedCaseSet.has(tc.id));
                          const isPartiallySelected = filteredSuiteTestCases.some(tc => selectedCaseSet.has(tc.id));

                          return (
                            <div key={suite.id} className="border-b border-slate-200 last:border-b-0 dark:border-slate-800">
                              <div className="flex flex-col gap-2 bg-white px-4 py-3 transition-colors hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800/60 sm:flex-row sm:items-center sm:justify-between">
                                <div className="flex min-w-0 flex-1 items-center gap-2">
                                  <Checkbox
                                    checked={isAllSelected || (isPartiallySelected ? 'indeterminate' : false)}
                                    aria-label={`${t('selectAll')}: ${suite.name}`}
                                    onCheckedChange={(checked) => checked ? selectAllInSection(filteredSuiteTestCases) : deselectAllInSection(filteredSuiteTestCases)}
                                    className="h-3.5 w-3.5"
                                  />
                                  <Folder className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                                  <span className="truncate text-sm font-semibold text-slate-900 dark:text-white" title={suite.name}>{suite.name}</span>
                                  <Badge variant="secondary" className="h-5 shrink-0 bg-slate-100 px-2 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                    {suiteTestCases.length}
                                  </Badge>
                                </div>
                                <div className="flex shrink-0 gap-2">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => selectAllInSection(filteredSuiteTestCases)}
                                    aria-label={`${t('selectAll')}: ${suite.name}`}
                                    className="min-h-9 rounded-lg text-xs"
                                  >
                                    {t('selectAll')}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => deselectAllInSection(filteredSuiteTestCases)}
                                    aria-label={`${t('deselectAll')}: ${suite.name}`}
                                    className="min-h-9 rounded-lg text-xs"
                                  >
                                    {t('deselectAll')}
                                  </Button>
                                </div>
                              </div>
                            
                              {/* Only show first 50 test cases per suite until Load more, including while searching */}
                              <div className="divide-y divide-slate-100 bg-white dark:divide-slate-800 dark:bg-slate-900">
                                {displaySuiteTestCases
                                  .slice(0, isSuiteExpanded ? undefined : 50)
                                  .map((testCase) => (
                                    <label key={testCase.id} className="flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors hover:bg-blue-50/70 dark:hover:bg-blue-950/20">
                                      <Checkbox
                                        checked={selectedCaseSet.has(testCase.id)}
                                        aria-label={testCase.title}
                                        onCheckedChange={() => toggleTestCaseSelection(testCase.id)}
                                        className="shrink-0"
                                      />
                                      <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                                      <div className="flex-1 min-w-0">
                                        <span className="block truncate text-sm font-medium text-slate-900 dark:text-white" title={testCase.title}>{testCase.title}</span>
                                        {testCase.description && (
                                          <p className="truncate text-xs text-slate-600 dark:text-slate-300" title={testCase.description}>
                                            {testCase.description.length > 60 ? `${testCase.description.substring(0, 60)}...` : testCase.description}
                                          </p>
                                        )}
                                      </div>
                                      <Badge variant="outline" className="shrink-0 border-slate-200 text-xs dark:border-slate-700">
                                        {t(testCase.priority)}
                                      </Badge>
                                    </label>
                                  ))}
                                {displaySuiteTestCases.length > 50 && !isSuiteExpanded && (
                                  <div className="bg-slate-50 px-4 py-2 text-center dark:bg-slate-950">
                                    <span className="me-2 text-xs text-slate-600 dark:text-slate-300">
                                      {t('showingTestCasesRange', { start: 1, end: 50, total: displaySuiteTestCases.length })}
                                    </span>
                                    <Button type="button" variant="ghost" size="sm" className="min-h-9 text-xs" onClick={() => setExpandedSuites((prev) => new Set(prev).add(suite.id))}>
                                      {t('loadMore')}
                                    </Button>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Uncategorized Test Cases */}
                    {!catalogueLoading && !catalogueError && uncategorizedCases.length > 0 && (
                      <div>
                        <div className="bg-slate-50 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                          {t('uncategorizedTestCases')}
                        </div>
                        <div className="divide-y divide-slate-100 bg-white dark:divide-slate-800 dark:bg-slate-900">
                          {uncategorizedCases
                            .map((testCase) => (
                              <label key={testCase.id} className="flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors hover:bg-blue-50/70 dark:hover:bg-blue-950/20">
                                <Checkbox
                                  checked={selectedCaseSet.has(testCase.id)}
                                  aria-label={testCase.title}
                                  onCheckedChange={() => toggleTestCaseSelection(testCase.id)}
                                  className="shrink-0"
                                />
                                <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                                <div className="flex-1 min-w-0">
                                  <span className="block truncate text-sm font-medium text-slate-900 dark:text-white" title={testCase.title}>{testCase.title}</span>
                                  {testCase.description && (
                                    <p className="truncate text-xs text-slate-600 dark:text-slate-300" title={testCase.description}>
                                      {testCase.description.length > 60 ? `${testCase.description.substring(0, 60)}...` : testCase.description}
                                    </p>
                                  )}
                                </div>
                                <Badge variant="outline" className="shrink-0 border-slate-200 text-xs dark:border-slate-700">
                                  {t(testCase.priority)}
                                </Badge>
                              </label>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
            
            {(catalogueError || createError) && (
              <div role="alert" className="mx-6 mb-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
                {catalogueError || createError}
                {catalogueError && (
                  <Button type="button" variant="ghost" onClick={() => setCatalogueAttempt((attempt) => attempt + 1)}>
                    {t('retry')}
                  </Button>
                )}
              </div>
            )}
            
            <DialogFooter
              className="sticky bottom-0 grid grid-cols-1 gap-3 border-t border-slate-200 bg-white/95 px-6 py-4 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95 sm:grid-cols-[minmax(0,1fr)_auto]"
              dir={isRTL ? 'rtl' : 'ltr'}
            >
              <div className="rounded-xl bg-slate-50 px-3 py-2 text-start text-xs text-slate-600 dark:bg-slate-950/70 dark:text-slate-300">
                {t('ctrlEnterToSubmit')}
              </div>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleDialogClose(false)}
                  disabled={isCreating}
                  className="rounded-xl"
                >
                  {t('cancel')}
                </Button>
                <Button
                  type="submit"
                  disabled={!runName.trim() || selectedTestCases.length === 0 || isPrioritiesLoading ||
                    isCreating || catalogueLoading || Boolean(catalogueError) || isPlanScopeLoading}
                  className="rounded-xl bg-blue-600 shadow-lg shadow-blue-600/20 hover:bg-blue-700"
                >
                  {isCreating && <Loader2 className="h-4 w-4 animate-spin me-2" />}
                  {isCreating ? t('creating') : `${t('createTestRun')} (${selectedTestCases.length} ${t('cases')})`}
                </Button>
              </div>
            </DialogFooter>
            </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Unsaved Changes Confirmation Dialog */}
        <Dialog open={showUnsavedDialog} onOpenChange={(open) => { if (!open) handleUnsavedConfirm(false); }}>
          <DialogContent isRTL={isRTL} className="sm:max-w-[400px]">
            <DialogHeader>
              <DialogTitle>{t('unsavedChangesTitle')}</DialogTitle>
              <DialogDescription>
                {t('unsavedChangesModalMessage')}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleUnsavedConfirm(false)}>
                {t('keepEditingModal')}
              </Button>
              <Button type="button" onClick={() => handleUnsavedConfirm(true)}>
                {t('discardChangesModal')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      <Card className="border-slate-200/80 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-950">
        <CardContent className="p-4">
          <div className="grid gap-3 lg:grid-cols-[1fr_180px_180px_220px_auto] lg:items-end">
            <div className="space-y-2">
              <Label htmlFor="test-run-search" className="text-sm font-medium text-slate-700 dark:text-slate-200">
                {t('searchTestRuns')}
              </Label>
              <div className="relative">
                <Search className={`absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400`} />
                <Input
                  id="test-run-search"
                   value={testRunSearchQuery}
                  onChange={(event) => setTestRunSearchQuery(event.target.value)}
                  placeholder={t('searchTestRunsPlaceholder')}
                  className="ps-9"
                  maxLength={200}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="test-run-status-filter" className="text-sm font-medium text-slate-700 dark:text-slate-200">{t('status')}</Label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger id="test-run-status-filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('allStatuses')}</SelectItem>
                  <SelectItem value="pending">{t('testRunStatusPending')}</SelectItem>
                  <SelectItem value="running">{t('testRunStatusRunning')}</SelectItem>
                  <SelectItem value="in_progress">{t('testRunStatusInProgress')}</SelectItem>
                  <SelectItem value="completed">{t('testRunStatusCompleted')}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="test-run-priority-filter" className="text-sm font-medium text-slate-700 dark:text-slate-200">{t('priority')}</Label>
              <Select value={priorityFilter} onValueChange={setPriorityFilter} disabled={isPrioritiesLoading}>
                <SelectTrigger id="test-run-priority-filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('allPriorities')}</SelectItem>
                  {priorityOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="test-run-assignee-filter" className="text-sm font-medium text-slate-700 dark:text-slate-200">{t('assignedToLabel')}</Label>
              <Select value={assigneeFilter} onValueChange={setAssigneeFilter}>
                <SelectTrigger id="test-run-assignee-filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('allAssignees')}</SelectItem>
                  {users.map((user) => (
                    <SelectItem key={user.id} value={String(user.id)}>
                      {user.full_name || user.username || user.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-2 lg:mb-0">
              {isLoading && testRuns.length > 0 && (
                <span role="status" className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  {t('loading')}
                </span>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={clearTestRunFilters}
                disabled={!hasActiveTestRunFilters}
              >
                {t('clearFilters')}
              </Button>
            </div>
          </div>

          {(linkedEnvironmentId || linkedTestPlanId || linkedMilestoneId) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {linkedEnvironmentId && <Badge variant="secondary">{t('environmentLabel')}: {environments.find((env) => String(env.id) === String(linkedEnvironmentId))?.name ?? linkedEnvironmentId}</Badge>}
              {linkedTestPlanId && <Badge variant="secondary">{t('testPlans')}: {linkedPlanName ?? linkedTestPlanId}</Badge>}
              {linkedMilestoneId && <Badge variant="secondary">{t('milestones')}: {linkedMilestoneName ?? linkedMilestoneId}</Badge>}
              <Button type="button" variant="ghost" size="sm" className="min-h-9" onClick={clearTestRunFilters}>{t('clearFilters')}</Button>
            </div>
          )}

          {currentUser?.id && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                type="button"
                variant={assigneeFilter === String(currentUser.id) ? 'default' : 'outline-solid'}
                size="sm"
                onClick={() => setAssigneeFilter(getAssigneeFilterValue('me'))}
              >
                {t('myAssignedRuns')}
              </Button>
              {assigneeFilter === String(currentUser.id) && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setAssigneeFilter('all')}>
                  {t('showAllRuns')}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Test Runs List */}
      {isLoading && testRuns.length === 0 ? (
        <div className="flex items-center justify-center py-12" role="status" aria-live="polite">
          <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
          <span className="ms-2">{t('loadingTestRuns')}</span>
        </div>
      ) : error && testRuns.length === 0 ? (
        <div className="space-y-3 py-12 text-center text-red-600" role="alert">
          <p>{error}</p>
          {currentProjectId && (
            <Button type="button" variant="outline" onClick={() => setListAttempt((attempt) => attempt + 1)}>
              {t('retry')}
            </Button>
          )}
        </div>
      ) : testRuns.length === 0 ? (
        <div className="text-center py-12">
          <History className="h-12 w-12 mx-auto text-gray-400 mb-4" />
          <h3 className="text-lg font-semibold text-gray-700 mb-2">
            {hasActiveTestRunFilters ? t('noMatchingTestRunsFound') : t('noTestRunsFound')}
          </h3>
          <p className="text-gray-500 mb-4">
            {hasActiveTestRunFilters ? t('adjustTestRunFilters') : t('createFirstTestRun')}
          </p>
          {hasActiveTestRunFilters ? (
            <Button variant="outline" onClick={clearTestRunFilters}>
              {t('clearFilters')}
            </Button>
          ) : projectCanWrite ? (
            <Button onClick={() => setIsCreateDialogOpen(true)}>
              <Plus className="me-2 h-4 w-4" />
              {t('createTestRun')}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-5">
          {error && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200" role="alert">
              <span>{error}</span>
              <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={() => setListAttempt((attempt) => attempt + 1)}>{t('retry')}</Button>
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {paginatedTestRuns.map((run) => {
              const statusMeta = getStatusMeta(run.status);
              const StatusIcon = statusMeta.icon;
              const startedAt = getRunStartedAt(run);
              const progress = getProgressMeta(run);

              return (
                <Card
                  key={run.id}
                  className="group relative cursor-pointer overflow-hidden border-slate-200/80 bg-white shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xl dark:border-slate-800 dark:bg-slate-950"
                  onClick={() => navigate(`/projects/${currentProjectId}/test-runs/${run.project_seq ?? run.id}`)}
                >
                  <div className={`absolute inset-x-0 top-0 h-1 bg-linear-to-r ${statusMeta.accentClass}`} />
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                          <span>{t('runId')}: {entityKey('TR', run)}</span>
                          <span className="h-1 w-1 rounded-full bg-slate-300 dark:bg-slate-600" />
                          <span>{t('projectIdLabel')}: {run.project_id}</span>
                        </div>
                        <CardTitle className="line-clamp-2 text-lg leading-tight text-slate-950 dark:text-slate-50" title={run.name}>
                          <a href={`/projects/${currentProjectId}/test-runs/${run.project_seq ?? run.id}`} onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); navigate(`/projects/${currentProjectId}/test-runs/${run.project_seq ?? run.id}`); }} className="hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
                            {run.name}
                          </a>
                        </CardTitle>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge variant="outline" className={`shrink-0 gap-1.5 border px-2.5 py-1 font-semibold ${statusMeta.badgeClass}`}>
                          <StatusIcon className="h-3.5 w-3.5" />
                          {statusMeta.label}
                        </Badge>
                        {projectCanWrite && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-9 w-9 shrink-0 rounded-lg p-0 text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            aria-label={t('renameTestRun')}
                            title={t('renameTestRun')}
                            onClick={(event) => {
                              event.stopPropagation();
                              openRenameDialog(run);
                            }}
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                        )}
                        {projectCanDelete && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-9 w-9 shrink-0 rounded-lg p-0 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                            aria-label={t('deleteTestRun')}
                            title={t('deleteTestRun')}
                            onClick={(event) => {
                              event.stopPropagation();
                              setRunToDelete(run);
                              setDeleteRunError('');
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {run.description && (
                      <p className="line-clamp-2 text-sm text-slate-600 dark:text-slate-300" title={run.description}>
                        {run.description}
                      </p>
                    )}

                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          {t('executionProgress')}
                        </p>
                        <p className="mt-1 text-sm font-bold text-slate-900 dark:text-slate-50">
                          {t('completedOfTotal', { completed: progress.executed, total: progress.total })}
                        </p>
                      </div>
                      <div
                        className="grid h-14 w-14 shrink-0 place-items-center rounded-full"
                        style={{
                          background: `conic-gradient(rgb(37 99 235) ${progress.percent * 3.6}deg, rgb(226 232 240) 0deg)`,
                        }}
                        role="progressbar"
                        aria-valuenow={progress.percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={t('progressPercent', { percent: progress.percent })}
                      >
                        <div className="grid h-10 w-10 place-items-center rounded-full bg-white text-xs font-black text-slate-900 dark:bg-slate-950 dark:text-slate-50">
                          {progress.percent}%
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900/70">
                        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                          <Calendar className="h-3.5 w-3.5" />
                          {t('started')}
                        </div>
                        <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100" title={startedAt ? fmtDateTime(startedAt) : t('notStarted')}>
                          {formatDateTime(startedAt)}
                        </p>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900/70">
                        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                          <Target className="h-3.5 w-3.5" />
                          {t('completion')}
                        </div>
                        <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100" title={getCompletionLabel(run)}>
                          {getCompletionLabel(run)}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-sm dark:border-slate-800">
                      <div className="flex min-w-0 items-center gap-2 text-slate-600 dark:text-slate-300">
                        <User className="h-4 w-4 shrink-0 text-slate-400" />
                         <span className="truncate" title={getAssigneeName(run)}>
                           {getAssigneeName(run)}
                        </span>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0 text-blue-600 hover:text-blue-700 dark:text-blue-400"
                        onClick={(event) => {
                          event.stopPropagation();
                          navigate(`/projects/${currentProjectId}/test-runs/${run.project_seq ?? run.id}`);
                        }}
                      >
                        {t('viewDetails')}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-950 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-slate-600 dark:text-slate-300">
              {t('showing', { start: paginationStart, end: paginationEnd, total: testRuns.length })}
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <Label htmlFor="test-run-items-per-page" className="text-sm text-slate-600 dark:text-slate-300">{t('itemsPerPage')}:</Label>
                <Select value={itemsPerPage.toString()} onValueChange={(value) => setItemsPerPage(parseInt(value, 10))}>
                  <SelectTrigger id="test-run-items-per-page" className="h-9 w-20">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="6">6</SelectItem>
                    <SelectItem value="9">9</SelectItem>
                    <SelectItem value="12">12</SelectItem>
                    <SelectItem value="24">24</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between gap-2 sm:justify-start">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                  disabled={effectivePage === 1}
                >
                  <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
                  {t('previous')}
                </Button>
                <span className="min-w-24 text-center text-sm font-medium text-slate-700 dark:text-slate-200">
                  {t('pageOf', { current: effectivePage, total: totalPages })}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                  disabled={effectivePage === totalPages}
                >
                  {t('next')}
                  <ChevronRight className="h-4 w-4 rtl:rotate-180" />
                </Button>
              </div>
            </div>
          </div>

          <Dialog
            open={renamingRun !== null}
            onOpenChange={(open) => {
              if (!open && !isRenaming) {
                setRenamingRun(null);
                setRenameError('');
              }
            }}
          >
            <DialogContent isRTL={isRTL} className="sm:max-w-[425px]">
              <form onSubmit={(event) => { event.preventDefault(); handleRenameSave(); }}>
              <DialogHeader>
                <DialogTitle>{t('renameTestRun')}</DialogTitle>
                <DialogDescription>{t('testRunDetailsDescription')}</DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <Label htmlFor="renameRunName" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                  {t('runName')}
                </Label>
                <Input
                  id="renameRunName"
                  value={renameName}
                  maxLength={200}
                  autoFocus
                  onChange={(e) => setRenameName(e.target.value)}
                  placeholder={t('enterRunName')}
                />
                {renameError && (
                  <p className="text-sm text-red-600 dark:text-red-400">{renameError}</p>
                )}
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isRenaming}
                  onClick={() => {
                    setRenamingRun(null);
                    setRenameError('');
                  }}
                >
                  {t('cancel')}
                </Button>
                <Button type="submit" disabled={isRenaming}>
                  {isRenaming && <Loader2 className="h-4 w-4 animate-spin me-2" />}
                  {t('save')}
                </Button>
              </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <Dialog
            open={runToDelete !== null}
            onOpenChange={(open) => {
              if (!open && !isDeletingRun) {
                setRunToDelete(null);
                setDeleteRunError('');
              }
            }}
          >
            <DialogContent isRTL={isRTL} className="sm:max-w-[425px]">
              <DialogHeader>
                <DialogTitle>{t('deleteTestRun')}</DialogTitle>
                <DialogDescription>
                  {t('confirmDeleteTestRun', { name: runToDelete?.name ?? '' })}
                </DialogDescription>
              </DialogHeader>
              {deleteRunError && (
                <p className="text-sm text-red-600 dark:text-red-400">{deleteRunError}</p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isDeletingRun}
                  onClick={() => {
                    setRunToDelete(null);
                    setDeleteRunError('');
                  }}
                >
                  {t('cancel')}
                </Button>
                <Button type="button" variant="destructive" onClick={handleDeleteRun} disabled={isDeletingRun}>
                  {isDeletingRun && <Loader2 className="h-4 w-4 animate-spin me-2" />}
                  {t('delete')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}

    </div>
  );
}

function parsePositiveQueryNumber(value: string | null) {
  const parsed = value ? Number(value) : undefined;
  return parsed && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}
