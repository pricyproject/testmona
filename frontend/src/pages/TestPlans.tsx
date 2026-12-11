import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Ban,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  ClipboardList,
  Clock,
  Edit,
  Eye,
  FileText,
  Flag,
  Layers,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { DateField } from '@/components/ui/DateField';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useQueryClient } from '@tanstack/react-query';
import { testPlansAPI } from '@/lib/api';
import { decodeHtmlEntities } from '@/components/requirements/richText';
import {
  testPlanKeys,
  useTestPlansList,
  useTestPlanMilestones,
  useTestPlanReqOptions,
  useTestPlanMembers,
  type TestPlanMember,
} from '@/hooks/queries/testPlans';

type TestPlanStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped' | 'blocked' | 'completed';
type ExecutionStatus = 'not_started' | 'in_progress' | 'blocked' | 'failed' | 'passed';

interface TestPlan {
  id: number;
  project_seq?: number | null;
  title: string;
  description: string | null;
  project_id: number;
  milestone_id: number | null;
  milestone_title: string | null;
  created_by: number;
  assigned_to?: number | null;
  status: TestPlanStatus;
  target_start_date: string | null;
  target_end_date: string | null;
  actual_start_date: string | null;
  actual_end_date: string | null;
  test_objectives: string | null;
  scope_inclusions: string | null;
  scope_exclusions: string | null;
  test_environment: string | null;
  entry_criteria: string | null;
  exit_criteria: string | null;
  risks_assumptions: string | null;
  test_run_count: number;
  execution_status?: ExecutionStatus | null;
  execution_progress?: number | null;
  pass_rate?: number | null;
  result_count?: number | null;
  created_at: string;
  updated_at: string | null;
}

interface Milestone {
  id: number;
  project_seq?: number | null;
  title: string;
  target_date?: string | null;
}

interface FormState {
  title: string;
  description: string;
  objectives: string;
  scopeIn: string;
  scopeOut: string;
  environment: string;
  entryCriteria: string;
  exitCriteria: string;
  risks: string;
  startDate: string;
  endDate: string;
  actualStartDate: string;
  actualEndDate: string;
  status: TestPlanStatus;
  milestoneId: string;
  assigneeId: string;
}

const emptyForm: FormState = {
  title: '',
  description: '',
  objectives: '',
  scopeIn: '',
  scopeOut: '',
  environment: '',
  entryCriteria: '',
  exitCriteria: '',
  risks: '',
  startDate: '',
  endDate: '',
  actualStartDate: '',
  actualEndDate: '',
  status: 'pending',
  milestoneId: '',
  assigneeId: '',
};

const STATUS_OPTIONS: TestPlanStatus[] = ['pending', 'running', 'completed', 'blocked', 'failed', 'passed', 'skipped'];
const ITEMS_PER_PAGE = 10;

const formsEqual = (a: FormState, b: FormState): boolean =>
  (Object.keys(a) as Array<keyof FormState>).every((key) => a[key] === b[key]);

const toDateInputValue = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const head = iso.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(head) ? head : '';
};

const dateInputToIso = (value: string): string | null => {
  if (!value) return null;
  // Anchor at noon UTC so the date round-trips through any local timezone unchanged.
  return `${value}T12:00:00.000Z`;
};

const EXECUTION_META: Record<
  ExecutionStatus,
  { labelKey: string; className: string; dot: string }
> = {
  not_started: { labelKey: 'execStatusNotStarted', className: 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300', dot: 'bg-slate-400' },
  in_progress: { labelKey: 'execStatusInProgress', className: 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-300', dot: 'bg-blue-500' },
  blocked: { labelKey: 'execStatusBlocked', className: 'border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-800 dark:bg-orange-900/30 dark:text-orange-300', dot: 'bg-orange-500' },
  failed: { labelKey: 'execStatusFailed', className: 'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300', dot: 'bg-red-500' },
  passed: { labelKey: 'execStatusPassed', className: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300', dot: 'bg-emerald-500' },
};

function PageNumbers({
  safeCurrentPage,
  totalPages,
  onPageChange,
}: {
  safeCurrentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  const pages: number[] = [];
  const delta = 2;
  for (let i = Math.max(1, safeCurrentPage - delta); i <= Math.min(totalPages, safeCurrentPage + delta); i++) {
    pages.push(i);
  }
  return (
    <div className="flex items-center gap-1">
      {safeCurrentPage - delta > 1 && (
        <>
          <Button variant="outline" size="sm" className="h-10 w-10 p-0" onClick={() => onPageChange(1)}>
            1
          </Button>
          {safeCurrentPage - delta > 2 && <span className="px-1 text-muted-foreground">…</span>}
        </>
      )}
      {pages.map((page) => (
        <Button
          key={page}
          variant={page === safeCurrentPage ? 'default' : 'outline'}
          size="sm"
          className="h-10 w-10 p-0"
          onClick={() => onPageChange(page)}
          aria-current={page === safeCurrentPage ? 'page' : undefined}
        >
          {page}
        </Button>
      ))}
      {safeCurrentPage + delta < totalPages && (
        <>
          {safeCurrentPage + delta < totalPages - 1 && <span className="px-1 text-muted-foreground">…</span>}
          <Button variant="outline" size="sm" className="h-10 w-10 p-0" onClick={() => onPageChange(totalPages)}>
            {totalPages}
          </Button>
        </>
      )}
    </div>
  );
}

export function TestPlans() {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId: string }>();
  const numericProjectId = useMemo(() => {
    if (!projectId) return null;
    const parsed = Number(projectId);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [projectId]);
  // Test plans are project planning artifacts: testers can create/edit but
  // deletion is a manager+ action.
  const { canManageProject, canWrite: canWriteProject, isPermissionsLoading } = useProjectPermissions(numericProjectId);
  const [searchParams, setSearchParams] = useSearchParams();
  const fromMilestoneIdParam = searchParams.get('milestone_id');
  const createFromQuery = searchParams.get('create') === '1';
  const editIdFromQuery = searchParams.get('edit');
  const { t, isRTL } = useTranslation();
  const { formatDate: fmtDate } = useDateFormat();
  const formatDate = (value: string | null | undefined, fallback: string): string => {
    if (!value) return fallback;
    const parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (parts) {
      const date = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), 12));
      return fmtDate(date, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) || fallback;
    }
    return fmtDate(value, { year: 'numeric', month: 'short', day: 'numeric' }) || fallback;
  };
  const canWrite = canWriteProject;

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Filters & sort (kept in state so they're easily reset/serialised)
  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('q') ?? '');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(() => searchParams.get('q') ?? '');
  const initialStatusFilter = searchParams.get('status');
  const [statusFilter, setStatusFilter] = useState<string>(
    initialStatusFilter && STATUS_OPTIONS.includes(initialStatusFilter as TestPlanStatus) ? initialStatusFilter : 'all',
  );
  const [milestoneFilter, setMilestoneFilter] = useState<string>(() => searchParams.get('milestone') ?? 'all');
  const [sortBy, setSortBy] = useState(() => searchParams.get('sort') ?? 'created_at');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(() => (searchParams.get('order') === 'asc' ? 'asc' : 'desc'));
  const [currentPage, setCurrentPage] = useState(() => Math.max(1, Number(searchParams.get('page')) || 1));
  const [selectedPlanIds, setSelectedPlanIds] = useState<number[]>([]);
  const [bulkMilestoneId, setBulkMilestoneId] = useState<string>('');

  // Dialogs
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TestPlan | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<TestPlan | null>(null);
  const [showUnsavedDialog, setShowUnsavedDialog] = useState<'create' | 'edit' | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'scope' | 'requirements' | 'schedule' | 'criteria'>('overview');

  // Form
  const [form, setForm] = useState<FormState>(emptyForm);
  const [initialForm, setInitialForm] = useState<FormState>(emptyForm);
  const [validationErrors, setValidationErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const titleInputRef = useRef<HTMLInputElement>(null);
  const deepLinkCreateHandled = useRef(false);
  const deepLinkEditHandled = useRef<string | null>(null);
  const submitLockRef = useRef(false);
  const successTimerRef = useRef<number | null>(null);
  const editSessionRef = useRef(0);
  const appliedMilestoneParamRef = useRef<string | null>(null);

  // Requirement scope linking inside the create/edit modal (parity with the detail page)
  const [selectedReqIds, setSelectedReqIds] = useState<number[]>([]);
  const [initialReqIds, setInitialReqIds] = useState<number[]>([]);
  const [reqSearch, setReqSearch] = useState('');
  const reqTouched = useRef(false);

  const sameIdSet = (a: number[], b: number[]) => {
    if (a.length !== b.length) return false;
    const setB = new Set(b);
    return a.every((id) => setB.has(id));
  };
  const reqDirty = !sameIdSet(selectedReqIds, initialReqIds);
  const isDirty = !formsEqual(form, initialForm) || reqDirty;

  const queryClient = useQueryClient();
  const listFilters = { sortBy, sortOrder, statusFilter, searchQuery: debouncedSearchQuery, milestoneFilter };
  const testPlansQuery = useTestPlansList(numericProjectId, listFilters, numericProjectId != null);
  const milestonesQuery = useTestPlanMilestones(numericProjectId, numericProjectId != null);
  // Stable references: `?? []` would otherwise mint a fresh array every render
  // while the query is pending, retriggering array-keyed effects in a loop.
  const testPlans: TestPlan[] = useMemo(() => testPlansQuery.data ?? [], [testPlansQuery.data]);
  const milestones: Milestone[] = useMemo(() => milestonesQuery.data ?? [], [milestonesQuery.data]);
  const isLoading = numericProjectId != null && testPlansQuery.isLoading;

  // Project members for the assignee picker (loaded only while a dialog is open).
  const membersQuery = useTestPlanMembers(numericProjectId, numericProjectId != null && (isCreateOpen || isEditOpen));
  const members: TestPlanMember[] = useMemo(() => membersQuery.data ?? [], [membersQuery.data]);

  // Requirement options for the create/edit scope picker (fetched while a dialog is open).
  const reqOptionsQuery = useTestPlanReqOptions(numericProjectId, numericProjectId != null && (isCreateOpen || isEditOpen));
  const reqOptions = reqOptionsQuery.data ?? [];
  const reqOptionsLoading = reqOptionsQuery.isLoading;

  const invalidatePlans = useCallback(
    () => queryClient.invalidateQueries({ queryKey: testPlanKeys.listRoot(numericProjectId) }),
    [queryClient, numericProjectId],
  );

  // Map list-load failures to the same status-specific messages as before.
  useEffect(() => {
    if (!numericProjectId) {
      setError(t('invalidProjectId'));
      return;
    }
    if (testPlansQuery.isError) {
      const status = (testPlansQuery.error as any)?.response?.status;
      if (status === 401) setError(t('authenticationRequired'));
      else if (status === 403) setError(t('permissionDeniedViewTestPlans'));
      else if (status === 404) setError(t('projectNotFound'));
      else setError(t('failedToLoadTestPlans'));
    } else if (testPlansQuery.isSuccess) {
      setError(null);
    }
  }, [numericProjectId, testPlansQuery.status, testPlansQuery.isError, testPlansQuery.isSuccess, testPlansQuery.error, t]);

  // Apply the milestone deep-link, but only if that milestone actually exists in this project
  useEffect(() => {
    if (!fromMilestoneIdParam) {
      appliedMilestoneParamRef.current = null;
      return;
    }
    if (appliedMilestoneParamRef.current === fromMilestoneIdParam) return;
    if (milestonesQuery.isLoading) return;
    appliedMilestoneParamRef.current = fromMilestoneIdParam;
    if (milestones.some((m) => String(m.id) === fromMilestoneIdParam)) {
      setMilestoneFilter(fromMilestoneIdParam);
      setCurrentPage(1);
    }
  }, [fromMilestoneIdParam, milestones, milestonesQuery.isLoading]);

  // Focus the title input when the create dialog opens
  useEffect(() => {
    if (!isCreateOpen) return;
    const timer = window.setTimeout(() => titleInputRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, [isCreateOpen]);

  // Client-side filter is now only used to apply the "no milestone" case (server param doesn't exist for that)
  const filtered = useMemo(() => {
    if (milestoneFilter !== 'none') return testPlans;
    return testPlans.filter((plan) => plan.milestone_id === null);
  }, [testPlans, milestoneFilter]);

  useEffect(() => {
    setSelectedPlanIds([]);
    setBulkMilestoneId('');
  }, [numericProjectId]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearchQuery(searchQuery), 300);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      const apply = (key: string, value: string, active: boolean) => {
        if (active) next.set(key, value);
        else next.delete(key);
      };
      apply('q', debouncedSearchQuery.trim(), debouncedSearchQuery.trim() !== '');
      apply('status', statusFilter, statusFilter !== 'all');
      apply('milestone', milestoneFilter, milestoneFilter !== 'all');
      apply('sort', sortBy, sortBy !== 'created_at');
      apply('order', sortOrder, sortOrder !== 'desc');
      apply('page', String(currentPage), currentPage !== 1);
      return next;
    }, { replace: true });
  }, [debouncedSearchQuery, statusFilter, milestoneFilter, sortBy, sortOrder, currentPage, setSearchParams]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / ITEMS_PER_PAGE));
  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const startIndex = (safeCurrentPage - 1) * ITEMS_PER_PAGE;
  const paginated = filtered.slice(startIndex, startIndex + ITEMS_PER_PAGE);

  const stats = useMemo(
    () => ({
      total: testPlans.length,
      pending: testPlans.filter((p) => p.status === 'pending').length,
      running: testPlans.filter((p) => p.status === 'running').length,
      completed: testPlans.filter((p) => p.status === 'completed').length,
      failed: testPlans.filter((p) => p.status === 'failed').length,
      blocked: testPlans.filter((p) => p.status === 'blocked').length,
      passed: testPlans.filter((p) => p.status === 'passed').length,
      skipped: testPlans.filter((p) => p.status === 'skipped').length,
    }),
    [testPlans],
  );

  const hasActiveFilters =
    statusFilter !== 'all' || milestoneFilter !== 'all' || searchQuery.trim() !== '';

  const clearFilters = () => {
    setStatusFilter('all');
    setMilestoneFilter('all');
    setSearchQuery('');
    setCurrentPage(1);
    appliedMilestoneParamRef.current = null;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('milestone_id');
      next.delete('source');
      return next;
    }, { replace: true });
  };

  const validateForm = (): boolean => {
    const errors: Partial<Record<keyof FormState, string>> = {};
    if (!form.title.trim()) errors.title = t('testPlanNameRequired');
    if (form.startDate && form.endDate && form.endDate < form.startDate) {
      errors.endDate = t('endDateAfterStartDate');
    }
    if (form.actualStartDate && form.actualEndDate && form.actualEndDate < form.actualStartDate) {
      errors.actualEndDate = t('endDateAfterStartDate');
    }
    setValidationErrors(errors);
    if (errors.title) setActiveTab('overview');
    else if (errors.endDate || errors.actualEndDate) setActiveTab('schedule');
    return Object.keys(errors).length === 0;
  };

  const buildPayload = (includeStatus = false) => ({
    title: form.title.trim(),
    description: form.description.trim() || null,
    test_objectives: form.objectives.trim() || null,
    scope_inclusions: form.scopeIn.trim() || null,
    scope_exclusions: form.scopeOut.trim() || null,
    test_environment: form.environment.trim() || null,
    entry_criteria: form.entryCriteria.trim() || null,
    exit_criteria: form.exitCriteria.trim() || null,
    risks_assumptions: form.risks.trim() || null,
    target_start_date: dateInputToIso(form.startDate),
    target_end_date: dateInputToIso(form.endDate),
    actual_start_date: dateInputToIso(form.actualStartDate),
    actual_end_date: dateInputToIso(form.actualEndDate),
    milestone_id: form.milestoneId ? Number(form.milestoneId) : null,
    assigned_to: form.assigneeId ? Number(form.assigneeId) : null,
    ...(includeStatus ? { status: form.status } : {}),
  });

  const showSuccess = (msg: string) => {
    if (successTimerRef.current !== null) window.clearTimeout(successTimerRef.current);
    setSuccessMessage(msg);
    successTimerRef.current = window.setTimeout(() => setSuccessMessage(null), 3500);
  };

  const extractApiError = (err: any): string | null => {
    const detail = err?.response?.data?.detail;
    if (!detail) return null;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) return detail.map((d: any) => d?.msg || String(d)).join(' · ');
    return null;
  };

  const resetForm = () => {
    editSessionRef.current += 1;
    setForm(emptyForm);
    setInitialForm(emptyForm);
    setValidationErrors({});
    setActiveTab('overview');
    setSelectedReqIds([]);
    setInitialReqIds([]);
    setReqSearch('');
    reqTouched.current = false;
  };

  const syncPlanRequirements = async (planId: number) => {
    const toLink = selectedReqIds.filter((id) => !initialReqIds.includes(id));
    const toUnlink = initialReqIds.filter((id) => !selectedReqIds.includes(id));
    if (toLink.length > 0) {
      await testPlansAPI.bulkUpdateRequirements(planId, { requirement_ids: toLink, action: 'link' });
    }
    if (toUnlink.length > 0) {
      await testPlansAPI.bulkUpdateRequirements(planId, { requirement_ids: toUnlink, action: 'unlink' });
    }
  };

  const toggleReqOption = (id: number) => {
    reqTouched.current = true;
    setSelectedReqIds((current) =>
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
    );
  };

  const handleCreate = async () => {
    if (!numericProjectId || submitLockRef.current) return;
    if (!validateForm()) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    setError(null);
    try {
      const created = await testPlansAPI.create({
        project_id: numericProjectId,
        created_by: 0, // backend overrides with the authenticated user id
        status: 'pending',
        ...buildPayload(),
      });
      // The plan now exists; a failure to link requirements must not be reported
      // as a failed creation. Surface it as a non-blocking warning instead.
      let linkWarning = false;
      if (created?.id && selectedReqIds.length > 0) {
        try {
          await testPlansAPI.bulkUpdateRequirements(created.id, { requirement_ids: selectedReqIds, action: 'link' });
        } catch {
          linkWarning = true;
        }
      }
      showSuccess(linkWarning ? t('testPlanCreatedRequirementsFailed') : t('testPlanCreatedSuccessfully'));
      // Make the new plan visible under the current view instead of letting
      // an active status/search filter hide it right after creation.
      if (statusFilter !== 'all') setStatusFilter('all');
      if (searchQuery.trim()) setSearchQuery('');
      setCurrentPage(1);
      setIsCreateOpen(false);
      resetForm();
      await invalidatePlans();
    } catch (err: any) {
      const status = err?.response?.status;
      const apiMsg = extractApiError(err);
      if (status === 403) setError(t('permissionDeniedCreateTestPlans'));
      else if (status === 400 || status === 422) setError(apiMsg || t('invalidDataProvided'));
      else setError(t('failedToCreateTestPlan'));
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleUpdate = async () => {
    if (!selectedPlan || submitLockRef.current) return;
    if (!validateForm()) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    setError(null);
    try {
      await testPlansAPI.update(selectedPlan.id, buildPayload(true));
      // Plan saved; requirement-link failures are reported separately so a link
      // error doesn't masquerade as a failed update.
      try {
        await syncPlanRequirements(selectedPlan.id);
      } catch {
        // Plan fields are saved; keep the dialog open (context intact) so the
        // user can retry just the requirement sync instead of losing it.
        setError(t('testPlanCreatedRequirementsFailed'));
        return;
      }
      showSuccess(t('testPlanUpdatedSuccessfully'));
      if (statusFilter !== 'all' && statusFilter !== form.status) setStatusFilter('all');
      setIsEditOpen(false);
      setSelectedPlan(null);
      resetForm();
      await invalidatePlans();
    } catch (err: any) {
      const status = err?.response?.status;
      const apiMsg = extractApiError(err);
      if (status === 403) setError(t('permissionDeniedUpdateTestPlans'));
      else if (status === 404) setError(t('testPlanNotFound'));
      else if (status === 400 || status === 422) setError(apiMsg || t('invalidDataProvided'));
      else setError(t('failedToUpdateTestPlan'));
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || isDeleting !== null) return;
    const targetId = deleteTarget.id;
    setIsDeleting(targetId);
    setError(null);
    try {
      await testPlansAPI.delete(targetId);
      showSuccess(t('testPlanDeletedSuccessfully'));
      setSelectedPlanIds((current) => current.filter((id) => id !== targetId));
      setDeleteTarget(null);
      setCurrentPage(1);
      await invalidatePlans();
    } catch (err: any) {
      const status = err?.response?.status;
      const apiMsg = extractApiError(err);
      if (status === 403) setError(t('permissionDeniedDeleteTestPlans'));
      else if (status === 404) {
        setError(t('testPlanAlreadyDeleted'));
        setSelectedPlanIds((current) => current.filter((id) => id !== targetId));
        void invalidatePlans();
      }
      else if (status === 400 || status === 422) setError(apiMsg || t('invalidDataProvided'));
      else setError(t('failedToDeleteTestPlan'));
      setDeleteTarget(null);
    } finally {
      setIsDeleting(null);
    }
  };

  const openCreateDialog = () => {
    const initial: FormState = {
      ...emptyForm,
      milestoneId:
        fromMilestoneIdParam && milestones.some((m) => String(m.id) === fromMilestoneIdParam)
          ? fromMilestoneIdParam
          : '',
    };
    setForm(initial);
    setInitialForm(initial);
    setValidationErrors({});
    setActiveTab('overview');
    setSelectedReqIds([]);
    setInitialReqIds([]);
    setReqSearch('');
    
    setIsCreateOpen(true);
  };

  useEffect(() => {
    if (!createFromQuery) {
      deepLinkCreateHandled.current = false;
      return;
    }
    if (deepLinkCreateHandled.current || !numericProjectId || isLoading) return;
    // Wait until milestones have settled (an empty-but-loaded list is final);
    // keying on length would block the dialog forever for milestone-less projects.
    if (fromMilestoneIdParam && milestonesQuery.isLoading) return;
    if (isPermissionsLoading) return;
    deepLinkCreateHandled.current = true;
    if (!canWrite) {
      setError(t('permissionDeniedCreateTestPlans'));
    } else {
      openCreateDialog();
    }
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('create');
      return next;
    }, { replace: true });
  }, [createFromQuery, fromMilestoneIdParam, isLoading, milestonesQuery.isLoading, isPermissionsLoading, canWrite, numericProjectId, setSearchParams, t]);

  // Deep-link edit: ?edit=<id> opens the editor for that plan once data has loaded
  // (used by the "Edit" action on the test plan detail page). The plan may be
  // outside the current filter/page, so fall back to fetching it by id.
  useEffect(() => {
    if (!editIdFromQuery) {
      deepLinkEditHandled.current = null;
      return;
    }
    if (!numericProjectId || isLoading || isPermissionsLoading) return;
    if (deepLinkEditHandled.current === editIdFromQuery) return;
    deepLinkEditHandled.current = editIdFromQuery;
    const clearEditParam = () =>
      setSearchParams((previous) => {
        const next = new URLSearchParams(previous);
        next.delete('edit');
        return next;
      }, { replace: true });
    if (!canWrite) {
      setError(t('permissionDeniedUpdateTestPlans'));
      clearEditParam();
      return;
    }
    const inList = testPlans.find((p) => String(p.id) === editIdFromQuery);
    if (inList) {
      openEdit(inList);
      clearEditParam();
      return;
    }
    const id = Number(editIdFromQuery);
    if (!Number.isInteger(id) || id <= 0) {
      clearEditParam();
      return;
    }
    testPlansAPI
      .getById(id)
      .then((plan) => {
        if (plan && plan.project_id === numericProjectId) openEdit(plan as TestPlan);
      })
      .catch(() => {
        setError(t('failedToLoadTestPlans'));
      })
      .finally(() => {
        clearEditParam();
      });
  }, [editIdFromQuery, isLoading, testPlans, numericProjectId, isPermissionsLoading, canWrite, setSearchParams, t]);

  const openEdit = (plan: TestPlan) => {
    setSelectedPlan(plan);
    setReqSearch('');
    reqTouched.current = false;
    editSessionRef.current += 1;
    const session = editSessionRef.current;
    // Never show the previous plan's requirements as this plan's selection.
    setSelectedReqIds([]);
    setInitialReqIds([]);

    // Seed the requirement selection from the plan's currently-linked
    // requirements, paging past the 500-per-page backend cap. The session
    // guard drops late responses for a plan that is no longer being edited.
    const loadLinkedReqIds = async (): Promise<number[]> => {
      const PAGE = 500;
      const ids: number[] = [];
      let skip = 0;
      for (let page = 0; page < 40; page += 1) {
        const data = await testPlansAPI.getRequirements(plan.id, { linked: true, skip, limit: PAGE });
        const items = Array.isArray(data?.items) ? data.items : [];
        ids.push(...items.map((r: any) => r.id));
        const total = typeof data?.total === 'number' ? data.total : ids.length;
        if (items.length < PAGE || ids.length >= total) break;
        skip += PAGE;
      }
      return ids;
    };
    loadLinkedReqIds()
      .then((ids) => {
        if (session !== editSessionRef.current || reqTouched.current) return;
        setSelectedReqIds(ids);
        setInitialReqIds(ids);
      })
      .catch(() => {
        if (session !== editSessionRef.current || reqTouched.current) return;
        setSelectedReqIds([]);
        setInitialReqIds([]);
      });
    const next: FormState = {
      title: plan.title || '',
      description: decodeHtmlEntities(plan.description),
      objectives: plan.test_objectives || '',
      scopeIn: plan.scope_inclusions || '',
      scopeOut: plan.scope_exclusions || '',
      environment: plan.test_environment || '',
      entryCriteria: plan.entry_criteria || '',
      exitCriteria: plan.exit_criteria || '',
      risks: plan.risks_assumptions || '',
      startDate: toDateInputValue(plan.target_start_date),
      endDate: toDateInputValue(plan.target_end_date),
      actualStartDate: toDateInputValue(plan.actual_start_date),
      actualEndDate: toDateInputValue(plan.actual_end_date),
      status: plan.status,
      milestoneId: plan.milestone_id ? String(plan.milestone_id) : '',
      assigneeId: plan.assigned_to ? String(plan.assigned_to) : '',
    };
    setForm(next);
    setInitialForm(next);
    setValidationErrors({});
    setActiveTab('overview');
    setIsEditOpen(true);
  };

  const closeCreateDialog = (force = false) => {
    if (!force && isSubmitting) return;
    if (!force && isDirty) {
      setShowUnsavedDialog('create');
      return;
    }
    setIsCreateOpen(false);
    resetForm();
  };

  const closeEditDialog = (force = false) => {
    if (!force && isSubmitting) return;
    if (!force && isDirty) {
      setShowUnsavedDialog('edit');
      return;
    }
    setIsEditOpen(false);
    setSelectedPlan(null);
    resetForm();
  };

  const onUnsavedConfirm = (discard: boolean) => {
    const which = showUnsavedDialog;
    setShowUnsavedDialog(null);
    if (!discard) return;
    if (which === 'create') closeCreateDialog(true);
    else if (which === 'edit') closeEditDialog(true);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (isEditOpen) void handleUpdate();
      else if (isCreateOpen) void handleCreate();
    }
  };

  const setField = <K extends keyof FormState>(field: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setValidationErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));
  };

  const setMilestoneField = (value: string) => {
    const nextMilestoneId = value === 'none' ? '' : value;
    const selectedMilestone = milestones.find((m) => String(m.id) === nextMilestoneId);
    setForm((prev) => ({
      ...prev,
      milestoneId: nextMilestoneId,
      endDate: selectedMilestone?.target_date && !prev.endDate
        ? toDateInputValue(selectedMilestone.target_date)
        : prev.endDate,
    }));
    setValidationErrors((prev) => (prev.milestoneId ? { ...prev, milestoneId: undefined } : prev));
  };

  const toggleSelectPage = () => {
    const pageIds = paginated.map((plan) => plan.id);
    const allSelected = pageIds.every((id) => selectedPlanIds.includes(id));
    setSelectedPlanIds((current) =>
      allSelected ? current.filter((id) => !pageIds.includes(id)) : Array.from(new Set([...current, ...pageIds])),
    );
  };

  const togglePlanSelection = (planId: number) => {
    setSelectedPlanIds((current) =>
      current.includes(planId) ? current.filter((id) => id !== planId) : [...current, planId],
    );
  };

  const clearSelection = () => {
    setSelectedPlanIds([]);
    setBulkMilestoneId('');
  };

  const handleBulkMove = async () => {
    if (selectedPlanIds.length === 0 || !canWrite || submitLockRef.current || bulkMilestoneId === '') return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    setError(null);
    try {
      const milestone_id = bulkMilestoneId === 'none' ? null : Number(bulkMilestoneId);
      if (milestone_id !== null && (!Number.isInteger(milestone_id) || milestone_id <= 0)) {
        setError(t('invalidDataProvided'));
        return;
      }
      const results = await Promise.allSettled(selectedPlanIds.map((id) => testPlansAPI.update(id, { milestone_id })));
      const succeeded = results.filter((r) => r.status === 'fulfilled').length;
      const failed = results.length - succeeded;
      if (succeeded > 0) {
        if (failed === 0) showSuccess(t('testPlansMovedSuccessfully', { count: succeeded }));
        setSelectedPlanIds((current) =>
          current.filter((_, idx) => results[idx]?.status !== 'fulfilled'),
        );
        if (failed === 0) clearSelection();
        await invalidatePlans();
      }
      if (failed > 0) {
        const firstError = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
        const reason = extractApiError(firstError?.reason);
        setError(
          succeeded > 0
            ? t('testPlansMovedPartially', { succeeded, total: results.length })
            : reason || t('failedToUpdateTestPlan'),
        );
      }
    } catch (err: any) {
      const apiMsg = extractApiError(err);
      setError(apiMsg || t('failedToUpdateTestPlan'));
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const getStatusConfig = (status: string) => {
    const configs: Record<string, { label: string; className: string; barClass: string; icon: React.ReactNode }> = {
      pending: {
        label: t('testPlansPending'),
        className: 'bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
        barClass: 'bg-slate-400',
        icon: <Clock className="h-3 w-3" />,
      },
      running: {
        label: t('testPlansRunning'),
        className: 'bg-blue-100 text-blue-700 border border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800',
        barClass: 'bg-blue-500',
        icon: <Play className="h-3 w-3" />,
      },
      completed: {
        label: t('testPlansCompleted'),
        className: 'bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800',
        barClass: 'bg-emerald-500',
        icon: <CheckCircle2 className="h-3 w-3" />,
      },
      passed: {
        label: t('testRunStatusPassed'),
        className: 'bg-green-100 text-green-700 border border-green-200 dark:bg-green-900/30 dark:text-green-300 dark:border-green-800',
        barClass: 'bg-green-500',
        icon: <CheckCircle2 className="h-3 w-3" />,
      },
      failed: {
        label: t('testRunStatusFailed'),
        className: 'bg-red-100 text-red-700 border border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-800',
        barClass: 'bg-red-500',
        icon: <AlertCircle className="h-3 w-3" />,
      },
      skipped: {
        label: t('testRunStatusSkipped'),
        className: 'bg-yellow-100 text-yellow-700 border border-yellow-200 dark:bg-yellow-900/30 dark:text-yellow-300 dark:border-yellow-800',
        barClass: 'bg-yellow-400',
        icon: <Ban className="h-3 w-3" />,
      },
      blocked: {
        label: t('testPlansBlocked'),
        className: 'bg-orange-100 text-orange-700 border border-orange-200 dark:bg-orange-900/30 dark:text-orange-300 dark:border-orange-800',
        barClass: 'bg-orange-500',
        icon: <ShieldAlert className="h-3 w-3" />,
      },
    };
    return configs[status] || configs.pending;
  };

  const fromMilestone = useMemo(
    () =>
      fromMilestoneIdParam
        ? milestones.find((m) => String(m.id) === fromMilestoneIdParam) || null
        : null,
    [fromMilestoneIdParam, milestones],
  );

  const renderPlanForm = (mode: 'create' | 'edit') => {
    const isEdit = mode === 'edit';
    // Bidirectional date awareness: warn if the plan's target end is past the
    // linked milestone's target date.
    const linkedMilestone = milestones.find((m) => String(m.id) === form.milestoneId);
    const milestoneOverrun = Boolean(
      linkedMilestone?.target_date &&
        form.endDate &&
        form.endDate > toDateInputValue(linkedMilestone.target_date),
    );
    const filteredReqOptions = reqOptions.filter((r) => {
      const q = reqSearch.trim().toLowerCase();
      if (!q) return true;
      const title = (r.title ?? '').toLowerCase();
      const reqId = (r.requirement_id ?? '').toLowerCase();
      return title.includes(q) || reqId.includes(q);
    });
    return (
      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as typeof activeTab)} onKeyDown={handleKeyDown}>
        <TabsList className="flex w-full overflow-x-auto">
          <TabsTrigger value="overview" className="flex-1 px-2 text-xs sm:px-3 sm:text-sm">{t('testPlanTabOverview')}</TabsTrigger>
          <TabsTrigger value="scope" className="flex-1 px-2 text-xs sm:px-3 sm:text-sm">{t('testPlanTabScope')}</TabsTrigger>
          <TabsTrigger value="requirements" className="flex-1 px-2 text-xs sm:px-3 sm:text-sm">{t('testPlanTabRequirements')}</TabsTrigger>
          <TabsTrigger value="schedule" className="flex-1 px-2 text-xs sm:px-3 sm:text-sm">{t('testPlanTabSchedule')}</TabsTrigger>
          <TabsTrigger value="criteria" className="flex-1 px-2 text-xs sm:px-3 sm:text-sm">{t('testPlanTabCriteria')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4 pt-4">
          <div className="space-y-1.5">
            <Label htmlFor="fp-title">
              {t('name')} <span className="text-red-500">*</span>
            </Label>
            <Input
              id="fp-title"
              ref={!isEdit ? titleInputRef : undefined}
              value={form.title}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (isEdit) void handleUpdate();
                  else void handleCreate();
                }
              }}
              onChange={(e) => setField('title', e.target.value)}
              className={validationErrors.title ? 'border-red-400 focus-visible:ring-red-300' : ''}
              placeholder={t('enterTestPlanName')}
              maxLength={255}
              autoComplete="off"
            />
            <div className="flex items-center justify-between">
              <p className="text-xs text-red-500">{validationErrors.title || ' '}</p>
              <p className="text-xs text-muted-foreground">{form.title.length}/255</p>
            </div>
          </div>

          <div className={`grid gap-4 ${isEdit ? 'sm:grid-cols-2' : 'sm:grid-cols-1'}`}>
            {isEdit && (
              <div className="space-y-1.5">
                <Label htmlFor="fp-status">{t('testPlanStatusLabel')}</Label>
                <Select
                  value={form.status}
                  onValueChange={(v) => {
                    const status = v as TestPlanStatus;
                    setField('status', status);
                    if ((status === 'completed' || status === 'passed') && !form.actualEndDate) {
                      const now = new Date();
                      const pad = (n: number) => String(n).padStart(2, '0');
                      setField('actualEndDate', `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
                    }
                  }}
                >
                  <SelectTrigger id="fp-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STATUS_OPTIONS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {getStatusConfig(s).label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="fp-milestone">
                {t('linkedMilestone')}
              </Label>
              <Select
                value={form.milestoneId || 'none'}
                onValueChange={setMilestoneField}
              >
                <SelectTrigger
                  id="fp-milestone"
                  disabled={milestonesQuery.isLoading}
                  className={validationErrors.milestoneId ? 'border-red-400 focus-visible:ring-red-300' : ''}
                >
                  <SelectValue placeholder={t('noMilestone')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t('noMilestone')}</SelectItem>
                  {form.milestoneId && !milestones.some((m) => String(m.id) === form.milestoneId) && (
                    <SelectItem value={form.milestoneId}>#{form.milestoneId}</SelectItem>
                  )}
                  {milestones.map((m) => (
                    <SelectItem key={m.id} value={String(m.id)}>
                      {m.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {validationErrors.milestoneId && (
                <p className="text-xs text-red-500">{validationErrors.milestoneId}</p>
              )}
              {milestonesQuery.isError && (
                <p className="flex items-center gap-2 text-xs text-red-500">
                  {t('failedToLoadMilestones')}
                  <button type="button" className="underline" onClick={() => void milestonesQuery.refetch()}>
                    {t('retry')}
                  </button>
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fp-assignee">{t('assigneeLabel')}</Label>
              <Select
                value={form.assigneeId || 'none'}
                onValueChange={(value) => setField('assigneeId', value === 'none' ? '' : value)}
              >
                <SelectTrigger id="fp-assignee">
                  <SelectValue placeholder={t('unassigned')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t('unassigned')}</SelectItem>
                  {form.assigneeId && !members.some((m) => String(m.user_id) === form.assigneeId) && (
                    <SelectItem value={form.assigneeId}>#{form.assigneeId}</SelectItem>
                  )}
                  {members.map((m) => (
                    <SelectItem key={m.user_id} value={String(m.user_id)}>
                      {m.full_name || m.username}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="fp-desc">{t('description')}</Label>
            <Textarea
              id="fp-desc"
              value={form.description}
              onChange={(e) => setField('description', e.target.value)}
              placeholder={t('testPlanDescribe')}
              rows={3}
              maxLength={1000}
            />
            <p className="text-end text-xs text-muted-foreground">{form.description.length}/1000</p>
          </div>
        </TabsContent>

        <TabsContent value="scope" className="space-y-4 pt-4">
          <div className="space-y-1.5">
            <Label htmlFor="fp-obj">{t('testPlanObjectivesLabel')}</Label>
            <Textarea
              id="fp-obj"
              value={form.objectives}
              onChange={(e) => setField('objectives', e.target.value)}
              placeholder={t('testPlanGoals')}
              rows={3}
              maxLength={2000}
            />
              <p className="text-end text-xs text-muted-foreground">{form.objectives.length}/2000</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="fp-scopein" className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                {t('scopeIn')}
              </Label>
              <Textarea
                id="fp-scopein"
                value={form.scopeIn}
                onChange={(e) => setField('scopeIn', e.target.value)}
                placeholder={t('scopeInPlaceholder')}
                rows={4}
                maxLength={2000}
              />
              <p className="text-end text-xs text-muted-foreground">{form.scopeIn.length}/2000</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fp-scopeout" className="flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5 text-orange-500" />
                {t('scopeOut')}
              </Label>
              <Textarea
                id="fp-scopeout"
                value={form.scopeOut}
                onChange={(e) => setField('scopeOut', e.target.value)}
                placeholder={t('scopeOutPlaceholder')}
                rows={4}
                maxLength={2000}
              />
              <p className="text-end text-xs text-muted-foreground">{form.scopeOut.length}/2000</p>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="requirements" className="space-y-3 pt-4">
          <div className="flex items-center justify-between">
            <Label>{t('linkedRequirements')}</Label>
            <Badge variant="outline">{selectedReqIds.length}</Badge>
          </div>
          <div className="relative">
            <Search className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground ${isRTL ? 'right-3' : 'left-3'}`} />
            <Input
              value={reqSearch}
              aria-label={t('searchRequirements')}
              placeholder={t('searchRequirements')}
              className={isRTL ? 'pr-9' : 'pl-9'}
              onChange={(e) => setReqSearch(e.target.value)}
            />
          </div>
          <div className="max-h-[40vh] space-y-1.5 overflow-y-auto rounded-lg border p-2">
            {reqOptionsLoading ? (
              <div className="flex min-h-24 items-center justify-center text-sm text-muted-foreground">
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
                {t('loading')}
              </div>
            ) : reqOptionsQuery.isError ? (
              <div className="flex min-h-24 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                <p className="text-red-500">{t('failedToLoadRequirements')}</p>
                <Button type="button" size="sm" variant="outline" onClick={() => void reqOptionsQuery.refetch()}>
                  {t('retry')}
                </Button>
              </div>
            ) : reqOptions.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('noRequirementsLinked')}</p>
            ) : filteredReqOptions.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('noMatchingRequirements')}</p>
            ) : (
              filteredReqOptions.map((r) => (
                <label
                  key={r.id}
                  className="flex cursor-pointer items-center gap-3 rounded-md p-2 text-sm hover:bg-muted/60"
                >
                  <Checkbox checked={selectedReqIds.includes(r.id)} onCheckedChange={() => toggleReqOption(r.id)} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" title={r.title}>{r.title}</p>
                    <p className="text-xs text-muted-foreground">{r.requirement_id}</p>
                  </div>
                  {r.status && <Badge variant="outline" className="shrink-0">{r.status}</Badge>}
                </label>
              ))
            )}
          </div>
        </TabsContent>

        <TabsContent value="schedule" className="space-y-4 pt-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="fp-start">{t('targetStartDate')}</Label>
              <DateField
                id="fp-start"
                value={form.startDate}
                max={form.endDate || undefined}
                onChange={(value) => setField('startDate', value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fp-end">{t('targetEndDate')}</Label>
              <DateField
                id="fp-end"
                value={form.endDate}
                min={form.startDate || undefined}
                onChange={(value) => setField('endDate', value)}
                className={validationErrors.endDate ? 'border-red-400 focus-visible:ring-red-300' : ''}
              />
              {validationErrors.endDate && (
                <p className="text-xs text-red-500">{validationErrors.endDate}</p>
              )}
            </div>
          </div>
          {milestoneOverrun && (
            <Alert role="status" aria-live="polite" className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{t('planEndExceedsMilestone')}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="fp-actual-start">{t('actualStartDate')}</Label>
              <DateField
                id="fp-actual-start"
                value={form.actualStartDate}
                max={form.actualEndDate || undefined}
                onChange={(value) => setField('actualStartDate', value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fp-actual-end">{t('actualEndDate')}</Label>
              <DateField
                id="fp-actual-end"
                value={form.actualEndDate}
                min={form.actualStartDate || undefined}
                onChange={(value) => setField('actualEndDate', value)}
                className={validationErrors.actualEndDate ? 'border-red-400 focus-visible:ring-red-300' : ''}
              />
              {validationErrors.actualEndDate && (
                <p className="text-xs text-red-500">{validationErrors.actualEndDate}</p>
              )}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fp-env">{t('testEnvironment')}</Label>
            <Textarea
              id="fp-env"
              value={form.environment}
              onChange={(e) => setField('environment', e.target.value)}
              placeholder={t('testPlanEnvironmentPlaceholder')}
              rows={4}
              maxLength={2000}
            />
              <p className="text-end text-xs text-muted-foreground">{form.environment.length}/2000</p>
          </div>
        </TabsContent>

        <TabsContent value="criteria" className="space-y-4 pt-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="fp-entry">{t('entryCriteria')}</Label>
              <Textarea
                id="fp-entry"
                value={form.entryCriteria}
                onChange={(e) => setField('entryCriteria', e.target.value)}
                placeholder={t('testPlanEntryCriteriaPlaceholder')}
                rows={4}
                maxLength={2000}
              />
              <p className="text-end text-xs text-muted-foreground">{form.entryCriteria.length}/2000</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fp-exit">{t('exitCriteria')}</Label>
              <Textarea
                id="fp-exit"
                value={form.exitCriteria}
                onChange={(e) => setField('exitCriteria', e.target.value)}
                placeholder={t('testPlanExitCriteriaPlaceholder')}
                rows={4}
                maxLength={2000}
              />
              <p className="text-end text-xs text-muted-foreground">{form.exitCriteria.length}/2000</p>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fp-risks" className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
              {t('risksAssumptions')}
            </Label>
            <Textarea
              id="fp-risks"
              value={form.risks}
              onChange={(e) => setField('risks', e.target.value)}
              placeholder={t('testPlanRisksPlaceholder')}
              rows={4}
              maxLength={2000}
            />
              <p className="text-end text-xs text-muted-foreground">{form.risks.length}/2000</p>
          </div>
        </TabsContent>
      </Tabs>
    );
  };

  const dialogErrorAlert = error ? (
    <Alert variant="destructive">
      <AlertCircle className="h-4 w-4" />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : null;

  const pageNumbersProps = { safeCurrentPage, totalPages, onPageChange: setCurrentPage };

  return (
    <div className="space-y-6" dir={isRTL ? 'rtl' : 'ltr'}>
      {fromMilestone && (
        <button
          onClick={() => navigate(`/projects/${projectId}/milestones/${fromMilestone.project_seq ?? fromMilestone.id}`)}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" />
          <Flag className="h-3.5 w-3.5 text-indigo-500" />
          <span>
            {t('backToMilestone')}: <span className="font-medium text-foreground">{fromMilestone.title}</span>
          </span>
        </button>
      )}

      {/* Hero header */}
      <div className="relative overflow-hidden rounded-4xl border border-border bg-card text-card-foreground shadow-xs">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,hsl(var(--primary)/0.10),transparent_30%),radial-gradient(circle_at_bottom_left,hsl(var(--accent)/0.15),transparent_32%)]" />
        <div className="relative flex flex-col gap-6 p-6 sm:p-8 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-3xl space-y-3">
            <div>
              <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{t('testPlansTitle')}</h1>
              <p className="mt-2 text-sm text-muted-foreground sm:text-base">{t('testPlansDescription')}</p>
            </div>
          </div>
          <Dialog open={isCreateOpen} onOpenChange={(open) => (open ? openCreateDialog() : closeCreateDialog())}>
            {(canWrite || isPermissionsLoading) && (
              <DialogTrigger asChild>
                <Button disabled={!numericProjectId || isPermissionsLoading} className="shrink-0">
                  <Plus className="me-2 h-4 w-4" />
                  {t('createTestPlan')}
                </Button>
              </DialogTrigger>
            )}
            <DialogContent isRTL={isRTL} onKeyDown={handleKeyDown} className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-[760px]">
              <DialogHeader>
                <DialogTitle>{t('createNewTestPlan')}</DialogTitle>
                <DialogDescription>{t('createTestPlanDescription')}</DialogDescription>
              </DialogHeader>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {dialogErrorAlert}
                {renderPlanForm('create')}
              </div>
              <DialogFooter className="shrink-0 gap-2 pt-2">
                <span className="me-auto text-xs text-muted-foreground">{t('ctrlEnterToSubmit')}</span>
                <Button variant="outline" onClick={() => closeCreateDialog()} disabled={isSubmitting}>
                  {t('cancel')}
                </Button>
                <Button
                  onClick={handleCreate}
                  disabled={!form.title.trim() || isSubmitting}
                  title={form.title.trim() ? undefined : t('testPlanNameRequired')}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="me-2 h-4 w-4 animate-spin" />
                      {t('creating')}
                    </>
                  ) : (
                    t('createTestPlan')
                  )}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Alerts */}
      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
          <button
            type="button"
            aria-label={t('close')}
            onClick={() => setError(null)}
            className="absolute end-3 top-3 text-muted-foreground transition-colors hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </Alert>
      )}
      {successMessage && (
        <Alert role="status" aria-live="polite" className="border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4" />
          <AlertDescription>{successMessage}</AlertDescription>
          <button
            type="button"
            aria-label={t('close')}
            onClick={() => {
              if (successTimerRef.current !== null) window.clearTimeout(successTimerRef.current);
              setSuccessMessage(null);
            }}
            className="absolute end-3 top-3 text-muted-foreground transition-colors hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </Alert>
      )}

      {/* Stats */}
      {!isLoading && testPlans.length > 0 && !hasActiveFilters && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              label: t('total'),
              value: stats.total,
              icon: <ClipboardList className="h-4 w-4" />,
              color: 'text-slate-600 bg-slate-50 dark:bg-slate-900/40 dark:text-slate-300 border-slate-200 dark:border-slate-700',
            },
            {
              label: t('testPlansPending'),
              value: stats.pending,
              icon: <Clock className="h-4 w-4" />,
              color: 'text-slate-600 bg-slate-50 dark:bg-slate-900/40 dark:text-slate-300 border-slate-200 dark:border-slate-700',
            },
            {
              label: t('testPlansRunning'),
              value: stats.running,
              icon: <Play className="h-4 w-4" />,
              color: 'text-blue-600 bg-blue-50 dark:bg-blue-950/30 dark:text-blue-300 border-blue-200 dark:border-blue-800',
            },
            {
              label: t('testPlansCompleted'),
              value: stats.completed,
              icon: <CheckCircle2 className="h-4 w-4" />,
              color: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/30 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
            },
            {
              label: t('testRunStatusFailed'),
              value: stats.failed,
              icon: <AlertCircle className="h-4 w-4" />,
              color: 'text-red-600 bg-red-50 dark:bg-red-950/30 dark:text-red-300 border-red-200 dark:border-red-800',
            },
            {
              label: t('testPlansBlocked'),
              value: stats.blocked,
              icon: <ShieldAlert className="h-4 w-4" />,
              color: 'text-orange-600 bg-orange-50 dark:bg-orange-950/30 dark:text-orange-300 border-orange-200 dark:border-orange-800',
            },
            {
              label: t('testRunStatusPassed'),
              value: stats.passed,
              icon: <CheckCircle2 className="h-4 w-4" />,
              color: 'text-green-600 bg-green-50 dark:bg-green-950/30 dark:text-green-300 border-green-200 dark:border-green-800',
            },
            {
              label: t('testRunStatusSkipped'),
              value: stats.skipped,
              icon: <Ban className="h-4 w-4" />,
              color: 'text-yellow-600 bg-yellow-50 dark:bg-yellow-950/30 dark:text-yellow-300 border-yellow-200 dark:border-yellow-800',
            },
          ].map(({ label, value, icon, color }) => (
            <div key={label} className={`flex items-center gap-3 rounded-2xl border px-4 py-3 ${color}`}>
              <div className="rounded-xl bg-white/70 p-2 dark:bg-slate-900/40">{icon}</div>
              <div>
                <p className="text-xs leading-none text-muted-foreground">{label}</p>
                <p className="mt-1 text-2xl font-bold text-foreground">{value}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Filters toolbar */}
      <Card>
        <CardContent className="p-4">
          <div className="grid gap-3 lg:grid-cols-[1fr_180px_200px_200px_auto]">
            <div className="relative">
              <Search
                className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none ${isRTL ? 'right-3' : 'left-3'}`}
              />
              <Input
                placeholder={t('searchTestPlans')}
                aria-label={t('searchTestPlans')}
                maxLength={255}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className={isRTL ? 'pr-9' : 'pl-9'}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label={t('clearSearch')}
                  className={`absolute top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground ${isRTL ? 'left-2' : 'right-2'}`}
                  onClick={() => {
                    setSearchQuery('');
                    setDebouncedSearchQuery('');
                    setCurrentPage(1);
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v);
                setCurrentPage(1);
              }}
            >
              <SelectTrigger aria-label={t('allStatuses')}>
                <SelectValue placeholder={t('allStatuses')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('allStatuses')}</SelectItem>
                {STATUS_OPTIONS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {getStatusConfig(s).label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={milestoneFilter}
              onValueChange={(v) => {
                setMilestoneFilter(v);
                setCurrentPage(1);
              }}
            >
              <SelectTrigger aria-label={t('allMilestones')}>
                <SelectValue placeholder={t('allMilestones')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('allMilestones')}</SelectItem>
                <SelectItem value="none">{t('noMilestone')}</SelectItem>
                {milestones.map((m) => (
                  <SelectItem key={m.id} value={String(m.id)}>
                    {m.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={`${sortBy}:${sortOrder}`}
              onValueChange={(v) => {
                const [col, ord] = v.split(':');
                setSortBy(col);
                setSortOrder(ord as 'asc' | 'desc');
                setCurrentPage(1);
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="created_at:desc">{t('sortByDateCreated')} ↓</SelectItem>
                <SelectItem value="created_at:asc">{t('sortByDateCreated')} ↑</SelectItem>
                <SelectItem value="title:asc">{t('sortByName')} A→Z</SelectItem>
                <SelectItem value="title:desc">{t('sortByName')} Z→A</SelectItem>
                <SelectItem value="status:asc">{t('sortByStatusLabel')} ↑</SelectItem>
                <SelectItem value="status:desc">{t('sortByStatusLabel')} ↓</SelectItem>
                <SelectItem value="target_start_date:asc">{t('sortByStartDate')} ↑</SelectItem>
                <SelectItem value="target_start_date:desc">{t('sortByStartDate')} ↓</SelectItem>
              </SelectContent>
            </Select>

            {hasActiveFilters ? (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="gap-1 text-muted-foreground">
                <X className="h-3.5 w-3.5" /> {t('clearFilters')}
              </Button>
            ) : testPlansQuery.isFetching && !isLoading ? (
              <span className="flex items-center gap-1 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
              </span>
            ) : (
              <span />
            )}
          </div>
        </CardContent>
      </Card>

      {/* Content */}
      {!isLoading && canWrite && selectedPlanIds.length > 0 && (
        <Card>
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm font-medium">
              {t('selectedTestPlansCount', { count: selectedPlanIds.length })}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Select value={bulkMilestoneId} onValueChange={setBulkMilestoneId}>
                <SelectTrigger className="sm:w-[240px]">
                  <SelectValue placeholder={t('moveToMilestone')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t('noMilestone')}</SelectItem>
                  {milestones.map((m) => (
                    <SelectItem key={m.id} value={String(m.id)}>
                      {m.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="sm" onClick={handleBulkMove} disabled={isSubmitting || bulkMilestoneId === ''}>
                {isSubmitting && <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />}
                {t('moveToMilestone')}
              </Button>
              <Button size="sm" variant="ghost" onClick={clearSelection}>
                {t('clearSelection')}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {isLoading ? (
        <Card>
          <CardContent className="flex min-h-72 items-center justify-center text-muted-foreground">
            <Loader2 className="me-2 h-5 w-5 animate-spin" />
            {t('loadingTestPlans')}
          </CardContent>
        </Card>
      ) : testPlansQuery.isError ? (
        <Card className="border-dashed">
          <CardContent className="flex min-h-72 flex-col items-center justify-center gap-3 text-center">
            <AlertCircle className="h-12 w-12 text-muted-foreground/40" />
            <div>
              <h2 className="text-lg font-semibold">{t('failedToLoadTestPlans')}</h2>
              <p className="mt-1 max-w-md text-sm text-muted-foreground">{t('tryAdjustingSearchTerms')}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void testPlansQuery.refetch()}>
              {t('retry')}
            </Button>
          </CardContent>
        </Card>
      ) : paginated.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex min-h-72 flex-col items-center justify-center gap-3 text-center">
            <FileText className="h-12 w-12 text-muted-foreground/40" />
            <div>
              <h2 className="text-lg font-semibold">
                {hasActiveFilters ? t('noTestPlansMatchFilter') : t('noTestPlansFound')}
              </h2>
              <p className="mt-1 max-w-md text-sm text-muted-foreground">
                {hasActiveFilters ? t('tryAdjustingSearchTerms') : t('createFirstTestPlan')}
              </p>
            </div>
            {hasActiveFilters ? (
              <Button variant="outline" size="sm" onClick={clearFilters}>
                <X className="me-1.5 h-3.5 w-3.5" />
                {t('clearFilters')}
              </Button>
            ) : canWrite ? (
              <Button onClick={openCreateDialog} disabled={!numericProjectId}>
                <Plus className="me-2 h-4 w-4" />
                {t('createTestPlan')}
              </Button>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {canWrite && paginated.length > 0 && (
            <div className="flex items-center gap-2 px-1">
              <Checkbox
                checked={
                  paginated.every((plan) => selectedPlanIds.includes(plan.id))
                    ? true
                    : paginated.some((plan) => selectedPlanIds.includes(plan.id))
                      ? 'indeterminate'
                      : false
                }
                onCheckedChange={toggleSelectPage}
                aria-label={t('selectAll')}
              />
              <span className="text-sm text-muted-foreground">{t('selectAll')}</span>
              {selectedPlanIds.length > 0 && (
                <span className="text-sm font-medium">{t('selectedTestPlansCount', { count: selectedPlanIds.length })}</span>
              )}
            </div>
          )}
          {paginated.map((plan) => {
            const statusCfg = getStatusConfig(plan.status);
            const execMeta = plan.execution_status ? (EXECUTION_META[plan.execution_status] ?? EXECUTION_META.not_started) : null;
            return (
              <Card
                key={plan.id}
                className="overflow-hidden border-border transition-shadow duration-200 hover:shadow-md"
              >
                <div className={`h-1 ${statusCfg.barClass}`} />
                <CardContent className="p-5">
                  <div className="flex items-start justify-between gap-3">
                    {canWrite && (
                    <Checkbox
                      checked={selectedPlanIds.includes(plan.id)}
                      onCheckedChange={() => togglePlanSelection(plan.id)}
                      aria-label={`${t('selectTestPlan')}: ${plan.title}`}
                      className="mt-1 shrink-0"
                    />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        {plan.execution_status && plan.test_run_count > 0 && (
                          <Badge
                            variant="outline"
                            className={`flex items-center gap-1 px-2 py-0.5 text-xs ${execMeta?.className ?? ''}`}
                            title={t('derivedFromRuns')}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${execMeta?.dot ?? ''}`} />
                            {t((execMeta?.labelKey ?? 'execStatusNotStarted') as any)}
                          </Badge>
                        )}
                        <Badge
                          className={`flex items-center gap-1 px-2 py-0.5 text-xs ${statusCfg.className}`}
                          title={t('manualStatus')}
                        >
                          {statusCfg.icon}
                          {statusCfg.label}
                        </Badge>
                        {plan.milestone_title && (
                          <Badge
                            variant="outline"
                            className="flex items-center gap-1 border-indigo-200 bg-indigo-50 text-xs text-indigo-700 dark:border-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-300"
                          >
                            <Flag className="h-3 w-3" />
                            {plan.milestone_title}
                          </Badge>
                        )}
                        {plan.test_run_count > 0 && (
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <Layers className="h-3 w-3" />
                            {t('testRunCount').replace('{count}', String(plan.test_run_count))}
                          </span>
                        )}
                        {plan.test_run_count > 0 && typeof plan.execution_progress === 'number' && (
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            {t('executionProgress')}: {plan.execution_progress}%
                          </span>
                        )}
                        {plan.test_run_count > 0 && (plan.result_count ?? 0) > 0 && typeof plan.pass_rate === 'number' && (
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            {t('passRate')}: {plan.pass_rate}%
                          </span>
                        )}
                      </div>
                      <h3 className="truncate text-base font-semibold leading-tight">
                        <a
                          href={`/projects/${projectId}/test-plans/${plan.project_seq ?? plan.id}`}
                          className="rounded-xs hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(`/projects/${projectId}/test-plans/${plan.project_seq ?? plan.id}`);
                          }}
                          title={plan.title}
                        >
                          {plan.title}
                        </a>
                      </h3>
                      {plan.description && (
                        <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{decodeHtmlEntities(plan.description)}</p>
                      )}
                    </div>
                    <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                      {t('testPlanCreated')} {formatDate(plan.created_at, t('notSet'))}
                    </span>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5" />
                      {formatDate(plan.target_start_date, t('notSet'))}
                      <span aria-hidden="true" className="inline-block rtl:-scale-x-100">→</span>
                      {formatDate(plan.target_end_date, t('notSet'))}
                    </span>
                    {plan.actual_start_date && (
                      <span className="flex items-center gap-1.5">
                        <Target className="h-3.5 w-3.5" />
                        {t('actualStartDate')}: {formatDate(plan.actual_start_date, t('notSet'))}
                      </span>
                    )}
                    {plan.actual_end_date && (
                      <span className="flex items-center gap-1.5">
                        <Target className="h-3.5 w-3.5" />
                        {t('completed')} {formatDate(plan.actual_end_date, t('notSet'))}
                      </span>
                    )}
                  </div>

                  {(plan.test_objectives ||
                    plan.scope_inclusions ||
                    plan.scope_exclusions ||
                    plan.test_environment ||
                    plan.risks_assumptions) && (
                    <div className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
                      {plan.test_objectives && (
                        <DetailRow icon={null} label={t('testPlanObjectives')} value={plan.test_objectives} fullWidth />
                      )}
                      {plan.scope_inclusions && (
                        <DetailRow
                          icon={<ShieldCheck className="h-3 w-3 text-emerald-500" />}
                          label={t('scopeIn')}
                          value={plan.scope_inclusions}
                        />
                      )}
                      {plan.scope_exclusions && (
                        <DetailRow
                          icon={<ShieldAlert className="h-3 w-3 text-orange-500" />}
                          label={t('scopeOut')}
                          value={plan.scope_exclusions}
                        />
                      )}
                      {plan.test_environment && (
                        <DetailRow label={t('testEnvironment')} value={plan.test_environment} />
                      )}
                      {plan.risks_assumptions && (
                        <DetailRow
                          icon={<AlertTriangle className="h-3 w-3 text-amber-500" />}
                          label={t('risksAssumptions')}
                          value={plan.risks_assumptions}
                        />
                      )}
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t pt-3">
                    {/* Primary action is driven by run state, not the manual status. */}
                    <Button
                      size="sm"
                      onClick={() => navigate(`/projects/${projectId}/test-runs?plan_id=${plan.id}${plan.milestone_id ? `&milestone_id=${plan.milestone_id}` : ''}${plan.test_run_count === 0 ? '&create=1' : ''}&source=test-plan`)}
                    >
                      {plan.test_run_count === 0 ? (
                        <CirclePlus className="me-1.5 h-3.5 w-3.5" />
                      ) : (
                        <Play className="me-1.5 h-3.5 w-3.5" />
                      )}
                      {plan.test_run_count === 0 ? t('startNewRun') : t('viewTestRuns')}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => navigate(`/projects/${projectId}/test-plans/${plan.project_seq ?? plan.id}`)}>
                      <Eye className="me-1.5 h-3.5 w-3.5" />
                      {t('openTestPlan')}
                    </Button>
                    {(canWrite || canManageProject) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="outline" size="sm" aria-label={t('moreActions')} disabled={isDeleting === plan.id}>
                          {isDeleting === plan.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <MoreHorizontal className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {canWrite && (
                        <DropdownMenuItem onClick={() => openEdit(plan)}>
                          <Edit className="me-2 h-3.5 w-3.5" />
                          {t('edit')}
                        </DropdownMenuItem>
                        )}
                        {canManageProject && (<>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onClick={() => setDeleteTarget(plan)}
                        >
                          <Trash2 className="me-2 h-3.5 w-3.5" />
                          {t('delete')}
                        </DropdownMenuItem>
                        </>)}
                      </DropdownMenuContent>
                    </DropdownMenu>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {!isLoading && totalPages > 1 && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3">
            <p className="text-sm text-muted-foreground">
              {t('showing', {
                start: startIndex + 1,
                end: Math.min(startIndex + ITEMS_PER_PAGE, filtered.length),
                total: filtered.length,
              })}
            </p>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                className="h-10 w-10 p-0"
                onClick={() => setCurrentPage(Math.max(1, safeCurrentPage - 1))}
                disabled={safeCurrentPage === 1}
                aria-label={t('previousPage')}
              >
                <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
              </Button>
              <PageNumbers {...pageNumbersProps} />
              <Button
                variant="outline"
                size="sm"
                className="h-10 w-10 p-0"
                onClick={() => setCurrentPage(Math.min(totalPages, safeCurrentPage + 1))}
                disabled={safeCurrentPage === totalPages}
                aria-label={t('nextPage')}
              >
                <ChevronRight className="h-4 w-4 rtl:rotate-180" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Edit dialog */}
      <Dialog open={isEditOpen} onOpenChange={(open) => (open ? null : closeEditDialog())}>
        <DialogContent isRTL={isRTL} onKeyDown={handleKeyDown} className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-[760px]">
          <DialogHeader>
            <DialogTitle>{t('editTestPlan')}</DialogTitle>
            <DialogDescription>{t('editTestPlanDescription')}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {dialogErrorAlert}
            {renderPlanForm('edit')}
          </div>
          <DialogFooter className="shrink-0 gap-2 pt-2">
            <span className="me-auto text-xs text-muted-foreground">{t('ctrlEnterToSubmit')}</span>
            <Button variant="outline" onClick={() => closeEditDialog()} disabled={isSubmitting}>
              {t('cancel')}
            </Button>
            <Button onClick={handleUpdate} disabled={!form.title.trim() || isSubmitting || !isDirty}>
              {isSubmitting ? (
                <>
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  {t('updating')}
                </>
              ) : (
                t('updateTestPlan')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Unsaved-changes guard */}
      <Dialog open={showUnsavedDialog !== null} onOpenChange={(open) => (open ? null : setShowUnsavedDialog(null))}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{t('unsavedChanges')}</DialogTitle>
            <DialogDescription>{t('unsavedChangesMessage')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => onUnsavedConfirm(false)}>
              {t('continueEditing')}
            </Button>
            <Button variant="destructive" onClick={() => onUnsavedConfirm(true)}>
              {t('discardChanges')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <Dialog open={!!deleteTarget} onOpenChange={(open) => (open ? null : setDeleteTarget(null))}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-5 w-5" />
              {t('deleteTestPlanTitle')}
            </DialogTitle>
            <DialogDescription className="pt-1">
              {t('deleteTestPlanMessage').replace('{title}', deleteTarget?.title || '')}
            </DialogDescription>
            {deleteTarget && deleteTarget.test_run_count > 0 && (
              <p className="text-sm text-muted-foreground">
                {t('deleteTestPlanRunsWarning', { count: deleteTarget.test_run_count })}
              </p>
            )}
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={isDeleting !== null}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={handleDelete} disabled={isDeleting !== null}>
              {isDeleting !== null ? (
                <>
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  {t('deleting')}
                </>
              ) : (
                <>
                  <Trash2 className="me-2 h-4 w-4" />
                  {t('delete')}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DetailRow({
  icon,
  label,
  value,
  fullWidth = false,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
  fullWidth?: boolean;
}) {
  return (
    <div className={fullWidth ? 'sm:col-span-2' : ''}>
      <p className="mb-0.5 flex items-center gap-1 text-xs font-medium text-foreground">
        {icon}
        {label}
      </p>
      <p className="line-clamp-2 text-xs text-muted-foreground" title={value}>{value}</p>
    </div>
  );
}
