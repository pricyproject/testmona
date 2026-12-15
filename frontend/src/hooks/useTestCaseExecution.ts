import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from '@/hooks/useTranslation';
import { useResolvedEntityId } from '@/hooks/useResolvedEntityId';
import { useToast } from '@/hooks/use-toast';
import { useAuthStore } from '@/stores/authStore';
import {
  datasetsAPI,
  defectsAPI,
  executionSettingsAPI,
  getApiErrorMessage,
  testCasesAPI,
  testResultsAPI,
  testRunsAPI,
  usersAPI,
  type GlobalParameter,
  type TestDataset,
} from '@/lib/api';
import { loadProjectParameters, paramsToMap, resolveParameters } from '@/utils/parameters';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import {
  type TestStep,
  type ExecutionPhase,
  type DefectLinkType,
  type NewDefectDraft,
  type IterationStatusMap,
} from '@/components/TestCases/execution/types';
import type { ExecutionStatus } from '@/components/TestCases/execution/statusConfig';

const isValidHttpUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return true; // empty is allowed
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

const COMPLETED_STATUSES = new Set(['pass', 'passed', 'fail', 'failed', 'block', 'blocked', 'skip', 'skipped']);
const isCompletedResultStatus = (status?: string | null) =>
  COMPLETED_STATUSES.has(String(status || '').toLowerCase().replace('-', '_'));

interface FormSnapshot {
  status: ExecutionStatus;
  notes: string;
  logs: string;
  defectLink: string;
  customLink: string;
  blockerReason: string;
  assignee: string;
  selectedFailureStepNumber: string;
  failureStepActual: string;
  selectedDefectId: string;
  linkType: DefectLinkType;
}
// Serialized fingerprint of the editable result fields, used to detect unsaved
// changes. Timer state is intentionally excluded — it persists on its own.
const snapshotOf = (s: FormSnapshot): string => JSON.stringify(s);

const BACKEND_STEP_TO_STATUS: Record<string, ExecutionStatus> = {
  passed: 'passed', pass: 'passed',
  failed: 'failed', fail: 'failed',
  blocked: 'blocked', block: 'blocked',
  skipped: 'skipped', skip: 'skipped', pending: 'pending',
};
// Stable, order-independent fingerprint of per-step outcomes for dirty detection.
const serializeStepMap = (steps: TestStep[], map: Record<number, ExecutionStatus>): string =>
  JSON.stringify(steps.map((s) => map[s.step_number] || 'pending'));
// Same idea for per-iteration outcomes on data-driven cases.
const serializeIterationMap = (rowCount: number, map: IterationStatusMap): string =>
  JSON.stringify(Array.from({ length: rowCount }, (_, i) => map[i] || 'pending'));

const STATUS_TO_BACKEND: Record<string, string> = { passed: 'pass', failed: 'fail', blocked: 'block', skipped: 'skip' };
const BACKEND_TO_STATUS: Record<string, ExecutionStatus> = {
  passed: 'passed', pass: 'passed',
  failed: 'failed', fail: 'failed',
  blocked: 'blocked', block: 'blocked',
  skipped: 'skipped', skip: 'skipped',
  // "not executed yet" — stored canonically as not_started, shown as the
  // unselected "Not Started" state in the execution UI.
  pending: 'pending', not_started: 'pending',
};

/**
 * All state, effects and handlers for the test-case execution page. Kept apart
 * from presentation so the page and its sub-components stay declarative.
 */
export function useTestCaseExecution() {
  const navigate = useNavigate();
  const { projectId, testRunId, testCaseId } = useParams();
  // The URL carries per-project sequences; resolve both to global ids.
  const { id: runGlobalId, loading: runLoading } = useResolvedEntityId(projectId, 'test-runs', testRunId);
  const { id: tcGlobalId, loading: tcLoading } = useResolvedEntityId(projectId, 'test-cases', testCaseId);
  const { isRTL, t } = useTranslation();
  const { toast } = useToast();
  const { user: currentUser } = useAuthStore();

  // --- Core execution result fields ---
  const [executionStatus, setExecutionStatus] = useState<ExecutionStatus>('pending');
  const [executionNotes, setExecutionNotes] = useState('');
  const [executionLogs, setExecutionLogs] = useState('');
  const [assignee, setAssignee] = useState('');
  const [defectLink, setDefectLink] = useState('');
  const [customLink, setCustomLink] = useState('');
  // Structured triage reason for blocked executions (environment, test_data, …).
  const [blockerReason, setBlockerReason] = useState('');
  const [selectedFailureStepNumber, setSelectedFailureStepNumber] = useState('');
  const [failureStepActual, setFailureStepActual] = useState('');
  const [testResultId, setTestResultId] = useState<number | null>(null);
  const [retestNeeded, setRetestNeeded] = useState(false);
  const [requireDefectOnFailure, setRequireDefectOnFailure] = useState(false);

  // --- Defects ---
  const [defects, setDefects] = useState<any[]>([]);
  const [availableDefects, setAvailableDefects] = useState<any[]>([]);
  const [resultDefectLinks, setResultDefectLinks] = useState<any[]>([]);
  const [selectedDefectId, setSelectedDefectId] = useState('');
  const [linkType, setLinkType] = useState<DefectLinkType>('found');
  const [isLinkingDefect, setIsLinkingDefect] = useState(false);
  const [updatingDefectStatusId, setUpdatingDefectStatusId] = useState<number | null>(null);
  const [unlinkingDefectLinkId, setUnlinkingDefectLinkId] = useState<number | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [isDefectDialogOpen, setIsDefectDialogOpen] = useState(false);
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);
  const [defectTouchedFields, setDefectTouchedFields] = useState<Record<string, boolean>>({});
  const defectTitleInputRef = useRef<HTMLInputElement>(null);
  const [newDefect, setNewDefect] = useState<NewDefectDraft>({
    title: '', description: '', severity: 'medium', priority: 'high',
  });
  const defectOpenedWithRef = useRef<NewDefectDraft | null>(null);
  const hasUnsavedChanges = defectOpenedWithRef.current
    ? newDefect.title !== defectOpenedWithRef.current.title
      || newDefect.description !== defectOpenedWithRef.current.description
      || newDefect.severity !== defectOpenedWithRef.current.severity
      || newDefect.priority !== defectOpenedWithRef.current.priority
    : newDefect.title.trim() !== '' || newDefect.description.trim() !== '';

  // --- Timer ---
  const [manualTimeAdjustment, setManualTimeAdjustment] = useState(0);
  const [executionStartedAt, setExecutionStartedAt] = useState<string | null>(null);
  const executionStartedAtRef = useRef<string | null>(null);
  const setExecutionStart = useCallback((startedAt: string | null) => {
    executionStartedAtRef.current = startedAt;
    setExecutionStartedAt(startedAt);
  }, []);
  // Fingerprint of the last loaded/saved form state for unsaved-change detection.
  const savedSnapshotRef = useRef<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  // Wall-clock baseline so the timer stays accurate even when background tabs
  // throttle setInterval. Every external change goes through rebaseTimer.
  const timerBaselineRef = useRef<{ seconds: number; atMs: number }>({ seconds: 0, atMs: Date.now() });
  const rebaseTimer = useCallback((seconds: number) => {
    const safe = Math.max(0, Number.isFinite(seconds) ? Math.round(seconds) : 0);
    timerBaselineRef.current = { seconds: safe, atMs: Date.now() };
    setElapsedSeconds(safe);
  }, []);
  const [isPaused, setIsPaused] = useState(false);
  const [pausedAt, setPausedAt] = useState<string | null>(null);
  const [totalPausedTime, setTotalPausedTime] = useState(0);
  const [executionState, setExecutionState] = useState<ExecutionPhase>('idle');
  // Live elapsed value read straight off the wall-clock baseline so callers
  // (save, pause, add-time) never use a value that's up to a second stale.
  const computeElapsed = useCallback(() => {
    if (executionState === 'running' && !isPaused && executionStartedAtRef.current) {
      const { seconds, atMs } = timerBaselineRef.current;
      return Math.max(0, Math.round(seconds + (Date.now() - atMs) / 1000));
    }
    return elapsedSeconds;
  }, [executionState, isPaused, elapsedSeconds]);
  const [manualTimeEntry, setManualTimeEntry] = useState('');
  const [showManualTimeDialog, setShowManualTimeDialog] = useState(false);
  const [showResetTimerDialog, setShowResetTimerDialog] = useState(false);

  // --- Page data ---
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const savingRef = useRef(false); // re-entry guard against double-submit
  const mountedRef = useRef(false);
  const timingWrites = useRef<Promise<void>>(Promise.resolve());
  const [timingSaveFailed, setTimingSaveFailed] = useState(false);
  const defectSubmitRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [allTestCases, setAllTestCases] = useState<any[]>([]);
  const [runCasesLoadError, setRunCasesLoadError] = useState(false);
  const [runCasesAttempt, setRunCasesAttempt] = useState(0);
  const [testCase, setTestCase] = useState<any>(null);
  const [testSteps, setTestSteps] = useState<TestStep[]>([]);
  const [testStepsLoadError, setTestStepsLoadError] = useState(false);
  const [testRun, setTestRun] = useState<any>(null);
  const [executionHistory, setExecutionHistory] = useState<any[]>([]);
  const [historyLoadError, setHistoryLoadError] = useState(false);

  // --- Data-driven iterations ---
  const [dataset, setDataset] = useState<TestDataset | null>(null);
  const [datasetId, setDatasetId] = useState<number | null>(null);
  const [datasetLoadError, setDatasetLoadError] = useState(false);
  const [activeIteration, setActiveIteration] = useState(0);
  const [iterationStatuses, setIterationStatuses] = useState<IterationStatusMap>({});
  const savedIterationSnapshotRef = useRef<string | null>(null);
  const [globalParams, setGlobalParams] = useState<GlobalParameter[]>([]);

  // --- Per-step outcomes (multistep cases) ---
  const [stepStatuses, setStepStatuses] = useState<Record<number, ExecutionStatus>>({});
  const savedStepSnapshotRef = useRef<string | null>(null);
  const setStepStatus = (stepNumber: number, status: ExecutionStatus) =>
    setStepStatuses((prev) => {
      // Clicking the active outcome again clears it back to pending.
      if (prev[stepNumber] === status) {
        const next = { ...prev };
        delete next[stepNumber];
        return next;
      }
      return { ...prev, [stepNumber]: status };
    });


  const restoreTimingFromResult = useCallback((result: any) => {
    // execution_time already includes manual_time_adjustment from the backend.
    const totalTime = result?.execution_time || 0;
    const manualAdjustment = result?.manual_time_adjustment || 0;
    const totalPaused = result?.total_paused_time || 0;
    const startedAt = result?.execution_started_at || null;

    setExecutionStart(startedAt);

    // Backend doesn't recompute execution_time while "running" — project to now
    // so a freshly-loaded running timer doesn't snap forward on the next save.
    const isRunningOnServer = result?.execution_state === 'running';
    const startedAtMs = startedAt ? new Date(startedAt).getTime() : NaN;
    let baseline = totalTime;
    if (isRunningOnServer && Number.isFinite(startedAtMs)) {
      const projected = Math.max(0, (Date.now() - startedAtMs) / 1000 - totalPaused + manualAdjustment);
      baseline = Math.max(totalTime, projected);
    }
    rebaseTimer(baseline);
    setManualTimeAdjustment(manualAdjustment);
    setTotalPausedTime(totalPaused);
  }, [rebaseTimer, setExecutionStart]);

  // Tick the timer from wall-clock + baseline while running.
  useEffect(() => {
    if (!executionStartedAt || isPaused || executionState !== 'running') return;
    const tick = () => {
      const { seconds, atMs } = timerBaselineRef.current;
      setElapsedSeconds(Math.max(0, Math.round(seconds + (Date.now() - atMs) / 1000)));
    };
    tick();
    const intervalId = window.setInterval(tick, 1000);
    const onVisible = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [executionStartedAt, isPaused, executionState]);

  // Load test case + run + steps + history. The `cancelled` guard prevents a
  // slow response for a previous case from overwriting the current one when the
  // tester pages quickly through prev/next.
  useEffect(() => {
    let cancelled = false;
    const loadTestData = async () => {
      if (runLoading || tcLoading) return;  // wait for the seq -> id resolution
      if (!projectId || !testRunId || !testCaseId) {
        setLoadError(t('failedToLoadTestCaseOrTestRun'));
        setIsLoading(false);
        return;
      }
      try {
        setIsLoading(true);
        setLoadError(null);

        const currentProjectId = parseInt(projectId);
        const currentTestRunId = runGlobalId;
        const currentTestCaseId = tcGlobalId;
        if ([currentProjectId, currentTestRunId, currentTestCaseId].some(Number.isNaN)) {
          setLoadError(t('failedToLoadTestCaseOrTestRun'));
          return;
        }

        const runData = await testRunsAPI.getById(currentTestRunId);
        if (cancelled) return;
        if (Number(runData.project_id) !== currentProjectId) {
          setLoadError(t('testCaseOrRunNotFoundInProject'));
          return;
        }
        setTestRun(runData);

        const [caseData, runCaseResults] = await Promise.all([
          testCasesAPI.getById(currentTestCaseId),
          testResultsAPI.getAllPages(currentTestRunId, currentTestCaseId),
        ]);
        if (cancelled) return;

        const testCaseProjectId = caseData.project_id == null ? null : Number(caseData.project_id);
        const result = runCaseResults.filter((row) =>
          row.test_run_id === currentTestRunId && row.test_case_id === currentTestCaseId).pop();

        if (!result || (testCaseProjectId !== null && testCaseProjectId !== currentProjectId)) {
          setLoadError(t('testCaseOrRunNotFoundInProject'));
          return;
        }

        let loadedDataset: TestDataset | null = null;
        setDatasetId(caseData.dataset_id ?? null);
        setDatasetLoadError(false);
        if (caseData.dataset_id) {
          try {
            loadedDataset = await datasetsAPI.get(caseData.dataset_id);
          } catch (datasetError) {
            // Surface this instead of silently downgrading a data-driven case
            // to a plain status picker (saving then would wipe its iteration
            // results). The save path refuses while this flag is set.
            console.error('Failed to load dataset:', datasetError);
            loadedDataset = null;
            if (!cancelled) setDatasetLoadError(true);
          }
        }
        if (cancelled) return;
        const loadedIterations: IterationStatusMap = {};
        for (const iteration of result.iteration_results ?? []) {
          if (Number.isInteger(iteration.row_index)) {
            loadedIterations[iteration.row_index] = BACKEND_TO_STATUS[iteration.status] || 'pending';
          }
        }
        setDataset(loadedDataset);
        setIterationStatuses(loadedIterations);
        savedIterationSnapshotRef.current = serializeIterationMap(loadedDataset?.rows.length ?? 0, loadedIterations);

        const snapshotStatus = BACKEND_TO_STATUS[result.status] || 'pending';
        const snapshot: FormSnapshot = {
          status: snapshotStatus,
          notes: result.actual_result ?? result.comments ?? '',
          logs: result.logs || '',
          defectLink: result.defect_link || '',
          customLink: result.custom_link || '',
          blockerReason: result.blocker_reason || '',
          assignee: String(result.executed_by ?? runData.assigned_to ?? currentUser?.id ?? ''),
          selectedFailureStepNumber: '',
          failureStepActual: '',
          selectedDefectId: '',
          linkType: snapshotStatus === 'blocked' ? 'blocked_by' : 'found',
        };
        setExecutionStatus(snapshot.status);
        setExecutionNotes(snapshot.notes);
        setExecutionLogs(snapshot.logs);
        setDefectLink(snapshot.defectLink);
        setCustomLink(snapshot.customLink);
        setBlockerReason(snapshot.blockerReason);
        setAssignee(snapshot.assignee);
        setLinkType(snapshot.linkType);
        savedSnapshotRef.current = snapshotOf(snapshot);
        setTestResultId(result.id);
        setResultDefectLinks(result.defect_links ?? []);
        setRetestNeeded(Boolean(result.retest_needed));
        restoreTimingFromResult(result);
        const phase: ExecutionPhase = result.execution_state ||
          (isCompletedResultStatus(result.status) ? 'completed' : 'idle');
        setExecutionState(phase);
        setIsPaused(phase === 'paused');
        setPausedAt(result.paused_at ?? null);
        setTestCase(caseData);

        if (caseData.is_multistep) {
          try {
            const [steps, outcomes] = await Promise.all([
              testCasesAPI.getSteps(currentTestCaseId),
              testResultsAPI.getStepResults(result.id),
            ]);
            if (cancelled) return;
            const loadedStatuses: Record<number, ExecutionStatus> = {};
            for (const outcome of outcomes) {
              loadedStatuses[outcome.step_number] = BACKEND_STEP_TO_STATUS[outcome.step_status] || 'pending';
            }
            setTestSteps(steps);
            setStepStatuses(loadedStatuses);
            savedStepSnapshotRef.current = serializeStepMap(steps, loadedStatuses);
            setTestStepsLoadError(false);
          } catch (stepsError) {
            if (cancelled) return;
            console.error('Failed to fetch test steps:', stepsError);
            setTestSteps([]);
            setTestStepsLoadError(true);
          }
        } else {
          setTestSteps([]);
          setTestStepsLoadError(false);
        }

        // History enriches only its own card; it must not keep the whole
        // execution page on the loading spinner.
        void testCasesAPI.getExecutionHistory(currentTestCaseId, 50)
          .then((history) => {
            if (cancelled) return;
            setExecutionHistory(history);
            setHistoryLoadError(false);
          })
          .catch((historyError) => {
            if (cancelled) return;
            console.error('Failed to load execution history:', historyError);
            setHistoryLoadError(true);
            setExecutionHistory([]);
          });
      } catch (error) {
        if (cancelled) return;
        console.error('Failed to load test data:', error);
        setLoadError(t('failedToLoadTestCaseOrTestRun'));
        toast({ title: t('error'), description: t('failedToLoadTestCaseOrTestRun'), variant: 'destructive' });
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    loadTestData();
    return () => { cancelled = true; };
  }, [projectId, testCaseId, testRunId, runGlobalId, tcGlobalId, runLoading, tcLoading, restoreTimingFromResult]);

  // Auto-focus the defect title when the dialog opens.
  useEffect(() => {
    if (isDefectDialogOpen) {
      const id = setTimeout(() => defectTitleInputRef.current?.focus(), 100);
      return () => clearTimeout(id);
    }
  }, [isDefectDialogOpen]);

  // Only fetch the run's cases once the seq -> global id has resolved.
  // Passing an unresolved NaN drops the test_run_id filter and would pull
  // every result in the system, corrupting the "X of N" count and the
  // prev/next list (cycling through cases that aren't in this run).
  // Kept as a callback (not effect-local) so a successful save can refresh
  // the header dots/progress, which previously stayed stale until the user
  // navigated to another case and back.
  const loadRunCases = useCallback(async () => {
    if (!testRunId || !Number.isFinite(runGlobalId)) return;
    try {
      const results = await testResultsAPI.getAllPages(runGlobalId);
      if (!mountedRef.current) return;
      const cases = new Map(results.map((row) => [row.test_case_id, {
        id: row.test_case_id,
        projectSeq: row.test_case?.project_seq ?? null,
        title: row.test_case?.title || `${t('testCaseLabel')} #${row.test_case_id}`,
        status: row.status,
      }]));
      setAllTestCases([...cases.values()]);
      setRunCasesLoadError(false);
    } catch (error) {
      if (!mountedRef.current) return;
      console.error('Failed to load the run\'s test cases:', error);
      setRunCasesLoadError(true);
    }
  }, [testRunId, runGlobalId, t]);

  // Load users + the test cases in this run (for navigation). Uses a functional
  // default for assignee so it never clobbers a value set elsewhere and doesn't
  // need `assignee` in its deps (which would refetch on every keystroke).
  useEffect(() => {
    let cancelled = false;

    // The users list only enriches labels and the assignee picker, and a viewer
    // is not allowed to list users at all. Load it in its own try/catch so a 403
    // here can't take the run's case list down with it.
    const loadUsers = async () => {
      try {
        const allUsers = await usersAPI.getAll();
        if (cancelled) return;
        setUsers(Array.isArray(allUsers) ? allUsers : []);
      } catch (error) {
        if (cancelled) return;
        if ((error as any)?.response?.status !== 403) {
          console.error('Failed to load users:', error);
        }
        if (currentUser) setUsers([currentUser]);
      } finally {
        if (!cancelled && currentUser) setAssignee((prev) => prev || currentUser.id.toString());
      }
    };

    void Promise.all([loadUsers(), loadRunCases()]);
    return () => { cancelled = true; };
  }, [currentUser, runCasesAttempt, loadRunCases]);

  // Load defects for this project / test case.
  useEffect(() => {
    let cancelled = false;
    const loadExistingDefects = async () => {
      if (!projectId || !testCaseId) return;
      try {
        // Walk past the API's default first page: the picker filters this list
        // client-side, so a truncated catalogue makes older defects
        // unreachable. Page in 500s (bounded, deduped by id) instead of
        // stopping at the first 500.
        const pageSize = 500;
        const byId = new Map<number, any>();
        for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
          const page = await defectsAPI.getAll(parseInt(projectId), pageIndex * pageSize, pageSize);
          if (!Array.isArray(page) || page.length === 0) break;
          const previousSize = byId.size;
          page.forEach((defect: any) => byId.set(defect.id, defect));
          if (page.length < pageSize) break;
          if (byId.size === previousSize) break;
        }
        const allDefects = Array.from(byId.values());
        if (cancelled) return;
        setAvailableDefects(Array.isArray(allDefects) ? allDefects : []);
        const currentTestCaseId = tcGlobalId;
        const currentTestRunId = runGlobalId;
        setDefects(allDefects.filter((defect: any) => {
          const linkedTestCaseId = Number(defect.test_case_id);
          const linkedTestRunId = defect.test_run_id == null ? null : Number(defect.test_run_id);
          return linkedTestCaseId === currentTestCaseId && (linkedTestRunId === null || linkedTestRunId === currentTestRunId);
        }));
      } catch (error) {
        if (cancelled) return;
        console.error('Failed to load existing defects:', error);
        setDefects([]);
        setAvailableDefects([]);
      }
    };
    loadExistingDefects();
    return () => { cancelled = true; };
  }, [projectId, testCaseId, testRunId, tcGlobalId, runGlobalId]);

  const loadResultDefectLinks = useCallback(async (resultId: number | null) => {
    if (!resultId) {
      setResultDefectLinks([]);
      return;
    }
    try {
      const links = await testResultsAPI.getDefectLinks(resultId);
      setResultDefectLinks(Array.isArray(links) ? links : []);
    } catch (error) {
      console.error('Failed to load defect links:', error);
      setResultDefectLinks([]);
    }
  }, []);

  useEffect(() => {
    const numericProjectId = Number(projectId);
    if (!Number.isFinite(numericProjectId)) {
      setGlobalParams([]);
      return;
    }
    let cancelled = false;
    loadProjectParameters(numericProjectId)
      .then((rows) => { if (!cancelled) setGlobalParams(rows); })
      .catch(() => { if (!cancelled) setGlobalParams([]); });
    return () => { cancelled = true; };
  }, [projectId]);

  const globalMap = useMemo(() => paramsToMap(globalParams), [globalParams]);
  const hasIterations = !!dataset && Array.isArray(dataset.rows) && dataset.rows.length > 0;
  const activeRow = hasIterations ? (dataset!.rows[activeIteration] || {}) : null;
  const resolveGlobals = (text: string | null | undefined): string => resolveParameters(text, globalMap);
  const substitute = (text: string | null | undefined): string =>
    resolveParameters(text, activeRow ? { ...globalMap, ...activeRow } : globalMap);

  const derivedIterationStatus = useMemo<ExecutionStatus | null>(() => {
    if (!hasIterations) return null;
    const statuses = dataset!.rows.map((_, i) => iterationStatuses[i] || 'pending');
    if (statuses.some((s) => s === 'pending')) return 'pending';
    if (statuses.includes('failed')) return 'failed';
    if (statuses.includes('blocked')) return 'blocked';
    if (statuses.every((s) => s === 'skipped')) return 'skipped';
    return 'passed';
  }, [hasIterations, dataset, iterationStatuses]);

  useEffect(() => {
    if (hasIterations && derivedIterationStatus) setExecutionStatus(derivedIterationStatus);
  }, [hasIterations, derivedIterationStatus]);

  // Project defect-on-failure policy.
  useEffect(() => {
    const loadExecutionSettings = async () => {
      if (!projectId) return;
      try {
        const settings = await executionSettingsAPI.get(parseInt(projectId));
        setRequireDefectOnFailure(Boolean(settings?.require_defect_on_failure));
      } catch (error) {
        console.error('Failed to load execution settings:', error);
        setRequireDefectOnFailure(false);
      }
    };
    loadExecutionSettings();
  }, [projectId]);

  // Default the defect link type when flipping directly between failed and
  // blocked. Arriving from passed/skipped/pending must not override a manual
  // link-type choice, and failure context is intentionally retained when
  // toggling away from failed/blocked: those fields are only persisted for
  // failed/blocked saves, and wiping them on a stray status click destroyed
  // typed text with no undo.
  const prevExecutionStatusRef = useRef(executionStatus);
  useEffect(() => {
    const prev = prevExecutionStatusRef.current;
    prevExecutionStatusRef.current = executionStatus;
    if (prev === executionStatus) return;
    if (prev === 'blocked' && executionStatus === 'failed') setLinkType('found');
    else if (prev === 'failed' && executionStatus === 'blocked') setLinkType('blocked_by');
  }, [executionStatus]);

  // --- Navigation derived state ---
  const currentIndex = allTestCases.findIndex((tc) => Number(tc.id) === Number(tcGlobalId));
  const hasNext = currentIndex >= 0 && currentIndex < allTestCases.length - 1;
  const hasPrevious = currentIndex > 0;

  const isFailedOrBlockedStatus = executionStatus === 'failed' || executionStatus === 'blocked';
  const selectedFailureStep = testSteps.find((step) => String(step.step_number) === selectedFailureStepNumber);

  // Whether the current user may record results (viewers are read-only).
  const { canWrite } = useProjectPermissions(Number(projectId));

  // --- Unsaved-change detection ---
  const formDirty = savedSnapshotRef.current !== null
    && snapshotOf({
      status: executionStatus, notes: executionNotes, logs: executionLogs,
      defectLink, customLink, blockerReason, assignee,
      selectedFailureStepNumber, failureStepActual, selectedDefectId, linkType,
    }) !== savedSnapshotRef.current;
  const stepsDirty = testSteps.length > 0
    && savedStepSnapshotRef.current !== null
    && serializeStepMap(testSteps, stepStatuses) !== savedStepSnapshotRef.current;
  const iterationsDirty = hasIterations
    && savedIterationSnapshotRef.current !== null
    && serializeIterationMap(dataset?.rows.length ?? 0, iterationStatuses) !== savedIterationSnapshotRef.current;
  // A timer started before the first save lives only in memory.
  const timerUnsaved = timingSaveFailed;
  const isDirty = !isLoading && (formDirty || stepsDirty || iterationsDirty);

  // Warn before a full page unload (refresh / tab close) if there are edits or a
  // running timer that haven't been recorded. In-app navigation is guarded
  // separately via the discard dialog below.
  useEffect(() => {
    if (!isDirty && !timerUnsaved) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty, timerUnsaved]);

  // In-app navigation guard. A React dialog can't return synchronously, so we
  // defer the pending navigation and run it once the user confirms.
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const pendingNavRef = useRef<(() => void) | null>(null);
  const guardedNavigate = useCallback((action: () => void) => {
    if (savingRef.current) return;
    if (!isDirty && !timerUnsaved) { action(); return; }
    pendingNavRef.current = action;
    setShowDiscardDialog(true);
  }, [isDirty, timerUnsaved]);
  const confirmDiscardLeave = useCallback(() => {
    const action = pendingNavRef.current;
    pendingNavRef.current = null;
    setShowDiscardDialog(false);
    action?.();
  }, []);
  const cancelDiscard = useCallback(() => {
    pendingNavRef.current = null;
    setShowDiscardDialog(false);
  }, []);

  // --- History grouping ---
  const historyByRun = useMemo(() => {
    const grouped = new Map<number, any[]>();
    for (const entry of executionHistory) {
      if (!entry?.test_run_id) continue;
      const runId = Number(entry.test_run_id);
      if (!grouped.has(runId)) grouped.set(runId, []);
      grouped.get(runId)?.push(entry);
    }
    return Array.from(grouped.entries())
      .map(([runId, entries]) => {
        const latest = entries[0];
        return {
          runId,
          // What the URL for this run must use. Falls back to the global id for
          // rows written before runs were numbered per project.
          runSeq: latest?.test_run_project_seq ?? runId,
          runName: latest?.test_run_name || t('runNumberLabel', { id: runId }),
          runStatus: latest?.test_run_status || 'unknown',
          runPriority: latest?.test_run_priority || 'medium',
          projectName: latest?.project_name || t('unknown'),
          totalExecutions: entries.length,
          lastExecutedAt: latest?.executed_at || latest?.created_at || null,
          latestStatus: latest?.status || 'pending',
          latestExecutor: latest?.executed_by_full_name || latest?.executed_by || latest?.executed_by_email || t('unknown'),
          executionTime: latest?.execution_time,
        };
      })
      .sort((a, b) => {
        const aTime = a.lastExecutedAt ? new Date(a.lastExecutedAt).getTime() : 0;
        const bTime = b.lastExecutedAt ? new Date(b.lastExecutedAt).getTime() : 0;
        return bTime - aTime;
      });
  }, [executionHistory, t]);

  const historySummary = useMemo(() => {
    const executorNames = new Set(
      executionHistory
        .map((entry) => entry.executed_by_full_name || entry.executed_by || entry.executed_by_email)
        .filter(Boolean),
    );
    return {
      totalRuns: historyByRun.length,
      totalExecutions: executionHistory.length,
      uniqueExecutors: executorNames.size,
      latestResult: executionHistory[0]?.status || null,
    };
  }, [executionHistory, historyByRun.length]);

  const openRunExecution = (runSeqOrId: number) => {
    if (!projectId || !testCaseId) return;
    guardedNavigate(() => navigate(`/projects/${projectId}/test-runs/${runSeqOrId}/test-cases/${testCaseId}`));
  };

  const refreshHistory = useCallback(async () => {
    if (!testCaseId || !tcGlobalId || Number.isNaN(tcGlobalId)) return;
    try {
      setExecutionHistory(await testCasesAPI.getExecutionHistory(tcGlobalId, 50));
      setHistoryLoadError(false);
    } catch (error) {
      console.error('Failed to refresh execution history:', error);
    }
  }, [testCaseId, tcGlobalId]);

  // --- Save execution ---
  const handleSaveExecution = useCallback(async (): Promise<boolean> => {
    if (!testRunId || !testCaseId) {
      toast({ title: t('error'), description: t('failedToLoadTestCaseOrTestRun'), variant: 'destructive' });
      return false;
    }
    // Saving before the URL sequences have resolved to global ids would write
    // the result against NaN — or, mid-navigation, against the case we just
    // left. Refuse until both ids are settled.
    if (runLoading || tcLoading || !Number.isFinite(runGlobalId) || !Number.isFinite(tcGlobalId)) {
      toast({ title: t('error'), description: t('failedToLoadTestCaseOrTestRun'), variant: 'destructive' });
      return false;
    }
    if (!canWrite || isLoading || loadError || !testResultId || savingRef.current) return false;
    const status = derivedIterationStatus ?? executionStatus;
    if (status === 'pending') {
      toast({
        title: t('validationError'),
        description: hasIterations ? t('completeIterationsBeforeSaving') : t('selectStatusBeforeSaving'),
        variant: 'destructive',
      });
      return false;
    }
    // Saving while the dataset failed to load would send iteration_results:
    // null and wipe the recorded iterations; saving a multistep case whose
    // steps failed to load would silently drop their outcomes. Refuse both
    // until the retry affordances have succeeded.
    if (datasetLoadError || (testCase?.is_multistep && testStepsLoadError)) {
      toast({ title: t('error'), description: t('failedToLoadData'), variant: 'destructive' });
      return false;
    }

    const isFailedOrBlocked = status === 'failed' || status === 'blocked';
    if (!isValidHttpUrl(defectLink) || !isValidHttpUrl(customLink)) {
      toast({ title: t('invalidUrl'), description: t('invalidUrlDescription'), variant: 'destructive' });
      return false;
    }
    if (isFailedOrBlocked && requireDefectOnFailure) {
      const hasDefectEvidence = resultDefectLinks.length > 0 || defectLink.trim() !== '';
      if (!hasDefectEvidence) {
        toast({ title: t('defectRequired'), description: t('defectRequiredDescription'), variant: 'destructive' });
        return false;
      }
    }

    const startedAt = executionStartedAtRef.current || new Date().toISOString();
    const executionTimeSeconds = Math.max(0, computeElapsed());
    const iterationResultsPayload = hasIterations
      ? dataset!.rows.flatMap((row, i) => {
          const explicit = iterationStatuses[i];
          if (!explicit || explicit === 'pending') return [];
          return [{ row_index: i, values: row, status: STATUS_TO_BACKEND[explicit] || 'skip' }];
        })
      : null;

    // Recording a result completes the execution: stop the clock and persist the
    // full timing snapshot so reloads and analytics stay consistent.
    const executionData = {
      test_case_id: tcGlobalId,
      test_run_id: runGlobalId,
      status: STATUS_TO_BACKEND[status],
      actual_result: executionNotes,
      iteration_results: iterationResultsPayload,
      comments: executionNotes,
      execution_started_at: startedAt,
      execution_time: executionTimeSeconds,
      execution_state: 'completed',
      manual_time_adjustment: manualTimeAdjustment,
      total_paused_time: totalPausedTime,
      paused_at: null,
      executed_by: parseInt(assignee) || null,
      logs: executionLogs,
      defect_link: isFailedOrBlocked ? defectLink.trim() : null,
      custom_link: isFailedOrBlocked ? customLink.trim() : null,
      blocker_reason: status === 'blocked' ? (blockerReason || null) : null,
    };

    // Guard against double-submit (rapid clicks / Ctrl+S spam) creating
    // duplicate results.
    savingRef.current = true;
    setIsSaving(true);
    try {
      await timingWrites.current;
      const savedResult = await testResultsAPI.update(testResultId, executionData);
      setTimingSaveFailed(false);
      let stepSaveFailed = false;

      if (savedResult?.id) {
        setTestResultId(savedResult.id);
        setRetestNeeded(Boolean(savedResult.retest_needed));
        await loadResultDefectLinks(savedResult.id);

        // Persist per-step outcomes for multistep cases.
        if (testSteps.length > 0) {
          const stepPayload = testSteps
            .filter((s) => ['passed', 'failed', 'blocked', 'skipped'].includes(stepStatuses[s.step_number]))
            .map((s) => ({
              step_number: s.step_number,
              step_name: (s.action || `Step ${s.step_number}`).slice(0, 500),
              step_status: stepStatuses[s.step_number],
              step_duration: 0,
            }));
          try {
            await testResultsAPI.saveStepResults(savedResult.id, stepPayload);
            savedStepSnapshotRef.current = serializeStepMap(testSteps, stepStatuses);
          } catch (stepError) {
            console.error('Failed to save step results:', stepError);
            stepSaveFailed = true;
          }
        }
      }
      setExecutionStart(savedResult.execution_started_at || startedAt);
      rebaseTimer(savedResult.execution_time ?? executionTimeSeconds);
      setExecutionState('completed');
      setIsPaused(true);
      setPausedAt(null);
      if (!stepSaveFailed) {
        savedSnapshotRef.current = snapshotOf({
          status, notes: executionNotes, logs: executionLogs,
          defectLink, customLink, blockerReason, assignee,
          selectedFailureStepNumber, failureStepActual, selectedDefectId, linkType,
        });
        if (hasIterations) {
          savedIterationSnapshotRef.current = serializeIterationMap(dataset?.rows.length ?? 0, iterationStatuses);
        }
      }
      await refreshHistory();
      await loadRunCases();

      if (stepSaveFailed) {
        // The result itself is saved; only the per-step outcomes failed, so
        // say exactly that instead of claiming the whole save failed.
        toast({ title: t('error'), description: t('failedToSaveSteps'), variant: 'destructive' });
        return false;
      }
      toast({ title: t('executionSaved'), description: t('executionSavedDescription'), variant: 'success' });
      return true;
    } catch (error) {
      console.error('Failed to save execution:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToSaveExecution')),
        variant: 'destructive',
      });
      return false;
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }, [
    testRunId, testCaseId, runGlobalId, tcGlobalId, runLoading, tcLoading, canWrite,
    isLoading, loadError, testResultId, derivedIterationStatus,
    executionStatus, defectLink, customLink, blockerReason, requireDefectOnFailure,
    resultDefectLinks.length, computeElapsed, manualTimeAdjustment, totalPausedTime,
    hasIterations, dataset, iterationStatuses, testSteps, stepStatuses,
    executionNotes, assignee, executionLogs, selectedFailureStepNumber, failureStepActual, selectedDefectId, linkType, t, toast, loadResultDefectLinks, refreshHistory,
    rebaseTimer, setExecutionStart, datasetLoadError, testCase, testStepsLoadError, loadRunCases,
  ]);

  // --- Defect helpers ---
  const requireFailureStepSelection = () => {
    if (isFailedOrBlockedStatus && testStepsLoadError) {
      toast({ title: t('error'), description: t('testStepsLoadRequiredForDefect'), variant: 'destructive' });
      return false;
    }
    if (isFailedOrBlockedStatus && testSteps.length > 0 && !selectedFailureStep) {
      toast({ title: t('validationError'), description: t('selectFailingStepRequired'), variant: 'destructive' });
      return false;
    }
    return true;
  };

  const buildFailingStepPayload = () => {
    if (!isFailedOrBlockedStatus || !selectedFailureStep) return undefined;
    const actualResult = failureStepActual.trim() || executionNotes.trim();
    return {
      step_id: selectedFailureStep.id,
      step_number: selectedFailureStep.step_number,
      status: executionStatus,
      actual_result: actualResult || undefined,
      notes: executionNotes.trim() || undefined,
    };
  };

  const buildDefectContext = () => {
    const failingStepText = selectedFailureStep
      ? [
          `${t('failingStep')}: ${selectedFailureStep.step_number}`,
          `${t('action')}: ${selectedFailureStep.action}`,
          `${t('expectedResult')}: ${selectedFailureStep.expected_result}`,
          failureStepActual.trim() ? `${t('actualResultLabel')}: ${failureStepActual.trim()}` : '',
        ].filter(Boolean).join('\n')
      : '';
    const stepsText = testSteps.length > 0
      ? testSteps.map((step) => `${step.step_number}. ${step.action}`).join('\n')
      : (testCase?.steps || testCase?.test_steps || testCase?.preconditions || '');
    const expectedText = testSteps.length > 0
      ? testSteps.filter((step) => step.expected_result).map((step) => `${step.step_number}. ${step.expected_result}`).join('\n')
      : (testCase?.expected_result || testCase?.expected_results || '');
    const environment = testRun?.environment?.name || testRun?.environment_name || testRun?.environment || '';
    const context: Record<string, string> = {};
    if (stepsText || failingStepText) context.steps_to_reproduce = [failingStepText, stepsText].filter(Boolean).join('\n\n');
    if (expectedText) context.expected_result = String(expectedText);
    if (failureStepActual.trim() || executionNotes.trim()) context.actual_result = failureStepActual.trim() || executionNotes.trim();
    if (environment) context.environment = String(environment);
    return context;
  };

  const openDefectDialog = () => {
    if (!requireFailureStepSelection()) return;
    // A defect snapshot must describe the saved result, not unsaved edits
    // that a later save (or discard) would contradict.
    if (isDirty) {
      toast({ title: t('error'), description: t('saveExecutionBeforeLinkingDefect'), variant: 'destructive' });
      return;
    }
    const tcPriority = String(testCase?.priority || '').toLowerCase();
    const severity = ['low', 'medium', 'high', 'critical'].includes(tcPriority) ? tcPriority : 'medium';
    const statusLabel = executionStatus === 'blocked' ? t('blocked') : t('failed');
    const draft: NewDefectDraft = {
      title: testCase?.title ? `[${statusLabel}] ${testCase.title}` : '',
      description: selectedFailureStep
        ? `${t('failingStep')} ${selectedFailureStep.step_number}: ${selectedFailureStep.action}\n\n${failureStepActual.trim() || executionNotes.trim()}`
        : executionNotes.trim(),
      severity,
      priority: 'high',
    };
    setNewDefect(draft);
    defectOpenedWithRef.current = draft;
    setIsDefectDialogOpen(true);
  };

  const handleLinkExistingDefect = async () => {
    if (!canWrite || !selectedDefectId || isLinkingDefect) return;
    if (!requireFailureStepSelection()) return;
    if (isDirty || !testResultId) {
      toast({ title: t('error'), description: t('saveExecutionBeforeLinkingDefect'), variant: 'destructive' });
      return;
    }
    try {
      setIsLinkingDefect(true);
      await testResultsAPI.linkDefect(testResultId, {
        defect_id: parseInt(selectedDefectId),
        link_type: linkType,
        failing_step: buildFailingStepPayload(),
      });
      setSelectedDefectId('');
      await loadResultDefectLinks(testResultId);
      toast({ title: t('success'), description: t('defectLinkedSuccessfully') });
    } catch (error) {
      console.error('Failed to link defect:', error);
      toast({ title: t('error'), description: getApiErrorMessage(error, t('failedToLinkDefect')), variant: 'destructive' });
    } finally {
      setIsLinkingDefect(false);
    }
  };

  const linkTypeLabel = (type: string) => {
    if (type === 'blocked_by') return t('linkTypeBlockedBy');
    if (type === 'related') return t('linkTypeRelated');
    return t('linkTypeFound');
  };

  const handleUnlinkDefect = async (linkId: number) => {
    if (!testResultId || !canWrite || unlinkingDefectLinkId !== null) return;
    setUnlinkingDefectLinkId(linkId);
    try {
      await testResultsAPI.unlinkDefect(testResultId, linkId);
      await loadResultDefectLinks(testResultId);
      toast({ title: t('success'), description: t('defectUnlinkedSuccessfully') });
    } catch (error) {
      console.error('Failed to unlink defect:', error);
      toast({ title: t('error'), description: getApiErrorMessage(error, t('failedToUnlinkDefect')), variant: 'destructive' });
    } finally {
      setUnlinkingDefectLinkId(null);
    }
  };

  const handleUpdateLinkedDefectStatus = async (defectId: number, status: string) => {
    try {
      setUpdatingDefectStatusId(defectId);
      await defectsAPI.update(defectId, { status });
      if (testResultId) await loadResultDefectLinks(testResultId);
      toast({ title: t('success'), description: t('defectStatusUpdated') });
    } catch (error) {
      console.error('Failed to update defect status:', error);
      toast({ title: t('error'), description: getApiErrorMessage(error, t('failedToUpdateDefect')), variant: 'destructive' });
    } finally {
      setUpdatingDefectStatusId(null);
    }
  };

  const handleCorrectLinkSnapshot = async (linkId: number) => {
    if (!testResultId) return;
    if (!requireFailureStepSelection()) return;
    try {
      await testResultsAPI.updateDefectLinkSnapshot(testResultId, linkId, {
        failing_step: buildFailingStepPayload(),
        clear_failing_step: isFailedOrBlockedStatus && !selectedFailureStep,
      });
      await loadResultDefectLinks(testResultId);
      toast({ title: t('success'), description: t('snapshotCorrectedSuccessfully') });
    } catch (error) {
      console.error('Failed to correct snapshot:', error);
      toast({ title: t('error'), description: getApiErrorMessage(error, t('failedToCorrectSnapshot')), variant: 'destructive' });
    }
  };

  const handleCreateDefect = async () => {
    if (!canWrite || defectSubmitRef.current) return;
    const currentProjectId = Number(projectId);
    const currentTestRunId = Number(testRunId);
    const currentTestCaseId = Number(testCaseId);
    const trimmedTitle = newDefect.title.trim();

    if ([currentProjectId, currentTestRunId, currentTestCaseId].some((v) => !Number.isFinite(v) || v <= 0)) {
      toast({ title: t('error'), description: t('failedToCreateDefect'), variant: 'destructive' });
      return;
    }
    if (!testResultId) {
      toast({ title: t('error'), description: t('saveExecutionBeforeLinkingDefect'), variant: 'destructive' });
      return;
    }
    if (!requireFailureStepSelection()) return;
    if (isDirty) {
      toast({ title: t('error'), description: t('saveExecutionBeforeLinkingDefect'), variant: 'destructive' });
      return;
    }
    if (!trimmedTitle) {
      toast({ title: t('validationError'), description: t('defectTitleRequired'), variant: 'destructive' });
      return;
    }
    if (defects.some((d) => String(d.title || '').toLowerCase().trim() === trimmedTitle.toLowerCase())) {
      toast({ title: t('duplicateDefect'), description: t('defectWithThisTitleAlreadyExists'), variant: 'destructive' });
      return;
    }

    defectSubmitRef.current = true;
    try {
      setIsCreating(true);
      const defectData: any = {
        title: trimmedTitle,
        description: newDefect.description.trim(),
        severity: newDefect.severity,
        priority: newDefect.priority,
        project_id: currentProjectId,
        reported_by: currentUser?.id,
        ...buildDefectContext(),
      };
      const link = await testResultsAPI.linkDefect(testResultId, {
        new_defect: defectData,
        link_type: linkType,
        failing_step: buildFailingStepPayload(),
      });
      const createdDefect: any = link?.defect || null;
      await loadResultDefectLinks(testResultId);
      if (createdDefect) {
        setDefects((prev) => [createdDefect, ...prev]);
        setAvailableDefects((prev) => [createdDefect, ...prev]);
      }
      setNewDefect({ title: '', description: '', severity: 'medium', priority: 'high' });
      defectOpenedWithRef.current = { title: '', description: '', severity: 'medium', priority: 'high' };
      setDefectTouchedFields({});
      setIsDefectDialogOpen(false);
      toast({ title: t('success'), description: t('defectReportedSuccessfully') });
    } catch (error) {
      console.error('Failed to create defect:', error);
      toast({ title: t('error'), description: getApiErrorMessage(error, t('failedToCreateDefect')), variant: 'destructive' });
    } finally {
      defectSubmitRef.current = false;
      setIsCreating(false);
    }
  };

  const handleDialogClose = (open: boolean) => {
    if (defectSubmitRef.current) return;
    if (!open && hasUnsavedChanges) {
      setShowUnsavedDialog(true);
    } else {
      setIsDefectDialogOpen(open);
      if (!open) {
        setNewDefect({ title: '', description: '', severity: 'medium', priority: 'high' });
        defectOpenedWithRef.current = { title: '', description: '', severity: 'medium', priority: 'high' };
        setDefectTouchedFields({});
      }
    }
  };

  const handleUnsavedConfirm = (discard: boolean) => {
    setShowUnsavedDialog(false);
    if (discard) {
      setNewDefect({ title: '', description: '', severity: 'medium', priority: 'high' });
      defectOpenedWithRef.current = { title: '', description: '', severity: 'medium', priority: 'high' };
      setDefectTouchedFields({});
      setIsDefectDialogOpen(false);
    }
  };

  // --- Navigation handlers (guarded against discarding unsaved work) ---
  const handleEditTestCase = () => guardedNavigate(() => navigate(`/projects/${projectId}/test-cases/${testCaseId}/edit`));
  const openTestCase = () => guardedNavigate(() => navigate(`/projects/${projectId}/test-cases/${testCaseId}`));
  const backToTestRun = () => guardedNavigate(() => navigate(`/projects/${projectId}/test-runs/${testRunId}`));
  const backToTestRuns = () => guardedNavigate(() => navigate(`/projects/${projectId}/test-runs`));

  // Resolve the adjacent case ids once so both the guarded (manual nav) and
  // unguarded (post-save nav) paths share the same target.
  const nextCase = hasNext && currentIndex >= 0 ? allTestCases[currentIndex + 1] : undefined;
  const prevCase = hasPrevious && currentIndex >= 0 ? allTestCases[currentIndex - 1] : undefined;
  const nextCaseId = nextCase ? nextCase.projectSeq ?? nextCase.id : undefined;
  const prevCaseId = prevCase ? prevCase.projectSeq ?? prevCase.id : undefined;
  const navigateToCase = (caseId: number) =>
    navigate(`/projects/${projectId}/test-runs/${testRunId}/test-cases/${caseId}`);

  const handleNextTestCase = () => {
    if (nextCaseId != null) guardedNavigate(() => navigateToCase(nextCaseId));
  };
  const handlePreviousTestCase = () => {
    if (prevCaseId != null) guardedNavigate(() => navigateToCase(prevCaseId));
  };
  // Save & Next/Previous already persisted the result, so navigate directly —
  // routing through the guard would trip the (now stale) dirty check and pop the
  // discard dialog even though there's nothing left to discard.
  const handleSaveAndNext = async () => {
    if (await handleSaveExecution() && mountedRef.current && nextCaseId != null) navigateToCase(nextCaseId);
  };
  const handleSaveAndPrevious = async () => {
    if (await handleSaveExecution() && mountedRef.current && prevCaseId != null) navigateToCase(prevCaseId);
  };

  // --- Timer handlers ---
  // The timer is client-authoritative: elapsed is derived from a wall-clock
  // baseline and every control updates it instantly, then persists in the
  // background when a result row exists. This makes the timer usable before the
  // first save and keeps the display from ever "snapping" to a server value.
  const persistTiming = (patch: Record<string, unknown>) => {
    if (!testResultId) return;
    timingWrites.current = timingWrites.current.then(async () => {
      try {
        await testResultsAPI.update(testResultId, patch);
        setTimingSaveFailed(false);
      } catch (error) {
        console.error('Failed to persist timing:', error);
        setTimingSaveFailed(true);
        toast({ title: t('error'), description: getApiErrorMessage(error, t('failedToSaveExecution')), variant: 'destructive' });
      }
    });
  };

  const handleStartTimer = () => {
    if (!canWrite || savingRef.current) return;
    const now = new Date().toISOString();
    setExecutionStart(now);
    rebaseTimer(elapsedSeconds); // continue from current value (usually 0)
    setIsPaused(false);
    setExecutionState('running');
    persistTiming({ execution_started_at: now, execution_state: 'running', execution_time: elapsedSeconds });
  };

  const handlePauseExecution = () => {
    if (!canWrite || savingRef.current) return;
    const currentlyPaused = executionState === 'paused';
    const elapsed = computeElapsed();
    rebaseTimer(elapsed); // freeze (pause) or restart wall clock from here (resume)

    if (currentlyPaused) {
      const pausedMs = pausedAt ? new Date(pausedAt).getTime() : NaN;
      const pausedSeconds = Number.isFinite(pausedMs) ? Math.max(0, (Date.now() - pausedMs) / 1000) : 0;
      const total = totalPausedTime + pausedSeconds;
      setTotalPausedTime(total);
      setIsPaused(false);
      setPausedAt(null);
      setExecutionState('running');
      persistTiming({ execution_state: 'running', paused_at: null, total_paused_time: total, execution_time: elapsed });
    } else {
      const now = new Date().toISOString();
      setIsPaused(true);
      setPausedAt(now);
      setExecutionState('paused');
      persistTiming({ execution_state: 'paused', paused_at: now, execution_time: elapsed });
    }
    toast({
      title: currentlyPaused ? t('executionResumed') : t('executionPaused'),
      description: currentlyPaused ? t('executionResumedDescription') : t('executionPausedDescription'),
      variant: 'success',
    });
  };

  const handleManualTimeEntry = () => {
    if (!canWrite || savingRef.current) return;
    const hours = Number(manualTimeEntry);
    const addSeconds = Math.round(hours * 3600);
    if (!Number.isFinite(hours) || addSeconds <= 0 || hours > 24) {
      toast({ title: t('invalidInput'), description: t('manualTimeRange'), variant: 'destructive' });
      return;
    }
    const newManual = manualTimeAdjustment + addSeconds;
    // The 24h bound applies to the cumulative adjustment, not just each add:
    // repeated 24h entries must not inflate a recorded duration without limit.
    if (newManual > 24 * 3600) {
      toast({ title: t('invalidInput'), description: t('manualTimeRange'), variant: 'destructive' });
      return;
    }
    const newElapsed = computeElapsed() + addSeconds;
    setManualTimeAdjustment(newManual);
    rebaseTimer(newElapsed); // keeps counting if running, stays put if paused
    setManualTimeEntry('');
    setShowManualTimeDialog(false);
    persistTiming({ execution_time: newElapsed, manual_time_adjustment: newManual });
    toast({ title: t('timeAdded'), description: t('timeAddedDescription', { hours: hours.toFixed(1) }), variant: 'success' });
  };

  const handleResetTimer = () => setShowResetTimerDialog(true);

  const handleConfirmResetTimer = async () => {
    if (!canWrite || savingRef.current) return;
    if (!testResultId) {
      toast({ title: t('error'), description: t('failedToResetTimer'), variant: 'destructive' });
      return;
    }
    savingRef.current = true;
    setIsSaving(true);
    try {
      await timingWrites.current;
      await testResultsAPI.resetTime(testResultId);
    } catch (error) {
      console.error('Failed to reset test result time:', error);
      toast({ title: t('error'), description: t('failedToResetTimer'), variant: 'destructive' });
      return;
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }

    rebaseTimer(0);
    setTotalPausedTime(0);
    setPausedAt(null);
    setManualTimeAdjustment(0);
    setExecutionStart(null);
    setExecutionState('idle');
    setIsPaused(false);
    setShowResetTimerDialog(false);
    setTimingSaveFailed(false);
    toast({ title: t('timerReset'), description: t('timerResetDescription'), variant: 'success' });
  };

  const handleDefectDialogKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleCreateDefect();
    }
  };

  // Page-level keyboard shortcuts: P/F/B record an outcome, Ctrl/⌘+S saves,
  // Alt+Arrows page through cases. Disabled while typing or with a dialog open.
  const anyDialogOpen = isDefectDialogOpen || showManualTimeDialog || showResetTimerDialog || showUnsavedDialog || showDiscardDialog;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // A dialog owns its own keys (e.g. defect dialog's Ctrl+Enter); don't let
      // page shortcuts — including Ctrl/⌘+S — fire behind it.
      if (anyDialogOpen || isLoading || loadError || savingRef.current || e.isComposing) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!target?.isContentEditable;
      const onInteractiveControl = !!target?.closest?.('button, [role="combobox"], [role="switch"], select');

      // Save works even while typing in the notes/logs fields.
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (canWrite) handleSaveExecution();
        return;
      }
      if (isTyping || e.ctrlKey || e.metaKey) return;

      if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); if (isRTL) handlePreviousTestCase(); else handleNextTestCase(); return; }
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); if (isRTL) handleNextTestCase(); else handlePreviousTestCase(); return; }
      if (e.altKey) return;

      if (!hasIterations && canWrite && !onInteractiveControl) {
        const k = e.key.toLowerCase();
        if (k === 'p' || k === 'f' || k === 'b' || k === 's') {
          e.preventDefault();
          const targetStatus = k === 'p' ? 'passed' : k === 'f' ? 'failed' : k === 'b' ? 'blocked' : 'skipped';
          // Pressing the active outcome's shortcut again clears it, matching
          // the segmented control's toggle behaviour.
          setExecutionStatus((prev) => (prev === targetStatus ? 'pending' : targetStatus));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anyDialogOpen, isLoading, loadError, hasIterations, canWrite, handleSaveExecution, handleNextTestCase, handlePreviousTestCase, isRTL]);

  const reloadDataset = useCallback(async () => {
    if (!datasetId) return;
    try {
      const loaded = await datasetsAPI.get(datasetId);
      setDataset(loaded);
      setDatasetLoadError(false);
      savedIterationSnapshotRef.current = serializeIterationMap(loaded.rows.length, iterationStatuses);
    } catch (datasetError) {
      console.error('Failed to reload dataset:', datasetError);
      setDatasetLoadError(true);
    }
  }, [datasetId, iterationStatuses]);

  const reloadTestSteps = async () => {
    if (!testResultId || !Number.isFinite(tcGlobalId)) return;
    try {
      const [steps, outcomes] = await Promise.all([
        testCasesAPI.getSteps(tcGlobalId),
        testResultsAPI.getStepResults(testResultId),
      ]);
      const loadedStatuses: Record<number, ExecutionStatus> = {};
      for (const outcome of outcomes) {
        loadedStatuses[outcome.step_number] = BACKEND_STEP_TO_STATUS[outcome.step_status] || 'pending';
      }
      setTestSteps(steps);
      setStepStatuses(loadedStatuses);
      savedStepSnapshotRef.current = serializeStepMap(steps, loadedStatuses);
      setTestStepsLoadError(false);
    } catch (stepsError) {
      console.error('Failed to reload test steps:', stepsError);
      setTestStepsLoadError(true);
    }
  };

  return {
    // routing / i18n
    projectId, testRunId, testCaseId, isRTL, t, currentUser,
    // status & form
    executionStatus, setExecutionStatus,
    executionNotes, setExecutionNotes,
    executionLogs, setExecutionLogs,
    assignee, setAssignee,
    defectLink, setDefectLink,
    customLink, setCustomLink,
    blockerReason, setBlockerReason,
    selectedFailureStepNumber, setSelectedFailureStepNumber,
    failureStepActual, setFailureStepActual,
    requireDefectOnFailure, retestNeeded,
    isFailedOrBlockedStatus, selectedFailureStep,
    canWrite,
    // page data
    isLoading, isSaving, isDirty, loadError, users, allTestCases, testCase, testSteps, testStepsLoadError, reloadTestSteps,
    runCasesLoadError, retryRunCases: () => setRunCasesAttempt((a) => a + 1),
    testRun, executionHistory, historyLoadError,
    // iterations
    dataset, datasetLoadError, reloadDataset, hasIterations, activeRow, activeIteration, setActiveIteration,
    iterationStatuses, setIterationStatuses, globalParams,
    resolveGlobals, substitute,
    // per-step outcomes
    stepStatuses, setStepStatus,
    // navigation
    currentIndex, hasNext, hasPrevious,
    handleNextTestCase, handlePreviousTestCase, handleSaveAndNext, handleSaveAndPrevious,
    handleEditTestCase, openTestCase, backToTestRun, backToTestRuns, openRunExecution,
    // history
    historyByRun, historySummary,
    // timer
    elapsedSeconds, executionStartedAt, executionState, isPaused, manualTimeAdjustment, timingSaveFailed,
    manualTimeEntry, setManualTimeEntry,
    showManualTimeDialog, setShowManualTimeDialog,
    showResetTimerDialog, setShowResetTimerDialog,
    handleStartTimer, handlePauseExecution, handleManualTimeEntry, handleResetTimer, handleConfirmResetTimer,
    // save
    handleSaveExecution,
    // defects
    defects, availableDefects, resultDefectLinks, selectedDefectId, setSelectedDefectId,
    linkType, setLinkType, isLinkingDefect, isCreating,
    isDefectDialogOpen, setIsDefectDialogOpen,
    showUnsavedDialog, setShowUnsavedDialog,
    // discard-changes navigation dialog
    showDiscardDialog, confirmDiscardLeave, cancelDiscard,
    defectTouchedFields, setDefectTouchedFields,
    defectTitleInputRef, newDefect, setNewDefect, hasUnsavedChanges,
    openDefectDialog, handleLinkExistingDefect, linkTypeLabel,
    handleUnlinkDefect, handleCorrectLinkSnapshot, handleCreateDefect,
    updatingDefectStatusId, handleUpdateLinkedDefectStatus, unlinkingDefectLinkId,
    handleDialogClose, handleUnsavedConfirm, handleDefectDialogKeyDown,
  };
}

export type ExecutionController = ReturnType<typeof useTestCaseExecution>;
