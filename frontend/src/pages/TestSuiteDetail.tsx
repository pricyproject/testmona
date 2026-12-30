import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  Download,
  Edit,
  FileText,
  Folder,
  FolderMinus,
  FolderTree,
  Loader2,
  Play,
  Plus,
  Search,
  Square,
  TestTube,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { TagBadge } from '@/components/TestCases/TagBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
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
import { Textarea } from '@/components/ui/textarea';
import { getApiErrorMessage, importExportAPI, sectionsAPI, testCasesAPI, testSuitesAPI } from '@/lib/api';
import { testSuiteDetailKeys, useTestSuiteDetail, useTestSuiteSections } from '@/hooks/queries/testSuiteDetail';
import { invalidateSuiteProjectData } from '@/hooks/queries/testSuites';
import { useResolvedEntityId } from '@/hooks/useResolvedEntityId';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { TestCase, TestSuite } from '@/types';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useProjectStore } from '@/stores/projectStore';
import { isFeatureEnabled } from '@/lib/projectFeatures';
import { SectionTree, SectionTreeNode } from '@/components/SectionTree';
import { SuiteDiscardDialog } from '@/components/SuiteDiscardDialog';
import { SUITE_DESCRIPTION_LIMIT, SUITE_NAME_LIMIT, SUITE_STATUSES, suiteForDisplay } from '@/utils/testSuites';

const TEST_CASES_PER_PAGE = 10;
const TEST_CASE_STATUSES = ['active', 'inactive', 'archived'] as const;
const TEST_CASE_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;

const EMPTY_CASES: TestCase[] = [];
const EMPTY_SECTIONS: SectionTreeNode[] = [];

const sanitizeFileName = (value: string): string =>
  value
    .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'test-suite';

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

const getPriorityVariant = (priority?: string | null): BadgeVariant => {
  switch (priority) {
    case 'critical':
      return 'destructive';
    case 'high':
      return 'default';
    case 'medium':
      return 'secondary';
    case 'low':
      return 'outline';
    default:
      return 'secondary';
  }
};

const getStatusVariant = (status?: string | null): BadgeVariant => {
  switch (status) {
    case 'active':
      return 'default';
    case 'inactive':
      return 'secondary';
    case 'archived':
      return 'outline';
    default:
      return 'secondary';
  }
};

interface SectionFormState {
  name: string;
  description: string;
  parent_section_id: string;
}

const emptySectionForm: SectionFormState = {
  name: '',
  description: '',
  parent_section_id: '',
};

const flattenSectionTree = (
  nodes: SectionTreeNode[],
  parentPath = '',
): Array<{ id: number; label: string }> => {
  const out: Array<{ id: number; label: string }> = [];
  nodes.forEach((node) => {
    const label = parentPath ? `${parentPath} / ${node.name}` : node.name;
    out.push({ id: node.id, label });
    if (node.subsections?.length) out.push(...flattenSectionTree(node.subsections, label));
  });
  return out;
};

const collectSectionDescendantIds = (node: SectionTreeNode): Set<number> => {
  const ids = new Set<number>();
  const walk = (n: SectionTreeNode) => {
    ids.add(n.id);
    (n.subsections || []).forEach(walk);
  };
  walk(node);
  return ids;
};

const findSectionInTree = (
  nodes: SectionTreeNode[],
  id: number,
): SectionTreeNode | null => {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findSectionInTree(node.subsections || [], id);
    if (found) return found;
  }
  return null;
};

function UnsectionedNode({
  count,
  isSelected,
  label,
  tooltip,
  onSelect,
}: {
  count: number;
  isSelected: boolean;
  label: string;
  tooltip: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      title={tooltip}
      className={`mt-2 flex w-full items-center gap-2 rounded-md border border-dashed py-2 ps-3 pe-2 text-left transition-colors ${
        isSelected
          ? 'border-amber-400 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30'
          : 'border-border/60 hover:bg-accent/60'
      }`}
    >
      <FolderMinus className="h-4 w-4 text-amber-600" />
      <span className="flex-1 truncate font-medium">{label}</span>
      <Badge variant="secondary" className="text-xs">
        {count}
      </Badge>
    </button>
  );
}

export function TestSuiteDetail() {
  const { projectId, id } = useParams<{ projectId: string; id: string }>();
  return <ProjectSuiteDetail key={`${projectId}/${id}`} projectId={projectId} id={id} />;
}

function ProjectSuiteDetail({ projectId, id }: { projectId?: string; id?: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { toast } = useToast();
  const { t, isRTL } = useTranslation();
  const { formatDate } = useDateFormat();
  const isCurrentPage = useRef(false);
  useLayoutEffect(() => {
    isCurrentPage.current = true;
    return () => { isCurrentPage.current = false; };
  }, []);

  const numericProjectId = useMemo(() => {
    if (!projectId) return null;
    const parsed = Number(projectId);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }, [projectId]);

  // The URL carries the per-project sequence; resolve it to the global suite id.
  const { id: numericSuiteId, loading: suiteIdLoading, error: suiteIdError, retry: retrySuiteId } =
    useResolvedEntityId(projectId, 'test-suites', id);
  const { canWrite, canDelete } = useProjectPermissions(numericProjectId);

  // Runs live in their own module. The API lets a suite create a run while either
  // module is on, but the run page is guarded by `test_runs`, so hide the action
  // when that module is off rather than sending the user to a disabled page.
  const { projects, selectedProject } = useProjectStore();
  const project = projects.find((p) => p.id === numericProjectId)
    ?? (selectedProject?.id === numericProjectId ? selectedProject : null);
  const testRunsEnabled = isFeatureEnabled(project?.features, 'test_runs');
  const testCasesEnabled = isFeatureEnabled(project?.features, 'test_cases');

  // Edit dialog state
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [editForm, setEditForm] = useState<{ name: string; description: string; status: TestSuite['status'] }>(
    { name: '', description: '', status: 'active' },
  );
  const [editError, setEditError] = useState<string | null>(null);
  const [discardTarget, setDiscardTarget] = useState<'suite' | 'section' | null>(null);
  const initialEditForm = useRef(editForm);

  // Action loading flags
  const [isUpdating, setIsUpdating] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isCreatingRun, setIsCreatingRun] = useState(false);
  const [isBulkActionLoading, setIsBulkActionLoading] = useState(false);

  // Delete dialogs
  const [showDeleteSuiteDialog, setShowDeleteSuiteDialog] = useState(false);
  const [bulkDeleteTargets, setBulkDeleteTargets] = useState<number[]>([]);

  // Filters / pagination
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [currentPage, setCurrentPage] = useState(1);

  // Selection
  const [selectedTestCases, setSelectedTestCases] = useState<number[]>([]);
  const selectedIds = useMemo(() => new Set(selectedTestCases), [selectedTestCases]);
  const casesHeading = useRef<HTMLDivElement>(null);

  // Sections (folded in from former SectionManagement page)
  const [expandedSections, setExpandedSections] = useState<Set<number>>(new Set());
  const [isSectionFormOpen, setIsSectionFormOpen] = useState(false);
  const [editingSection, setEditingSection] = useState<SectionTreeNode | null>(null);
  const [sectionForm, setSectionForm] = useState<SectionFormState>(emptySectionForm);
  const initialSectionForm = useRef(sectionForm);
  const [sectionFormErrors, setSectionFormErrors] = useState<
    Partial<Record<keyof SectionFormState, string>>
  >({});
  const [sectionFormError, setSectionFormError] = useState<string | null>(null);
  const [isSavingSection, setIsSavingSection] = useState(false);
  const [deleteSectionTarget, setDeleteSectionTarget] = useState<{
    id: number;
    name: string;
  } | null>(null);
  const [isDeletingSection, setIsDeletingSection] = useState(false);
  const [isMovingSection, setIsMovingSection] = useState(false);

  // URL-driven selection so deep-links keep working after the section page was folded in.
  // 'unsectioned' is a virtual selection that scopes the test-case list to cases without
  // a section_id (the orphans that used to be invisible in the old tree).
  type SectionSelection = number | 'unsectioned' | null;

  const selectedSection: SectionSelection = useMemo(() => {
    const raw = searchParams.get('section');
    if (!raw) return null;
    if (raw === 'unsectioned') return 'unsectioned';
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }, [searchParams]);

  const selectedSectionId = typeof selectedSection === 'number' ? selectedSection : null;
  const isUnsectionedSelected = selectedSection === 'unsectioned';

  const setSelectedSection = useCallback(
    (next: SectionSelection) => {
      const params = new URLSearchParams(searchParams);
      if (next === null) {
        params.delete('section');
      } else {
        params.set('section', String(next));
      }
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // Debounce raw input → committed search query
  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(searchInput), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter, priorityFilter, selectedSectionId, isUnsectionedSelected]);

  const detailEnabled = !suiteIdLoading && !!numericSuiteId && !!numericProjectId;
  const detailQuery = useTestSuiteDetail(numericProjectId, numericSuiteId, detailEnabled);
  const rawSuite = detailQuery.data?.suite;
  const testSuite = useMemo(() => rawSuite && suiteForDisplay(rawSuite), [rawSuite]);
  const testCases = detailQuery.data?.testCases ?? EMPTY_CASES;
  const detailKey = testSuiteDetailKeys.detail(numericProjectId, numericSuiteId);
  const sectionsQuery = useTestSuiteSections(numericProjectId, numericSuiteId, detailEnabled);
  const sections = sectionsQuery.data ?? EMPTY_SECTIONS;
  const refreshProjectData = () => invalidateSuiteProjectData(queryClient, numericProjectId);
  const loading = suiteIdLoading || (detailEnabled && detailQuery.isLoading);
  const loadError = suiteIdError ?? detailQuery.error;
  const status = isAxiosError(loadError) ? loadError.response?.status : undefined;
  const error = !loadError ? null
    : status === 404 ? t('testSuiteNotFound')
    : status === 403 ? t('permissionDeniedViewTestSuite')
    : status === 401 ? t('authenticationRequired')
    : t('failedToLoadTestSuiteDetail');
  const sectionsLoading = sectionsQuery.isFetching;
  const sectionsError = sectionsQuery.isError
    ? t(isAxiosError(sectionsQuery.error) && sectionsQuery.error.response?.status === 403
      ? 'permissionDeniedViewSections' : 'failedToLoadSections')
    : null;

  // Auto-expand the path to the selected section so it's visible on load / deep-link.
  useEffect(() => {
    if (!selectedSectionId || sections.length === 0) return;
    const path: number[] = [];
    const walk = (nodes: SectionTreeNode[], trail: number[]): boolean => {
      for (const node of nodes) {
        if (node.id === selectedSectionId) {
          path.push(...trail);
          return true;
        }
        if (walk(node.subsections || [], [...trail, node.id])) return true;
      }
      return false;
    };
    walk(sections, []);
    if (path.length > 0) {
      setExpandedSections((prev) => {
        const next = new Set(prev);
        path.forEach((id) => next.add(id));
        return next;
      });
    }
  }, [selectedSectionId, sections]);

  const selectedSectionScope = useMemo(() => {
    if (selectedSectionId === null) return null;
    const node = findSectionInTree(sections, selectedSectionId);
    if (!node) return null;
    return { node, ids: collectSectionDescendantIds(node) };
  }, [sections, selectedSectionId]);
  const unresolvedSection = searchParams.has('section') && !isUnsectionedSelected && !selectedSectionScope;

  // Recursive (own + descendants) count per section — for the "(N total)" suffix on
  // non-leaf rows so you can see branch size without expanding every level.
  const totalCountsBySection = useMemo(() => {
    const counts: Record<number, number> = {};
    const compute = (node: SectionTreeNode): number => {
      const own = node.test_case_count || 0;
      const childTotal = (node.subsections || []).reduce(
        (sum, child) => sum + compute(child),
        0,
      );
      counts[node.id] = own + childTotal;
      return counts[node.id];
    };
    sections.forEach(compute);
    return counts;
  }, [sections]);

  // Parent chain to the currently-selected section, for the breadcrumb in the scope chip.
  const selectedBreadcrumb = useMemo(() => {
    if (selectedSectionId === null) return [] as SectionTreeNode[];
    const path: SectionTreeNode[] = [];
    const walk = (nodes: SectionTreeNode[], trail: SectionTreeNode[]): boolean => {
      for (const node of nodes) {
        if (node.id === selectedSectionId) {
          path.push(...trail, node);
          return true;
        }
        if (walk(node.subsections || [], [...trail, node])) return true;
      }
      return false;
    };
    walk(sections, []);
    return path;
  }, [sections, selectedSectionId]);

  // Cases without a section_id — would otherwise be invisible if a user assumes the tree
  // covers everything in the suite.
  const unsectionedCount = useMemo(
    () => testCases.filter((tc) => !tc.section_id).length,
    [testCases],
  );

  // Flat list of all section ids in this suite for expand-all.
  const allSectionIds = useMemo(() => {
    const ids: number[] = [];
    const walk = (nodes: SectionTreeNode[]) => {
      nodes.forEach((n) => {
        if (n.subsections.length > 0) ids.push(n.id);
        walk(n.subsections || []);
      });
    };
    walk(sections);
    return ids;
  }, [sections]);

  // Drop expanded ids for sections that no longer exist (e.g. after a delete or
  // move). Stale ids would otherwise inflate expandedSections.size and wrongly
  // disable "Expand all".
  useEffect(() => {
    setExpandedSections((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(allSectionIds);
      const next = new Set<number>();
      prev.forEach((id) => valid.has(id) && next.add(id));
      return next.size === prev.size ? prev : next;
    });
  }, [allSectionIds]);

  // Cases that a run started from the current view will include. Deliberately
  // ignores search/status filters: selecting a section scopes the run to that
  // section subtree, not to the rows that happen to pass the table filters.
  const runScopedTestCases = useMemo(() => {
    if (unresolvedSection) return EMPTY_CASES;
    if (isUnsectionedSelected) {
      return testCases.filter((tc) => !tc.section_id);
    }
    if (selectedSectionScope) {
      return testCases.filter(
        (tc) => tc.section_id !== undefined && selectedSectionScope.ids.has(tc.section_id),
      );
    }
    return testCases;
  }, [testCases, selectedSectionScope, isUnsectionedSelected, unresolvedSection]);

  const filteredTestCases = useMemo(() => {
    if (unresolvedSection) return EMPTY_CASES;
    let filtered = testCases;
    if (isUnsectionedSelected) {
      filtered = filtered.filter((tc) => !tc.section_id);
    } else if (selectedSectionScope) {
      filtered = filtered.filter(
        (tc) => tc.section_id !== undefined && selectedSectionScope.ids.has(tc.section_id),
      );
    }
    const trimmed = searchQuery.trim().toLowerCase();
    if (trimmed) {
      filtered = filtered.filter(
        (tc) =>
          tc.title.toLowerCase().includes(trimmed) ||
          tc.reference?.toLowerCase().includes(trimmed) ||
          (tc.description && tc.description.toLowerCase().includes(trimmed)) ||
          (tc.preconditions && tc.preconditions.toLowerCase().includes(trimmed)) ||
          (tc.tags || []).some((tag) => tag.name.toLowerCase().includes(trimmed)),
      );
    }
    if (statusFilter !== 'all') {
      filtered = filtered.filter((tc) => tc.status === statusFilter);
    }
    if (priorityFilter !== 'all') {
      filtered = filtered.filter((tc) => tc.priority === priorityFilter);
    }
    return filtered;
  }, [
    testCases,
    searchQuery,
    statusFilter,
    priorityFilter,
    selectedSectionScope,
    isUnsectionedSelected,
    unresolvedSection,
  ]);

  // Keep the selection scoped to what's actually visible. Without this, cases
  // selected in one section/filter stay selected after switching scope — the
  // "selected" bar would count invisible cases and a bulk delete would remove
  // them. Pagination doesn't change the filtered set, so page-to-page
  // selections are preserved.
  useEffect(() => {
    setSelectedTestCases((prev) => {
      if (prev.length === 0) return prev;
      const visible = new Set(filteredTestCases.map((tc) => tc.id));
      const next = prev.filter((id) => visible.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [filteredTestCases]);

  const flat = useMemo(() => flattenSectionTree(sections), [sections]);
  const statusOptions = useMemo(() => [...new Set([...TEST_CASE_STATUSES,
    ...testCases.map((tc) => tc.status).filter(Boolean)])], [testCases]);
  const priorityOptions = useMemo(() => [...new Set([...TEST_CASE_PRIORITIES,
    ...testCases.map((tc) => tc.priority).filter(Boolean)])], [testCases]);
  const parentSectionOptions = useMemo(() => {
    if (!editingSection) return flat;
    const latest = findSectionInTree(sections, editingSection.id);
    if (!latest) return [];
    const blocked = collectSectionDescendantIds(latest);
    return flat.filter((opt) => !blocked.has(opt.id));
  }, [sections, flat, editingSection]);

  const paginationInfo = useMemo(() => {
    const totalPages = Math.max(1, Math.ceil(filteredTestCases.length / TEST_CASES_PER_PAGE));
    const safePage = Math.min(currentPage, totalPages);
    const startIndex = filteredTestCases.length > 0 ? (safePage - 1) * TEST_CASES_PER_PAGE + 1 : 0;
    const endIndex = Math.min(safePage * TEST_CASES_PER_PAGE, filteredTestCases.length);
    return { totalPages, startIndex, endIndex, safePage };
  }, [filteredTestCases, currentPage]);

  const paginatedTestCases = useMemo(() => {
    const start = (paginationInfo.safePage - 1) * TEST_CASES_PER_PAGE;
    return filteredTestCases.slice(start, start + TEST_CASES_PER_PAGE);
  }, [filteredTestCases, paginationInfo.safePage]);

  const handlePageChange = useCallback(
    (page: number) => {
      if (page >= 1 && page <= paginationInfo.totalPages) {
        setCurrentPage(page);
        casesHeading.current?.focus({ preventScroll: true });
        casesHeading.current?.scrollIntoView({ block: 'start' });
      }
    },
    [paginationInfo.totalPages],
  );

  const resetFilters = useCallback(() => {
    setSearchInput('');
    setSearchQuery('');
    setStatusFilter('all');
    setPriorityFilter('all');
    setCurrentPage(1);
    setSelectedTestCases([]);
  }, []);

  const openEditDialog = () => {
    if (!canWrite || !testSuite) return;
    initialEditForm.current = {
      name: testSuite.name,
      description: testSuite.description || '',
      status: testSuite.status,
    };
    setEditForm(initialEditForm.current);
    setEditError(null);
    setIsEditDialogOpen(true);
  };

  const requestEditClose = () => {
    if (isUpdating || discardTarget) return;
    const initial = initialEditForm.current;
    if (editForm.name !== initial.name || editForm.description !== initial.description || editForm.status !== initial.status) {
      setDiscardTarget('suite');
    } else setIsEditDialogOpen(false);
  };

  const handleSaveEdit = async () => {
    if (!canWrite || !testSuite || isUpdating || discardTarget) return;
    const trimmedName = editForm.name.trim();
    if (!trimmedName) {
      setEditError(t('testSuiteNameRequired'));
      return;
    }
    if (Array.from(trimmedName).length > SUITE_NAME_LIMIT) {
      setEditError(t('testSuiteNameLengthError', { max: SUITE_NAME_LIMIT }));
      return;
    }
    const trimmedDescription = editForm.description.trim();
    if (trimmedDescription.length > SUITE_DESCRIPTION_LIMIT) {
      setEditError(t('descriptionLengthError', { max: SUITE_DESCRIPTION_LIMIT }));
      return;
    }

    setIsUpdating(true);
    setEditError(null);
    try {
      const updated = await testSuitesAPI.update(testSuite.id, {
        name: trimmedName,
        description: trimmedDescription || null,
        status: editForm.status,
      });
      await queryClient.cancelQueries({ queryKey: detailKey });
      queryClient.setQueryData<typeof detailQuery.data>(detailKey, (current) => current && { ...current, suite: updated });
      setIsEditDialogOpen(false);
      toast({ title: t('success'), description: t('testSuiteUpdatedSuccessfully') });
      void refreshProjectData();
    } catch (err: unknown) {
      const message = getApiErrorMessage(err, t('failedToUpdateTestSuite'));
      setEditError(message);
      toast({ title: t('error'), description: message, variant: 'destructive' });
    } finally {
      setIsUpdating(false);
    }
  };

  const handleRunTestSuite = async () => {
    if (!canWrite || !testRunsEnabled || !testSuite || !numericProjectId || isCreatingRun) return;
    if (selectedSectionId != null && !selectedSectionScope) {
      toast({ title: t('error'), description: t('sectionUnavailable'), variant: 'destructive' });
      return;
    }
    if (runScopedTestCases.length === 0) {
      toast({
        title: t('noData'),
        description: selectedSectionScope || isUnsectionedSelected
          ? t('noTestCasesInSelection')
          : t('noTestCasesInSuite'),
        variant: 'destructive',
      });
      return;
    }
    setIsCreatingRun(true);
    try {
      const date = formatDate(new Date());
      const nameLength = 255 - Array.from(t('testRunName', { name: '', date })).length;
      const runNameSource = selectedSectionScope
        ? `${testSuite.name} - ${selectedSectionScope.node.name}`
        : testSuite.name;
      const scope: { section_id?: number; unsectioned?: boolean } = {};
      if (selectedSectionScope) scope.section_id = selectedSectionScope.node.id;
      else if (isUnsectionedSelected) scope.unsectioned = true;
      const newTestRun = await testSuitesAPI.createRun(testSuite.id, {
        name: t('testRunName', { name: Array.from(runNameSource).slice(0, nameLength).join('').trimEnd(), date }),
        description: t('automatedTestRunDescription', { name: testSuite.name }),
        ...scope,
      });
      if (isCurrentPage.current) {
        navigate(`/projects/${numericProjectId}/test-runs/${newTestRun.project_seq ?? newTestRun.id}`);
      }
    } catch (err: unknown) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToCreateTestRun')),
        variant: 'destructive',
      });
    } finally {
      setIsCreatingRun(false);
    }
  };

  const handleExportTestSuite = async () => {
    if (!testSuite || !numericProjectId || isExporting) return;
    setIsExporting(true);
    try {
      const result = await importExportAPI.exportTestCases(testSuite.id, 'csv', { projectId: numericProjectId });

      if (!result.total_rows) {
        toast({
          title: t('noData'),
          description: t('noTestCasesToExport'),
          variant: 'destructive',
        });
        return;
      }

      // BOM so Excel correctly detects UTF-8 (e.g. for Persian/Arabic suite content).
      const blob = new Blob(['\uFEFF', result.content], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `test-suite-${sanitizeFileName(testSuite.name)}-${Date.now()}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url));

      toast({
        title: t(result.truncated ? 'warning' : 'success'),
        description: t(result.truncated ? 'exportLimitedToRows' : 'exportedTestCasesSuccessfully', { count: result.total_rows }),
      });
    } catch (err: unknown) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToExportTestSuite')),
        variant: 'destructive',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleConfirmDeleteSuite = async () => {
    if (!canDelete || !testSuite || !numericProjectId || isDeleting || hasCasesOrSections) return;
    setIsDeleting(true);
    try {
      await testSuitesAPI.delete(testSuite.id);
      void refreshProjectData();
      toast({ title: t('success'), description: t('testSuiteDeletedSuccessfullyDetail') });
      setShowDeleteSuiteDialog(false);
      if (isCurrentPage.current) navigate(`/projects/${numericProjectId}/test-suites`, { replace: true });
    } catch (err: unknown) {
      toast({ title: t('error'), description: getApiErrorMessage(err, t('failedToDeleteTestSuiteDetail')), variant: 'destructive' });
      if (isAxiosError(err) && [404, 409].includes(err.response?.status ?? 0)) void refreshProjectData();
    } finally {
      setIsDeleting(false);
    }
  };

  // ─── Section CRUD ────────────────────────────────────────────────────────
  const toggleSectionExpansion = useCallback((id: number) => {
    setExpandedSections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const expandAllSections = useCallback(() => {
    setExpandedSections(new Set(allSectionIds));
  }, [allSectionIds]);

  const collapseAllSections = useCallback(() => {
    setExpandedSections(new Set());
  }, []);

  const openCreateSection = (parent?: SectionTreeNode | null) => {
    setEditingSection(null);
    initialSectionForm.current = {
      ...emptySectionForm,
      parent_section_id: parent ? String(parent.id) : '',
    };
    setSectionForm(initialSectionForm.current);
    setSectionFormErrors({});
    setSectionFormError(null);
    setIsSectionFormOpen(true);
  };

  const openEditSection = (section: SectionTreeNode) => {
    setEditingSection(section);
    initialSectionForm.current = {
      name: section.name,
      description: section.description || '',
      parent_section_id: section.parent_section_id ? String(section.parent_section_id) : '',
    };
    setSectionForm(initialSectionForm.current);
    setSectionFormErrors({});
    setSectionFormError(null);
    setIsSectionFormOpen(true);
  };

  const closeSectionForm = (force = false) => {
    if (!force) {
      if (isSavingSection || discardTarget) return;
      const initial = initialSectionForm.current;
      if (sectionForm.name !== initial.name || sectionForm.description !== initial.description ||
          sectionForm.parent_section_id !== initial.parent_section_id) {
        setDiscardTarget('section');
        return;
      }
    }
    setIsSectionFormOpen(false);
    setEditingSection(null);
    setSectionForm(emptySectionForm);
    setSectionFormErrors({});
    setSectionFormError(null);
  };

  const validateSectionForm = (): boolean => {
    const errors: Partial<Record<keyof SectionFormState, string>> = {};
    const trimmed = sectionForm.name.trim();
    if (!trimmed) errors.name = t('sectionNameRequired');
    else if (trimmed.length > 255) errors.name = t('sectionNameTooLong');
    setSectionFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSaveSection = async () => {
    if (!canWrite || !testSuite || isSavingSection || discardTarget) return;
    if (!validateSectionForm()) return;
    const parentId = sectionForm.parent_section_id ? Number(sectionForm.parent_section_id) : null;
    if (parentId !== null && !parentSectionOptions.some(({ id }) => id === parentId)) {
      setSectionFormError(t('sectionUnavailable'));
      return;
    }
    setIsSavingSection(true);
    setSectionFormError(null);
    try {
      const payload: Record<string, unknown> = {
        name: sectionForm.name.trim(),
        description: sectionForm.description.trim() || null,
        parent_section_id: parentId,
      };
      if (editingSection) {
        await sectionsAPI.update(editingSection.id, payload);
        toast({
          title: t('success'),
          description: t('sectionUpdatedSuccessfully', { name: sectionForm.name.trim() }),
        });
      } else {
        payload.test_suite_id = testSuite.id;
        await sectionsAPI.create(payload);
        toast({
          title: t('success'),
          description: t('sectionCreatedSuccessfully', { name: sectionForm.name.trim() }),
        });
      }
      closeSectionForm(true);
      await refreshProjectData();
    } catch (err: unknown) {
      setSectionFormError(getApiErrorMessage(err, t('failedToSaveSection')));
    } finally {
      setIsSavingSection(false);
    }
  };

  const handleDeleteSection = async () => {
    if (!canDelete || !deleteSectionTarget || isDeletingSection) return;
    setIsDeletingSection(true);
    try {
      await sectionsAPI.delete(deleteSectionTarget.id);
      toast({
        title: t('success'),
        description: t('sectionDeletedSuccessfully', { name: deleteSectionTarget.name }),
      });
      if (isCurrentPage.current && selectedSectionId === deleteSectionTarget.id) {
        setSelectedSection(null);
      }
      setDeleteSectionTarget(null);
      await refreshProjectData();
    } catch (err: unknown) {
      const status = isAxiosError(err) ? err.response?.status : undefined;
      const message = status === 409 ? t('sectionNotEmptyMoveContentFirst')
        : getApiErrorMessage(err, t('failedToDeleteSection'));
      toast({ title: t('error'), description: message, variant: 'destructive' });
      if (status === 404 || status === 409) {
        setDeleteSectionTarget(null);
        void refreshProjectData();
      }
    } finally {
      setIsDeletingSection(false);
    }
  };

  const handleMoveSection = async (sectionId: number, newParentId: number | null) => {
    if (!canWrite || isMovingSection) return;
    setIsMovingSection(true);
    try {
      await sectionsAPI.update(sectionId, { parent_section_id: newParentId });
      await refreshProjectData();
    } catch (err: unknown) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToMoveSection')),
        variant: 'destructive',
      });
    } finally {
      setIsMovingSection(false);
    }
  };

  const handleInvalidMove = useCallback(
    (message: string) => {
      toast({ title: t('warning'), description: message, variant: 'destructive' });
    },
    [toast, t],
  );

  const toggleTestCaseSelection = (testCaseId: number) => {
    setSelectedTestCases((prev) =>
      prev.includes(testCaseId) ? prev.filter((tcId) => tcId !== testCaseId) : [...prev, testCaseId],
    );
  };

  const selectAllFiltered = () => {
    setSelectedTestCases(filteredTestCases.map((tc) => tc.id));
  };

  const deselectAll = () => setSelectedTestCases([]);

  const handleConfirmBulkDelete = async () => {
    if (!canDelete || !testSuite || isBulkActionLoading || !bulkDeleteTargets.length) return;
    setIsBulkActionLoading(true);
    const visibleIds = new Set(filteredTestCases.map((testCase) => testCase.id));
    const targets = bulkDeleteTargets.filter((id) => visibleIds.has(id));
    // Sequential so a partial failure leaves the UI in a consistent state and a
    // large selection can't fire thousands of DELETEs at the database at once.
    const successIds: number[] = [];
    for (const tcId of targets) {
      try {
        await testCasesAPI.delete(tcId, testSuite.id);
        successIds.push(tcId);
      } catch {
        // Keep deleting the rest; the summary below reports the failures.
      }
    }
    const failureCount = bulkDeleteTargets.length - successIds.length;

    if (successIds.length > 0) {
      const deletedIds = new Set(successIds);
      await queryClient.cancelQueries({ queryKey: detailKey });
      queryClient.setQueryData<typeof detailQuery.data>(detailKey, (current) => {
        if (!current) return current;
        const remaining = current.testCases.filter((testCase) => !deletedIds.has(testCase.id));
        return { testCases: remaining, suite: { ...current.suite, test_case_count: remaining.length } };
      });
      setSelectedTestCases((previous) => previous.filter((id) => !deletedIds.has(id)));
    }
    void refreshProjectData();

    if (failureCount === 0) {
      toast({
        title: t('success'),
        description: t('testCasesDeletedSuccessfully', { count: successIds.length }),
      });
    } else if (successIds.length === 0) {
      toast({
        title: t('error'),
        description: t('failedToDeleteTestCases'),
        variant: 'destructive',
      });
    } else {
      toast({
        title: t('error'),
        description: t('testCasesBulkDeletePartial', {
          success: successIds.length,
          failed: failureCount,
        }),
        variant: 'destructive',
      });
    }

    setIsBulkActionLoading(false);
    setBulkDeleteTargets([]);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <TestTube className="mx-auto h-8 w-8 animate-spin text-blue-500" />
          <h3 className="mt-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
            {t('loadingTestSuiteDetail')}
          </h3>
        </div>
      </div>
    );
  }

  if (!testSuite || (error && (status === 401 || status === 403 || status === 404))) {
    return (
      <div className="flex items-center justify-center py-12" dir={isRTL ? 'rtl' : 'ltr'}>
        <div className="text-center">
          <TestTube className="mx-auto h-12 w-12 text-gray-400" />
          <h3 className="mt-2 text-sm font-semibold text-gray-900 dark:text-gray-100">{error || t('testSuiteNotFound')}</h3>
          {!error && <p className="mt-1 text-sm text-gray-500">{t('testSuiteNotFoundDescription')}</p>}
          {loadError != null && (
            <Button variant="outline" className="me-2 mt-4" disabled={detailQuery.isFetching}
              onClick={() => suiteIdError ? retrySuiteId() : void detailQuery.refetch()}>
              {t('retry')}
            </Button>
          )}
          <Button className="mt-4" onClick={() => navigate(numericProjectId ? `/projects/${numericProjectId}/test-suites` : '/projects')}>
            <ArrowLeft className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
            {t('backToTestSuites')}
          </Button>
        </div>
      </div>
    );
  }

  const hasActiveFilters =
    !!searchInput || searchQuery !== '' || statusFilter !== 'all' || priorityFilter !== 'all';

  const caseCount = Math.max(testCases.length, testSuite.test_case_count ?? 0);
  const sectionCount = Math.max(testSuite.section_count ?? 0, flat.length);
  const hasCasesOrSections = caseCount > 0 || sectionCount > 0;

  return (
    <div className="space-y-6" dir={isRTL ? 'rtl' : 'ltr'}>
      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {error}
            <Button variant="outline" size="sm" disabled={detailQuery.isFetching} onClick={() => void detailQuery.refetch()}>
              {t('retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <Button variant="outline" size="sm" onClick={() => navigate(`/projects/${numericProjectId}/test-suites`)}>
            <ArrowLeft className={`h-4 w-4 ${isRTL ? 'ml-2 rotate-180' : 'mr-2'}`} />
            {t('back')}
          </Button>
          <div className="min-w-0">
            <h1 className="wrap-anywhere text-3xl font-bold">{testSuite.name}</h1>
            <p className="text-gray-600 dark:text-gray-400">{t('testSuiteDetails')}</p>
          </div>
        </div>
        <Badge variant={testSuite.status === 'active' ? 'default' : 'secondary'}>{t(testSuite.status)}</Badge>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('basicInformation') || 'Information'}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label className="text-sm font-medium text-gray-500">{t('description')}</Label>
              <p className="mt-1 break-words">{testSuite.description || t('noDescriptionProvided')}</p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-sm font-medium text-gray-500">{t('statusLabel')}</Label>
                <p className="mt-1 capitalize">{t(testSuite.status)}</p>
              </div>
              <div>
                <Label className="text-sm font-medium text-gray-500">{t('testCases')}</Label>
                <p className="mt-1">{testSuite.test_case_count ?? testCases.length}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-500">
              <div className="flex items-center">
                <Calendar className={`h-4 w-4 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                {t('createdLabel')} {formatDate(testSuite.created_at)}
              </div>
              {testSuite.updated_at && (
                <div className="flex items-center">
                  <User className={`h-4 w-4 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                  {t('updatedLabel')} {formatDate(testSuite.updated_at)}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('actionsLabel') || 'Actions'}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {canWrite && (
            <Button className="w-full" variant="default" onClick={openEditDialog} disabled={isUpdating}>
              {isUpdating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              <Edit className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t('editTestSuite')}
            </Button>
            )}
            {canWrite && testRunsEnabled && (
            <Button
              className="w-full"
              variant="outline"
              onClick={handleRunTestSuite}
              disabled={isCreatingRun || runScopedTestCases.length === 0}
              title={runScopedTestCases.length === 0
                ? t(selectedSectionScope || isUnsectionedSelected
                  ? 'noTestCasesInSelection'
                  : 'noTestCasesInSuite')
                : undefined}
            >
              {isCreatingRun && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              <Play className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t(selectedSectionScope
                ? 'runTestSuiteSection'
                : isUnsectionedSelected
                  ? 'runTestSuiteUnsectioned'
                  : 'runTestSuite')}
            </Button>
            )}
            <Button className="w-full" variant="outline" onClick={handleExportTestSuite} disabled={isExporting}>
              {isExporting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              <Download className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t('exportTestSuite')}
            </Button>
            {canDelete && (
            <Button
              className="w-full"
              variant="destructive"
              onClick={() => setShowDeleteSuiteDialog(true)}
              disabled={isDeleting}
            >
              {isDeleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t('deleteTestSuite')}
            </Button>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-center gap-2">
            <FolderTree className="h-5 w-5 text-blue-600" />
            <CardTitle>{t('sections')}</CardTitle>
            {sectionsLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </div>
          <div className={`flex flex-wrap items-center gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
            {allSectionIds.length > 0 && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={expandAllSections}
                  disabled={expandedSections.size >= allSectionIds.length}
                  title={t('expandAll')}
                >
                  <ChevronsDown className={`h-4 w-4 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                  <span className="hidden sm:inline">{t('expandAll')}</span>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={collapseAllSections}
                  disabled={expandedSections.size === 0}
                  title={t('collapseAll')}
                >
                  <ChevronsUp className={`h-4 w-4 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                  <span className="hidden sm:inline">{t('collapseAll')}</span>
                </Button>
              </>
            )}
            {canWrite && (
            <Button size="sm" disabled={isMovingSection} onClick={() => openCreateSection()}>
              <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t('newSection')}
            </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {sectionsError && (
            <Alert variant="destructive" className="mb-3">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="flex flex-wrap items-center gap-3">
                {sectionsError}
                <Button variant="outline" size="sm" disabled={sectionsLoading} onClick={() => void sectionsQuery.refetch()}>
                  {t('retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {unresolvedSection && (
            <div className="mb-3 flex flex-wrap items-center gap-3 text-sm" role="status">
              <span>{sectionsLoading && !sectionsQuery.data ? t('loading') : t('sectionUnavailable')}</span>
              <Button variant="outline" size="sm" onClick={() => setSelectedSection(null)}>
                {t('clearSelection')}
              </Button>
            </div>
          )}
          {selectedSectionScope && (
            <div className="mb-3 flex flex-col gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm dark:border-blue-800 dark:bg-blue-950/40">
              {selectedBreadcrumb.length > 1 && (
                <nav
                  aria-label={t('sectionBreadcrumb')}
                  className="flex flex-wrap items-center gap-1 text-xs text-blue-900/80 dark:text-blue-100/80"
                >
                  {selectedBreadcrumb.map((node, idx) => {
                    const isLast = idx === selectedBreadcrumb.length - 1;
                    return (
                      <span key={node.id} className="flex items-center gap-1">
                        {isLast ? (
                          <span className="font-medium">{node.name}</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setSelectedSection(node.id)}
                            className="hover:underline"
                          >
                            {node.name}
                          </button>
                        )}
                        {!isLast && <ChevronRight className="h-3 w-3 opacity-60 rtl:rotate-180" />}
                      </span>
                    );
                  })}
                </nav>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2 truncate">
                  <Folder className="h-4 w-4 shrink-0 text-blue-600" />
                  <span className="truncate font-medium">
                    {t('scopedToSection', { name: selectedSectionScope.node.name })}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedSection(null)}
                  className="h-7 px-2 text-xs"
                >
                  <X className={`h-3.5 w-3.5 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                  {t('clearSelection')}
                </Button>
              </div>
              {selectedSectionScope.node.description && (
                <p className="text-xs text-blue-900/80 dark:text-blue-100/80">
                  {selectedSectionScope.node.description}
                </p>
              )}
            </div>
          )}
          {isUnsectionedSelected && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm dark:border-amber-800 dark:bg-amber-950/40">
              <span className="flex min-w-0 items-center gap-2 truncate">
                <FolderMinus className="h-4 w-4 shrink-0 text-amber-600" />
                <span className="truncate font-medium">{t('scopedToUnsectioned')}</span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSelectedSection(null)}
                className="h-7 px-2 text-xs"
              >
                <X className={`h-3.5 w-3.5 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                {t('clearSelection')}
              </Button>
            </div>
          )}
          {sectionsQuery.data && <SectionTree
            suiteId={numericSuiteId}
            sections={sections}
            selectedId={selectedSectionId}
            expanded={expandedSections}
            emptyLabel={t('noSectionsYetForSuite')}
            rootDropHint={t('dropHereToMoveToRoot')}
            invalidMoveMessage={t('sectionCannotMoveBetweenSuites')}
            cycleMoveMessage={t('sectionCannotMoveIntoDescendant')}
            totalCounts={totalCountsBySection}
            onToggle={toggleSectionExpansion}
            onSelect={setSelectedSection}
            onEdit={openEditSection}
            onDelete={canDelete && !isMovingSection ? (section) =>
              setDeleteSectionTarget({ id: section.id, name: section.name }) : undefined}
            onAddChild={(section) => openCreateSection(section)}
            onMove={handleMoveSection}
            onInvalidMove={handleInvalidMove}
            readOnly={!canWrite || isMovingSection}
            extraNodes={
              unsectionedCount > 0 ? (
                <UnsectionedNode
                  count={unsectionedCount}
                  isSelected={isUnsectionedSelected}
                  label={t('unsectioned')}
                  tooltip={t('unsectionedTooltip')}
                  onSelect={() =>
                    setSelectedSection(isUnsectionedSelected ? null : 'unsectioned')
                  }
                />
              ) : null
            }
          />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader ref={casesHeading} tabIndex={-1} className="scroll-mt-20">
          <CardTitle>{t('testCasesCount', { count: filteredTestCases.length })}</CardTitle>
          <div className="mt-4 flex flex-col gap-3">
            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1">
                <Search
                  className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400 ${isRTL ? 'right-3' : 'left-3'}`}
                />
                <Input
                  value={searchInput}
                  type="search"
                  aria-label={t('searchTestCasesPlaceholder')}
                  placeholder={t('searchTestCasesPlaceholder')}
                  onChange={(e) => setSearchInput(e.target.value)}
                  className={isRTL ? 'pr-10' : 'pl-10'}
                />
              </div>
              <Select dir={isRTL ? 'rtl' : 'ltr'} value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger aria-label={t('statusLabel')} className="w-full sm:w-32">
                  <SelectValue placeholder={t('statusLabel')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('allStatus')}</SelectItem>
                  {statusOptions.map((s) => (
                    <SelectItem key={s} value={s}>
                      {t(s)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select dir={isRTL ? 'rtl' : 'ltr'} value={priorityFilter} onValueChange={setPriorityFilter}>
                <SelectTrigger aria-label={t('priority')} className="w-full sm:w-32">
                  <SelectValue placeholder={t('priority')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('allPriority')}</SelectItem>
                  {priorityOptions.map((p) => (
                    <SelectItem key={p} value={p}>
                      {t(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {canDelete && <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={selectAllFiltered}
                  disabled={filteredTestCases.length === 0 || searchInput !== searchQuery || isBulkActionLoading}
                >
                  <CheckSquare className={`h-4 w-4 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                  {t('selectAllCount', { count: filteredTestCases.length })}
                </Button>
                <Button variant="outline" size="sm" onClick={deselectAll} disabled={selectedTestCases.length === 0}>
                  <Square className={`h-4 w-4 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                  {t('deselectAll')}
                </Button>
                {selectedTestCases.length > 0 && (
                  <>
                    <span className="text-sm text-gray-600 dark:text-gray-400">
                      {t('selectedCount', { count: selectedTestCases.length })}
                    </span>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => setBulkDeleteTargets(selectedTestCases)}
                      disabled={isBulkActionLoading || searchInput !== searchQuery}
                    >
                      {isBulkActionLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                      {t('deleteSelected')}
                    </Button>
                  </>
                )}
              </div>
            </div>}

            <div className="flex items-center justify-between text-sm text-gray-600 dark:text-gray-400">
              <div>
                {filteredTestCases.length > 0 ? (
                  paginationInfo.totalPages > 1 ? (
                    <span>
                      {t('showingTestCasesRange', {
                        start: paginationInfo.startIndex,
                        end: paginationInfo.endIndex,
                        total: filteredTestCases.length,
                      })}
                    </span>
                  ) : (
                    <span>{t('testCasesCountSimple', { count: filteredTestCases.length })}</span>
                  )
                ) : (
                  <span>{t('noTestCasesFound')}</span>
                )}
                {filteredTestCases.length !== testCases.length && filteredTestCases.length > 0 && (
                  <span className="ml-2">{t('filteredFromTotal', { total: testCases.length })}</span>
                )}
              </div>
              {hasActiveFilters && (
                <Button variant="ghost" size="sm" onClick={resetFilters} className="text-xs">
                  {t('clearFilters')}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {unresolvedSection ? null : filteredTestCases.length === 0 ? (
            <div className="py-8 text-center">
              <TestTube className="mx-auto h-12 w-12 text-gray-400" />
              <h3 className="mt-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
                {testCases.length === 0 ? t('noTestCases') : t('noMatchingTestCases')}
              </h3>
              <p className="mt-1 text-sm text-gray-500">
                {testCases.length === 0 ? t('noTestCasesInSuite') : t('tryAdjustingSearchFilters')}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {paginatedTestCases.map((testCase) => (
                <div
                  key={testCase.id}
                  className="rounded-lg border p-4 transition-colors hover:bg-gray-50 dark:hover:bg-gray-800"
                >
                  <div className="flex flex-col items-start justify-between gap-3 sm:flex-row">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      {canDelete && <Checkbox
                        aria-label={testCase.title}
                        checked={selectedIds.has(testCase.id)}
                        onCheckedChange={() => toggleTestCaseSelection(testCase.id)}
                        className="mt-1 shrink-0"
                      />}
                      <div className="min-w-0 flex-1">
                        <div className="mb-2 flex items-center gap-3">
                          <FileText className="h-4 w-4 shrink-0 text-gray-400" />
                          <h4 className="wrap-anywhere font-medium text-gray-900 dark:text-white">{testCase.title}</h4>
                        </div>
                        {testCase.description && (
                          <p className="mb-3 line-clamp-2 text-sm text-gray-600 dark:text-gray-400">
                            {testCase.description}
                          </p>
                        )}
                        {testCase.preconditions && (
                          <div className="mb-2 line-clamp-1 text-xs text-gray-500 dark:text-gray-500">
                            <span className="font-medium">{t('preconditions')}</span> {testCase.preconditions}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={getStatusVariant(testCase.status)} className="text-xs">
                            {t(testCase.status)}
                          </Badge>
                          <Badge variant={getPriorityVariant(testCase.priority)} className="text-xs">
                            {t(testCase.priority)}
                          </Badge>
                          {(testCase.tags || []).map((tag) => (
                            <TagBadge key={tag.id} tag={tag} />
                          ))}
                        </div>
                      </div>
                    </div>

                    {testCasesEnabled && <div className="flex shrink-0 items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigate(`/projects/${numericProjectId}/test-cases/${testCase.project_seq ?? testCase.id}`)}
                      >
                        {t('viewDetails')}
                      </Button>
                    </div>}
                  </div>
                </div>
              ))}

              {paginationInfo.totalPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                  <div className="text-sm text-gray-600 dark:text-gray-400">
                    {t('showingTestCasesRange', {
                      start: paginationInfo.startIndex,
                      end: paginationInfo.endIndex,
                      total: filteredTestCases.length,
                    })}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handlePageChange(paginationInfo.safePage - 1)}
                      disabled={paginationInfo.safePage === 1}
                      className="h-8 w-8 p-0"
                      aria-label={t('previousPage')}
                    >
                      <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
                    </Button>
                    <div className="hidden items-center gap-1 sm:flex">
                      {Array.from({ length: Math.min(5, paginationInfo.totalPages) }, (_, i) => {
                        let pageNum: number;
                        if (paginationInfo.totalPages <= 5) {
                          pageNum = i + 1;
                        } else if (paginationInfo.safePage <= 3) {
                          pageNum = i + 1;
                        } else if (paginationInfo.safePage >= paginationInfo.totalPages - 2) {
                          pageNum = paginationInfo.totalPages - 4 + i;
                        } else {
                          pageNum = paginationInfo.safePage - 2 + i;
                        }
                        return (
                          <Button
                            key={pageNum}
                            variant={paginationInfo.safePage === pageNum ? 'default' : 'outline'}
                            size="sm"
                            onClick={() => handlePageChange(pageNum)}
                            aria-current={paginationInfo.safePage === pageNum ? 'page' : undefined}
                            className="h-8 w-8 p-0 text-xs"
                          >
                            {pageNum}
                          </Button>
                        );
                      })}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handlePageChange(paginationInfo.safePage + 1)}
                      disabled={paginationInfo.safePage === paginationInfo.totalPages}
                      className="h-8 w-8 p-0"
                      aria-label={t('nextPage')}
                    >
                      <ChevronRight className="h-4 w-4 rtl:rotate-180" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Edit dialog */}
      <SuiteDiscardDialog open={discardTarget !== null} onDecision={(discard) => {
        if (discard && discardTarget === 'suite') setIsEditDialogOpen(false);
        if (discard && discardTarget === 'section') closeSectionForm(true);
        setDiscardTarget(null);
      }} />
      <Dialog open={isEditDialogOpen} onOpenChange={(open) => { if (!open) requestEditClose(); }}>
        <DialogContent
          isRTL={isRTL}
          className="sm:max-w-[460px]"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat && !e.nativeEvent.isComposing && editForm.name.trim() && !isUpdating) {
              e.preventDefault();
              void handleSaveEdit();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('editTestSuite')}</DialogTitle>
            <DialogDescription>{t('makeChangesToTestSuite')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="suite-name">
                {t('nameLabel')} <span className="text-red-500">*</span>
              </Label>
              <Input
                id="suite-name"
                required
                disabled={isUpdating}
                value={editForm.name}
                onChange={(e) => setEditForm((prev) => ({ ...prev, name: e.target.value }))}
                placeholder={t('enterTestSuiteName')}
                maxLength={SUITE_NAME_LIMIT}
                autoComplete="off"
              />
              <p className="text-end text-xs text-muted-foreground">{editForm.name.length}/{SUITE_NAME_LIMIT}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="suite-description">{t('description')}</Label>
              <Textarea
                id="suite-description"
                disabled={isUpdating}
                value={editForm.description}
                onChange={(e) => setEditForm((prev) => ({ ...prev, description: e.target.value }))}
                placeholder={t('enterTestSuiteDescription')}
                rows={4}
                maxLength={SUITE_DESCRIPTION_LIMIT}
              />
              <p className="text-end text-xs text-muted-foreground">{editForm.description.length}/{SUITE_DESCRIPTION_LIMIT}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="suite-status">{t('statusLabel')}</Label>
              <Select
                dir={isRTL ? 'rtl' : 'ltr'}
                disabled={isUpdating}
                value={editForm.status}
                onValueChange={(value) =>
                  setEditForm((prev) => ({ ...prev, status: value as TestSuite['status'] }))
                }
              >
                <SelectTrigger id="suite-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SUITE_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {t(s)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {editError && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{editError}</AlertDescription>
              </Alert>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={requestEditClose} disabled={isUpdating}>
              {t('cancel')}
            </Button>
            <Button onClick={handleSaveEdit} disabled={!canWrite || !editForm.name.trim() || isUpdating}>
              {isUpdating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t('saveChanges')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete suite confirmation */}
      <Dialog
        open={showDeleteSuiteDialog}
        onOpenChange={(open) => (isDeleting ? null : setShowDeleteSuiteDialog(open))}
      >
        <DialogContent isRTL={isRTL} className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600 dark:text-red-400">
              <AlertTriangle className="h-5 w-5" />
              {t('deleteTestSuite')}
            </DialogTitle>
            <DialogDescription className="pt-1">
              {caseCount > 0
                ? t('deleteSuiteNotEmptyWarning', { count: caseCount })
                : hasCasesOrSections
                ? t('deleteSuiteHasSectionsWarning', { count: sectionCount })
                : t('areYouSureToDeleteSuite', { name: testSuite.name })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDeleteSuiteDialog(false)} disabled={isDeleting}>
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={handleConfirmDeleteSuite}
              disabled={isDeleting || hasCasesOrSections}
            >
              {isDeleting ? (
                <>
                  <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />
                  {t('deleting')}
                </>
              ) : (
                <>
                  <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                  {t('delete')}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Section create/edit dialog */}
      <Dialog
        open={isSectionFormOpen}
        onOpenChange={(open) => {
          if (!open) closeSectionForm();
        }}
      >
        <DialogContent
          isRTL={isRTL}
          className="sm:max-w-[520px]"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat && !e.nativeEvent.isComposing && sectionForm.name.trim() && !isSavingSection) {
              e.preventDefault();
              void handleSaveSection();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {editingSection ? t('editSection') : t('createNewSection')}
            </DialogTitle>
            <DialogDescription>
              {editingSection ? t('editSectionDescription') : t('createSectionDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="section-name">
                {t('sectionNameLabel')} <span className="text-red-500">*</span>
              </Label>
              <Input
                id="section-name"
                required
                aria-invalid={!!sectionFormErrors.name}
                disabled={isSavingSection}
                value={sectionForm.name}
                maxLength={255}
                placeholder={t('enterSectionName')}
                onChange={(e) => {
                  setSectionForm((p) => ({ ...p, name: e.target.value }));
                  if (sectionFormErrors.name)
                    setSectionFormErrors((p) => ({ ...p, name: undefined }));
                }}
                className={sectionFormErrors.name ? 'border-red-400 focus-visible:ring-red-300' : ''}
              />
              {sectionFormErrors.name && (
                <p className="text-xs text-red-500">{sectionFormErrors.name}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="section-desc">{t('description')}</Label>
              <Textarea
                id="section-desc"
                value={sectionForm.description}
                disabled={isSavingSection}
                placeholder={t('enterSectionDescription')}
                rows={3}
                onChange={(e) =>
                  setSectionForm((p) => ({ ...p, description: e.target.value }))
                }
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="section-parent">{t('parentSectionOptional')}</Label>
              <Select
                dir={isRTL ? 'rtl' : 'ltr'}
                disabled={isSavingSection}
                value={sectionForm.parent_section_id || 'root'}
                onValueChange={(value) =>
                  setSectionForm((p) => ({
                    ...p,
                    parent_section_id: value === 'root' ? '' : value,
                  }))
                }
              >
                <SelectTrigger id="section-parent">
                  <SelectValue placeholder={t('rootLevel')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="root">{t('rootLevel')}</SelectItem>
                  {parentSectionOptions.map((opt) => (
                    <SelectItem key={opt.id} value={String(opt.id)}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {editingSection && (
                <p className="text-xs text-muted-foreground">
                  {t('descendantsHiddenToPreventCycle')}
                </p>
              )}
            </div>

            {sectionFormError && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{sectionFormError}</AlertDescription>
              </Alert>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => closeSectionForm()}
              disabled={isSavingSection}
            >
              {t('cancel')}
            </Button>
            <Button
              onClick={handleSaveSection}
              disabled={!canWrite || isSavingSection || !sectionForm.name.trim()}
            >
              {isSavingSection && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {editingSection ? t('saveChanges') : t('createSection')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Section delete confirmation */}
      <Dialog
        open={!!deleteSectionTarget}
        onOpenChange={(open) => {
          if (!open && !isDeletingSection) setDeleteSectionTarget(null);
        }}
      >
        <DialogContent isRTL={isRTL} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-5 w-5" />
              {t('deleteSection')}
            </DialogTitle>
            <DialogDescription className="pt-1">
              {t('areYouSureToDeleteSection', { name: deleteSectionTarget?.name || '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteSectionTarget(null)}
              disabled={isDeletingSection}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={handleDeleteSection}
              disabled={isDeletingSection}
            >
              {isDeletingSection ? (
                <>
                  <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />
                  {t('deleting')}
                </>
              ) : (
                <>
                  <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                  {t('delete')}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk-delete test cases confirmation */}
      <Dialog
        open={bulkDeleteTargets.length > 0}
        onOpenChange={(open) => { if (!open && !isBulkActionLoading) setBulkDeleteTargets([]); }}
      >
        <DialogContent isRTL={isRTL} className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600 dark:text-red-400">
              <AlertTriangle className="h-5 w-5" />
              {t('deleteSelected')}
            </DialogTitle>
            <DialogDescription className="pt-1">
              {t('areYouSureToDeleteTestCases', { count: bulkDeleteTargets.length })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDeleteTargets([])} disabled={isBulkActionLoading}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={handleConfirmBulkDelete} disabled={isBulkActionLoading}>
              {isBulkActionLoading ? (
                <>
                  <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />
                  {t('deleting')}
                </>
              ) : (
                <>
                  <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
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
