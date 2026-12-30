import { lazy, Suspense, useState, useRef, useMemo, useEffect, useCallback } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { aiManagerAPI, api, getApiErrorMessage, testCasesAPI, testSuitesAPI, sectionsAPI, importExportAPI, userPreferencesAPI, requirementsAPI, testRunsAPI, sharedStepsAPI } from '@/lib/api';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DndContext,
  pointerWithin,
  rectIntersection,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
  useDroppable,
  useDndContext,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import {
  Plus,
  Search,
  Filter,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Edit,
  Play,
  History,
  Trash2,
  FileText,
  FolderPlus,
  ArrowUp,
  ArrowDown,
  Clock,
  User,
  Folder,
  Download,
  Upload,
  RefreshCw,
  Check,
  X,
  Layers,
  TrendingUp,
  AlertTriangle,
  Wand2,
  Loader2,
  Tag,
  Link2,
  SlidersHorizontal,
  Sparkles,
  ListChecks,
  Info,
} from 'lucide-react';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import type { SectionTreeNode } from '@/components/SectionTree';
import { normalizeRole, USER_ROLES } from '@/utils/roles';
import type { ContentEditorProps } from '@/components/ui/content-editor';
import { ReferenceField } from '@/components/ui/reference-field';
import { customFieldsAPI, parseCustomFieldOptions } from '@/lib/api';
import { getCustomFieldValidationError as validateCustomFieldValueShared, parseMultiSelectValues, formatMultiSelectValues } from '@/lib/customFieldValidation';
import { testCasesPageKeys, useProjectTestCases } from '@/hooks/queries/testCasesPage';
import { CustomFieldDefinition, Requirement, SharedStep, TestCase } from '@/types';
import { Section } from '@/types/testCases';
import { getStepError } from '@/utils/testCaseSteps';
import { invalidateSuiteProjectData } from '@/hooks/queries/testSuites';
import { SortableTestCaseRow } from '@/components/TestCases/SortableTestCaseRow';
import { TagChipInput } from '@/components/TestCases/TagChipInput';
import { TestCaseSearchBar, SearchSuggestionGroup } from '@/components/TestCases/TestCaseSearchBar';
import { parseSearchQuery, quoteSearchValue, testCaseMatchesQuery } from '@/components/TestCases/searchQuery';
import { SavedFilters } from '@/components/SavedFilters';
import { BulkEditTestCasesDialog } from '@/components/BulkEditTestCasesDialog';

const CUSTOM_FIELD_FILTER_ALL = 'all';
const CUSTOM_FIELD_FILTER_ANY_VALUE = '__any__';
const CUSTOM_FIELD_FILTER_NO_VALUE = '__none__';
const SUITE_SELECTION_PREFIX = 'suite:';
const UNSECTIONED_SELECTION_SUFFIX = ':unsectioned';

type SuiteSummary = {
  id: number;
  project_seq?: number | null;
  name: string;
  description?: string | null;
};

const getSuiteSelectionValue = (suiteId: number) => `${SUITE_SELECTION_PREFIX}${suiteId}`;
const getUnsectionedSelectionValue = (suiteId: number) => `${SUITE_SELECTION_PREFIX}${suiteId}${UNSECTIONED_SELECTION_SUFFIX}`;
const isSuiteSelectionValue = (value: string) => value.startsWith(SUITE_SELECTION_PREFIX);
const isUnsectionedSelectionValue = (value: string) => value.endsWith(UNSECTIONED_SELECTION_SUFFIX);
const getSuiteIdFromSelectionValue = (value: string): number | null => {
  if (!isSuiteSelectionValue(value)) return null;
  const rawSuiteId = value
    .replace(SUITE_SELECTION_PREFIX, '')
    .replace(UNSECTIONED_SELECTION_SUFFIX, '');
  const suiteId = Number(rawSuiteId);
  return Number.isInteger(suiteId) && suiteId > 0 ? suiteId : null;
};

type AIAssistantAction = 'suggest_steps' | 'improve_expected_result' | 'add_negative_cases' | 'convert_to_gherkin' | 'split_broad_case';
type CaseSortField = 'id' | 'title' | 'created_at' | 'order_index';
const EMPTY_TEST_CASES: TestCase[] = [];
const EMPTY_CUSTOM_FIELDS: CustomFieldDefinition[] = [];
const LazyContentEditor = lazy(() => import('@/components/ui/content-editor').then(({ ContentEditor }) => ({ default: ContentEditor })));
const ImportPreview = lazy(() => import('@/components/ImportPreview').then(({ ImportPreview }) => ({ default: ImportPreview })));

function ContentEditor(props: ContentEditorProps) {
  const { t } = useTranslation();
  return (
    <Suspense fallback={<div role="status" className="animate-pulse rounded-md border bg-muted p-3" style={{ minHeight: props.minHeight }}>{t('loading')}</div>}>
      <LazyContentEditor {...props} />
    </Suspense>
  );
}

function compareTestCases(left: TestCase, right: TestCase, field: CaseSortField): number {
  let order: number;
  switch (field) {
    case 'id':
      order = (left.project_seq ?? left.id) - (right.project_seq ?? right.id);
      break;
    case 'order_index':
      order = (left.order_index ?? 0) - (right.order_index ?? 0);
      break;
    default: {
      const leftValue = left[field];
      const rightValue = right[field];
      order = leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    }
  }
  return order || left.id - right.id;
}

export function TestCases() {
  const { t, isRTL } = useTranslation();
  const { formatDateTime } = useDateFormat();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { projectId } = useParams<{ projectId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSectionId = searchParams.get('section');
  const createFromQuery = searchParams.get('create') === '1';
  const manualOrder = searchParams.get('sort') === 'manual';
  const { toast } = useToast();
  const currentProjectId = useMemo(() => {
    const parsedProjectId = Number(projectId);
    return projectId && Number.isInteger(parsedProjectId) && parsedProjectId > 0 ? parsedProjectId : null;
  }, [projectId]);
  const { canWrite, canDelete, user } = useProjectPermissions(currentProjectId);
  const role = normalizeRole(user?.role);
  const canViewRevisions = role === USER_ROLES.ADMIN || role === USER_ROLES.MANAGER;

  // Helper function to generate correct test case detail URL
  const getTestCaseDetailUrl = (testCaseId: number) => {
    if (projectId) {
      return `/projects/${projectId}/test-cases/${testCaseId}`;
    }
    return `/test-cases/${testCaseId}`;
  };

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  // Pending destructive actions. Deleting a test case (or a whole selection, or a
  // section) is irreversible, so nothing is sent until the user confirms.
  const [testCaseToDelete, setTestCaseToDelete] = useState<TestCase | null>(null);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [sectionToDelete, setSectionToDelete] = useState<{ id: string; name: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const createInProgress = useRef(false);
  const initialCreatePriority = useRef('');

  // Consolidated form state
  const [testCaseForm, setTestCaseForm] = useState<{
    title: string;
    description: string;
    reference: string;
    tags: string[];
    test_type: string;
    priority: string; // Will be constrained by API options
    preconditions: string;
    steps: string;
    expected_result: string;
    is_multistep: boolean;
  }>({
    title: '',
    description: '',
    reference: '',
    tags: [],
    test_type: '',
    priority: '', // Will be set from database default
    preconditions: '',
    steps: '',
    expected_result: '',
    is_multistep: false
  });

  // Multistep test case steps state
  const [testSteps, setTestSteps] = useState<Array<{
    step_number: number;
    action: string;
    expected_result: string;
    step_type: string;
  }>>([]);
  const [aiAssistantLoading, setAiAssistantLoading] = useState(false);
  const [aiAssistantAction, setAiAssistantAction] = useState<AIAssistantAction>('suggest_steps');
  const [aiAssistantResult, setAiAssistantResult] = useState<any>(null);
  const [aiAssistantDialogOpen, setAiAssistantDialogOpen] = useState(false);
  const aiDraftRequest = useRef(0);
  const [customFieldValues, setCustomFieldValues] = useState<Record<number, string>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const testTypeRef = useRef<HTMLButtonElement>(null);
  const priorityRef = useRef<HTMLButtonElement>(null);
  const customFieldRefs = useRef<Record<number, HTMLElement | null>>({});

  // Requirements linking state
  const [linkedRequirements, setLinkedRequirements] = useState<Array<{id: string, title: string, reference: string}>>([]);
  const [availableRequirements, setAvailableRequirements] = useState<Array<{id: string, title: string, reference: string}>>([]);
  const [isRequirementDialogOpen, setIsRequirementDialogOpen] = useState(false);
  const [loadingRequirements, setLoadingRequirements] = useState(false);
  const [requirementSearchQuery, setRequirementSearchQuery] = useState('');

  // Shared steps state
  const [availableSharedSteps, setAvailableSharedSteps] = useState<SharedStep[]>([]);
  const [isSharedStepsDialogOpen, setIsSharedStepsDialogOpen] = useState(false);
  const [sharedStepSearchQuery, setSharedStepSearchQuery] = useState('');
  const [loadingSharedSteps, setLoadingSharedSteps] = useState(false);

  // Enum options - fetched from API
  const [priorityOptions, setPriorityOptions] = useState<Array<{value: string, label: string}>>([]);
  const [testTypeOptions, setTestTypeOptions] = useState<Array<{value: string, label: string}>>([]);
  const [isEnumsLoading, setIsEnumsLoading] = useState(true);
  const [isCreatingTestType, setIsCreatingTestType] = useState(false);
  const [isCreatingPriority, setIsCreatingPriority] = useState(false);
  const [newTestTypeName, setNewTestTypeName] = useState('');
  const [newPriorityName, setNewPriorityName] = useState('');
  const [newPriorityValue, setNewPriorityValue] = useState(2);

  // Store raw database data for badges with colors
  const [dbPriorities, setDbPriorities] = useState<Array<{name: string, color: string, value: number}>>([]);
  const [dbTestTypes, setDbTestTypes] = useState<Array<{name: string, color: string}>>([]);

  const [isModalOpening, setIsModalOpening] = useState(false);

  // Validation state for real-time validation
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});

  // Test suite state
  const [testSuites, setTestSuites] = useState<SuiteSummary[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [scope, setScope] = useState('all');
  const linkedSection = useMemo(() => urlSectionId ? findSectionById(sections, urlSectionId) : null, [sections, urlSectionId]);
  const unresolvedSection = Boolean(urlSectionId && !linkedSection);
  const selectedSection = useMemo(() => linkedSection ?? findSectionById(sections, scope), [linkedSection, sections, scope]);
  const requestedSuiteId = selectedSection?.test_suite_id ?? getSuiteIdFromSelectionValue(scope);
  const scopedSuiteId = testSuites.some((suite) => suite.id === requestedSuiteId) ? requestedSuiteId : null;
  const selectedTestSuite = selectedSection?.id ?? (scopedSuiteId ? scope : 'all');
  const currentTestSuiteId = unresolvedSection ? null : scopedSuiteId ?? testSuites[0]?.id ?? null;
  const currentTestSuite = testSuites.find((suite) => suite.id === currentTestSuiteId);
  const [isTestSuiteLoading, setIsTestSuiteLoading] = useState(true);
  const [isSuiteDialogOpen, setIsSuiteDialogOpen] = useState(false);
  const [isCreatingSuite, setIsCreatingSuite] = useState(false);
  const [suiteName, setSuiteName] = useState('');
  const [suiteDescription, setSuiteDescription] = useState('');

  // Import dialog state
  const [isImportDialogOpen, setIsImportDialogOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importDestination, setImportDestination] = useState<{ suiteId: number; sectionId?: number } | null>(null);
  const [importPending, setImportPending] = useState(false);
  const [importDirty, setImportDirty] = useState(false);
  const [discardImport, setDiscardImport] = useState<'close' | 'replace' | null>(null);
  const [exporting, setExporting] = useState(false);
  const importSections = useMemo(() => sections.filter((section) => section.test_suite_id === importDestination?.suiteId), [sections, importDestination]);
  const importSuite = testSuites.find((suite) => suite.id === importDestination?.suiteId);
  const [isImportDragActive, setIsImportDragActive] = useState(false);
  const [sectionSearchQuery, setSectionSearchQuery] = useState<string>('');

  // Drag and drop sensors
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Search and pagination state
  const [searchQuery, setSearchQuery] = useState('');
  const [customFieldFilterId, setCustomFieldFilterId] = useState<string>(CUSTOM_FIELD_FILTER_ALL);
  const [customFieldFilterValue, setCustomFieldFilterValue] = useState<string>(CUSTOM_FIELD_FILTER_ANY_VALUE);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  // Bulk actions state
  const [selectedTestCases, setSelectedTestCases] = useState<number[]>([]);
  const selectedIds = useMemo(() => new Set(selectedTestCases), [selectedTestCases]);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [isBulkExecuting, setIsBulkExecuting] = useState(false);

  // Dialog states
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [revisionToRestore, setRevisionToRestore] = useState<any>(null);
  const [selectedTestCaseForHistory, setSelectedTestCaseForHistory] = useState<TestCase | null>(null);
  const [revisions, setRevisions] = useState<any[]>([]);
  const [isLoadingRevisions, setIsLoadingRevisions] = useState(false);
  const [revisionsError, setRevisionsError] = useState<string | null>(null);
  const revisionRequest = useRef(0);
  // Only the 'all' bucket is pre-expanded; section ids are added as the API hierarchy
  // loads so we don't bake any project's actual ids into source.
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set(['all']));
  const [sectionsPanelCollapsed, setSectionsPanelCollapsed] = useState(true);
  const hierarchyRequest = useRef<AbortController | null>(null);
  const [sectionsFailed, setSectionsFailed] = useState(false);
  const [isMoving, setIsMoving] = useState(false);

  // Move test case dialog state
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [selectedTestCaseToMove, setSelectedTestCaseToMove] = useState<TestCase | null>(null);
  const [destinationSection, setDestinationSection] = useState<string>('');

  // Sorting and filtering state
  const [sortField, setSortField] = useState<CaseSortField>('created_at');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');

  // Memoized badge functions that use database data
  const getTypeBadge = useCallback((type: string) => {
    // Try to find the test type in database data first
    const dbTestType = dbTestTypes.find(t => t.name.toLowerCase() === type.toLowerCase());
    if (dbTestType) {
      // Return style object for inline styling
      return {
        backgroundColor: `${dbTestType.color}20`,
        borderColor: dbTestType.color,
        color: dbTestType.color,
        borderInlineStartWidth: '4px',
        borderInlineStartStyle: 'solid',
        paddingInlineStart: '8px'
      };
    }

    // Fallback to static Tailwind classes if not found in database
    const variants: Record<string, string> = {
      manual: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400',
      automated: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400',
      smoke: 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400',
      regression: 'bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400',
      integration: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400',
      security: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400',
      performance: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400',
      usability: 'bg-pink-100 text-pink-800 dark:bg-pink-900/30 dark:text-pink-400',
    };
    return variants[type] || 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400';
  }, [dbTestTypes]);

  const getPriorityBadge = useCallback((priority: string) => {
    // Try to find the priority in database data first
    const dbPriority = dbPriorities.find(p => p.name.toLowerCase() === priority.toLowerCase());
    if (dbPriority) {
      // Return style object for inline styling
      return {
        backgroundColor: `${dbPriority.color}20`,
        borderColor: dbPriority.color,
        color: dbPriority.color,
        borderInlineStartWidth: '4px',
        borderInlineStartStyle: 'solid',
        paddingInlineStart: '8px'
      };
    }

    // Fallback to static Tailwind classes if not found in database
    const variants: Record<string, string> = {
      low: 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400',
      medium: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400',
      high: 'bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400',
      critical: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400',
    };
    return variants[priority] || 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400';
  }, [dbPriorities]);
  const [filterType, setFilterType] = useState<string>('all');
  const [filterPriority, setFilterPriority] = useState<string>('all');
  const testCasesQuery = useProjectTestCases(currentProjectId);
  const apiTestCases = testCasesQuery.data ?? EMPTY_TEST_CASES;
  const loading = testCasesQuery.isLoading;
  const tableLoading = loading || (isTestSuiteLoading && (unresolvedSection || apiTestCases.length === 0));
  const casesBySuite = useMemo(() => {
    const catalogue = new Map<number, { cases: TestCase[]; unsectioned: TestCase[] }>();
    for (const testCase of apiTestCases) {
      const group = catalogue.get(testCase.test_suite_id) ?? { cases: [], unsectioned: [] };
      group.cases.push(testCase);
      if (testCase.section_id == null) group.unsectioned.push(testCase);
      catalogue.set(testCase.test_suite_id, group);
    }
    return catalogue;
  }, [apiTestCases]);
  const testTypes = useMemo(() => Array.from(new Set([
    ...testTypeOptions.map((option) => option.value),
    ...apiTestCases.map((testCase) => testCase.test_type?.toLowerCase()).filter(Boolean),
  ])).sort(), [apiTestCases, testTypeOptions]);

  const aiStatusQuery = useQuery({
    queryKey: ['testCasesPage', 'aiStatus'],
    queryFn: () => aiManagerAPI.getStatus(),
    enabled: isDialogOpen,
  });
  const aiStatus = aiStatusQuery.data;

  const customFieldsQuery = useQuery<CustomFieldDefinition[]>({
    queryKey: ['testCasesPage', 'customFields', currentProjectId],
    queryFn: ({ signal }) => customFieldsAPI.getDefinitions(currentProjectId!, 'test_case', signal),
    enabled: currentProjectId != null,
  });
  const customFields = customFieldsQuery.data ?? EMPTY_CUSTOM_FIELDS;
  const isCustomFieldsLoading = customFieldsQuery.isLoading;
  const customFieldsUnavailable = isCustomFieldsLoading || customFieldsQuery.isError;

  // Load user preferences
  useEffect(() => {
    const loadUserPreferences = async () => {
      try {
        const prefs = await userPreferencesAPI.getItemsPerPage();
        const pageSize = Number(prefs.items_per_page);
        if (Number.isSafeInteger(pageSize) && pageSize >= 5 && pageSize <= 100) setItemsPerPage(pageSize);
      } catch (error) {
        console.error('Failed to load user preferences:', error);
        // Keep default value
      }
    };

    loadUserPreferences();
  }, []);

  // Load enum options from API
  useEffect(() => {
    const loadEnums = async () => {
      try {
        setIsEnumsLoading(true);

        const [prioritiesResponse, testTypesResponse] = await Promise.all([
          api.get(`/priority-definitions/?project_id=${projectId}`),
          api.get(`/test-type-definitions/?project_id=${projectId}`)
        ]);

        const prioritiesData = prioritiesResponse.data;
        const testTypesData = testTypesResponse.data;

        setDbPriorities(prioritiesData.filter((p: any) => p.is_active));
        setDbTestTypes(testTypesData.filter((t: any) => t.is_active));

        const priorityOptions = prioritiesData
          .filter((p: any) => p.is_active)
          .sort((a: any, b: any) => b.value - a.value)
          .map((priority: any) => ({
            value: priority.name.toLowerCase(),
            label: priority.name
          }));

        const testTypeOptions = testTypesData
          .filter((t: any) => t.is_active)
          .map((testType: any) => ({
            value: testType.name.toLowerCase(),
            label: testType.name
          }));

        setPriorityOptions(priorityOptions);
        setTestTypeOptions(testTypeOptions);

        const defaultPriority = prioritiesData.find((p: any) => p.is_default && p.is_active);
        const priority = defaultPriority?.name.toLowerCase() ?? priorityOptions[0]?.value ?? '';
        initialCreatePriority.current = priority;
        setTestCaseForm(prev => ({ ...prev, priority }));
      } catch (error) {
        console.error('Failed to load enum definitions:', error);
        setPriorityOptions([]);
        setTestTypeOptions([]);
        initialCreatePriority.current = '';
        setTestCaseForm(prev => ({ ...prev, priority: '' }));
        toast({
          title: t('error'),
          description: t('failedToLoadEnums'),
          variant: 'destructive',
        });
      } finally {
        setIsEnumsLoading(false);
      }
    };

    loadEnums();
  }, [projectId]);

  // Function to create a new test type inline
  const handleCreateTestType = async () => {
    try {
      setIsCreatingTestType(true);
      await api.post(`/test-type-definitions/?project_id=${projectId}`, {
        name: newTestTypeName,
        description: `Custom test type: ${newTestTypeName}`,
        color: '#3B82F6',
        icon: '📝',
      });

      // Refresh test types
      const testTypesResponse = await api.get(`/test-type-definitions/?project_id=${projectId}`);
      const testTypesData = testTypesResponse.data;

      setDbTestTypes(testTypesData.filter((t: any) => t.is_active));
      const testTypeOptions = testTypesData
        .filter((t: any) => t.is_active)
        .map((testType: any) => ({
          value: testType.name.toLowerCase(),
          label: testType.name
        }));
      setTestTypeOptions(testTypeOptions);

      // Select the newly created test type
      handleTestTypeChange(newTestTypeName.toLowerCase());
      setNewTestTypeName('');

      toast({
        title: t('success'),
        description: t('testTypeCreatedSuccessfully', {name: newTestTypeName}),
      });
    } catch (error) {
      console.error('Failed to create test type:', error);
      toast({
        title: t('error'),
        description: t('failedToCreateTestType'),
        variant: "destructive",
      });
    } finally {
      setIsCreatingTestType(false);
    }
  };

  // Function to create a new priority inline
  const handleCreatePriority = async () => {
    try {
      setIsCreatingPriority(true);
      await api.post(`/priority-definitions/?project_id=${projectId}`, {
        name: newPriorityName,
        value: newPriorityValue,
        color: '#F59E0B',
        description: `Custom priority: ${newPriorityName}`,
      });

      // Refresh priorities
      const prioritiesResponse = await api.get(`/priority-definitions/?project_id=${projectId}`);
      const prioritiesData = prioritiesResponse.data;

      setDbPriorities(prioritiesData.filter((p: any) => p.is_active));
      const priorityOptions = prioritiesData
        .filter((p: any) => p.is_active)
        .sort((a: any, b: any) => b.value - a.value)
        .map((priority: any) => ({
          value: priority.name.toLowerCase(),
          label: priority.name
        }));
      setPriorityOptions(priorityOptions);

      // Select the newly created priority
      handlePriorityChange(newPriorityName.toLowerCase());
      setNewPriorityName('');
      setNewPriorityValue(2);

      toast({
        title: t('success'),
        description: t('priorityCreatedSuccessfully', {name: newPriorityName}),
      });
    } catch (error) {
      console.error('Failed to create priority:', error);
      toast({
        title: t('error'),
        description: t('failedToCreatePriority'),
        variant: "destructive",
      });
    } finally {
      setIsCreatingPriority(false);
    }
  };

  // Optimized modal opening with performance tracking
  const handleOpenModal = () => {
    if (!canWrite) return;
    initialCreatePriority.current = testCaseForm.priority;
    setIsModalOpening(true);

    // Use requestAnimationFrame for smoother rendering
    requestAnimationFrame(() => {
      setIsDialogOpen(true);
      setIsModalOpening(false);
    });
  };

  // `?create=1` opens the create dialog once for dashboard quick actions.
  const createFromQueryHandled = useRef(false);
  useEffect(() => {
    if (!createFromQuery || createFromQueryHandled.current || !currentTestSuiteId || !canWrite) return;
    createFromQueryHandled.current = true;
    handleOpenModal();
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('create');
      return next;
    }, { replace: true });
  }, [createFromQuery, currentTestSuiteId, canWrite, setSearchParams]);

  // Focus management
  useEffect(() => {
    if (isDialogOpen && titleInputRef.current && !isModalOpening) {
      const timer = setTimeout(() => {
        titleInputRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isDialogOpen, isModalOpening]);

  const loadTestCases = async () => {
    if (currentProjectId) {
      await queryClient.invalidateQueries({ queryKey: testCasesPageKeys.project(currentProjectId) });
    }
  };

  const removeDeletedCases = async (deletedIds: Set<number>) => {
    const queryKey = testCasesPageKeys.project(currentProjectId);
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<TestCase[]>(queryKey, (cases) =>
      cases?.filter((testCase) => !deletedIds.has(testCase.id)));
    setSelectedTestCases((previous) => previous.filter((id) => !deletedIds.has(id)));
    await Promise.all([loadTestCases(), loadSections()]);
  };

  function findSectionById(sections: Section[], sectionId: string): Section | null {
    for (const section of sections) {
      if (section.id === sectionId) return section;
      if (section.children?.length) {
        const found = findSectionById(section.children, sectionId);
        if (found) return found;
      }
    }
    return null;
  }

  const collectSectionAndDescendantIds = (section: Section): number[] => {
    const ids = [Number(section.id)].filter((id) => Number.isInteger(id));
    section.children?.forEach((child) => {
      ids.push(...collectSectionAndDescendantIds(child));
    });
    return ids;
  };

  const handleScopeSelection = (scope: string) => {
    setScope(scope);
    if (!urlSectionId) return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('section');
      return next;
    }, { replace: true });
  };

  const loadSections = async () => {
    if (!currentProjectId) {
      setIsTestSuiteLoading(false);
      return;
    }

    hierarchyRequest.current?.abort();
    const request = new AbortController();
    hierarchyRequest.current = request;
    if (testSuites.length === 0) setIsTestSuiteLoading(true);
    try {
      const { hierarchy } = await sectionsAPI.getProjectSectionHierarchy(currentProjectId, request.signal);
      if (request.signal.aborted) return;
      const transformSection = (section: SectionTreeNode, suite: SuiteSummary, parentId?: string): Section => {
        const id = String(section.id);
        const children = section.subsections.map((child) => transformSection(child, suite, id));
        return {
          id,
          name: section.name,
          testCaseCount: section.test_case_count,
          cumulativeCount: section.test_case_count + children.reduce((total, child) => total + (child.cumulativeCount ?? 0), 0),
          parentId,
          children,
          test_suite_id: suite.id,
          test_suite_name: suite.name,
        };
      };
      setTestSuites(hierarchy.map(({ test_suite }) => test_suite));
      setSections(hierarchy.flatMap(({ test_suite, sections }) =>
        sections.map((section) => transformSection(section, test_suite))));
      setSectionsFailed(false);
    } catch (error) {
      if (request.signal.aborted) return;
      console.error('Failed to load section hierarchy:', error);
      setSectionsFailed(true);
    } finally {
      if (!request.signal.aborted) setIsTestSuiteLoading(false);
    }
  };

  useEffect(() => {
    void loadSections();
    return () => hierarchyRequest.current?.abort();
  }, [currentProjectId]);

  // Generate section options for move dialog
  const generateSectionOptions = (sections: Section[], level: number = 0): React.ReactElement[] => {
    const options: React.ReactElement[] = [];

    sections.forEach((section) => {
      const indent = '　'.repeat(level); // Use full-width spaces for indentation
      options.push(
        <SelectItem key={section.id} value={section.id}>
          {indent}{section.name}
        </SelectItem>
      );

      // Add child sections recursively
      if (section.children && section.children.length > 0) {
        options.push(...generateSectionOptions(section.children, level + 1));
      }
    });

    return options;
  };

  // Flat section choices for the bulk-edit dialog (indentation mirrors the
  // section picker used by the single-case move dialog).
  const flattenSectionOptions = (sections: Section[], level: number = 0): { value: string; label: string }[] =>
    sections.flatMap((section) => [
      {
        value: section.id,
        label: `${'　'.repeat(level)}${section.name}`,
      },
      ...flattenSectionOptions(section.children || [], level + 1),
    ]);

  // Fetched hierarchy is stable between reloads, so the flattened option list
  // (and its indentation labels) only needs rebuilding when sections change.
  // Offer it for every selection — unsectioned cases are valid sources too.
  const bulkSectionOptions = useMemo(
    () => flattenSectionOptions(sections),
    [sections],
  );

  const generateDestinationOptions = (): React.ReactElement[] => {
    if (testSuites.length === 0) {
      return [];
    }

    return testSuites.flatMap((suite) => {
      const suiteSections = sections.filter((section) => section.test_suite_id === suite.id);
      return [
        <SelectItem key={`unsectioned-${suite.id}`} value={getUnsectionedSelectionValue(suite.id)}>
          {suite.name} / {t('unsectioned')}
        </SelectItem>,
        ...generateSectionOptions(suiteSections),
      ];
    });
  };

  // Render section tree function
  const renderSectionTree = (sections: Section[], level: number = 0): React.ReactElement[] => {
    return sections.map((section) => {
      const isExpanded = expandedSections.has(section.id) || Boolean(sectionSearchQuery.trim());
      const hasChildren = section.children && section.children.length > 0;
      const isRoot = level === 0;

      const directCount = section.testCaseCount;
      const cumulativeCount = section.cumulativeCount ?? directCount;
      const hasSubsections = hasChildren && cumulativeCount > directCount;

      return (
        <div key={section.id} className={level > 0 ? 'ml-3 rtl:ml-0 rtl:mr-3' : ''}>
          <TestCaseDropTarget destination={section.id}>
            <button
              type="button"
              className={`group flex w-full items-center rounded-lg px-2 py-1.5 text-xs transition-all duration-200 ${level === 0 ? 'font-semibold' : 'font-normal'} ${
                selectedTestSuite === section.id
                  ? 'bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                  : `${level > 0 ? 'text-gray-600 dark:text-gray-300' : 'text-gray-700 dark:text-gray-200'} hover:bg-gray-100 dark:hover:bg-gray-800`
              }`}
              onClick={() => {
                handleScopeSelection(section.id);
                if (hasChildren) {
                  toggleSectionExpansion(section.id);
                }
              }}
            >
            <div className="flex items-center mr-1.5 rtl:mr-0 rtl:ml-1.5">
              {hasChildren ? (
                isExpanded ? (
                  <ChevronDown className="h-3 w-3 text-gray-400 shrink-0" />
                ) : (
                  <ChevronRight className="h-3 w-3 text-gray-400 shrink-0 rtl:rotate-180" />
                )
              ) : (
                <div className="w-3 h-3 shrink-0" />
              )}
              <Folder className={`h-3.5 w-3.5 ml-0.5 rtl:ml-0 rtl:mr-0.5 shrink-0 ${isRoot ? 'text-blue-500' : level === 1 ? 'text-gray-500' : 'text-gray-400'}`} />
            </div>
            <span className="flex-1 text-left rtl:text-right min-w-0 truncate" title={`${section.name}${section.test_suite_name ? ` (${section.test_suite_name})` : ''}`}>
              {level > 0 && <span className="text-gray-400 mr-1 rtl:mr-0 rtl:ml-1">└─</span>}
              {section.name}
              {level === 0 && section.test_suite_name && (
                <span className="text-xs text-gray-500 ml-1 rtl:ml-0 rtl:mr-1">({section.test_suite_name})</span>
              )}
            </span>
            <div className="ml-auto flex items-center gap-1 shrink-0">
              {hasSubsections && (
                <span
                  className="text-[11px] text-gray-500 bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 rounded-full cursor-help"
                  title={t('sectionTotalTooltip', { count: cumulativeCount })}
                >
                  {cumulativeCount}
                </span>
              )}
              <span
                className={`text-[11px] px-1.5 py-0.5 rounded-full cursor-help transition-colors ${
                  selectedTestSuite === section.id
                    ? 'bg-blue-600 text-white font-medium'
                    : 'text-gray-400 bg-gray-100 group-hover:bg-gray-200 dark:bg-gray-800'
                }`}
                title={t('sectionDirectTooltip', { count: directCount })}
              >
                {directCount}
              </span>
            </div>
          </button>
          </TestCaseDropTarget>
          {hasChildren && isExpanded && (
            <div className="ml-1 rtl:ml-0 rtl:mr-1 border-l rtl:border-l-0 rtl:border-r border-gray-200 dark:border-gray-700 pl-1 rtl:pl-0 rtl:pr-1">
              {renderSectionTree(section.children || [], level + 1)}
            </div>
          )}
        </div>
      );
    });
  };

  const handleDeleteSection = (sectionId: string, sectionName: string) => {
    if (sectionId === 'all') {
      toast({
        title: t('error'),
        description: t('cannotDeleteAllTestCasesSection'),
        variant: "destructive",
      });
      return;
    }
    setSectionToDelete({ id: sectionId, name: sectionName });
  };

  const confirmDeleteSection = async () => {
    if (!sectionToDelete) return;
    const numericSectionId = Number(sectionToDelete.id);
    if (!Number.isInteger(numericSectionId) || numericSectionId <= 0) {
      setSectionToDelete(null);
      return;
    }

    setIsDeleting(true);
    try {
      // Persist the delete. Pruning only local state (as this used to) made the
      // section reappear on the next load; the server also rejects a section that
      // still holds subsections or test cases, which the user needs to be told.
      await sectionsAPI.delete(numericSectionId);

      if (selectedTestSuite === sectionToDelete.id) {
        handleScopeSelection('all');
      }
      setSectionToDelete(null);

      toast({
        title: t('success'),
        description: t('sectionDeletedSuccessfully', { name: sectionToDelete.name }),
      });

      await loadSections();
    } catch (error) {
      console.error('Failed to delete section:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToDeleteSection')),
        variant: "destructive",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const customFieldById = useMemo(() => {
    return customFields.reduce<Record<number, CustomFieldDefinition>>((fieldsById, field) => {
      fieldsById[field.id] = field;
      return fieldsById;
    }, {});
  }, [customFields]);

  const normalizeSearchValue = (value: unknown) => String(value ?? '').toLowerCase().trim();

  const selectedCustomFieldFilter = useMemo(() => {
    if (customFieldFilterId === CUSTOM_FIELD_FILTER_ALL) {
      return undefined;
    }

    return customFieldById[Number(customFieldFilterId)];
  }, [customFieldById, customFieldFilterId]);

  useEffect(() => {
    // Don't wipe a saved filter while definitions are still loading (the
    // list is empty then, so every id looks stale).
    if (customFieldsQuery.isLoading) return;
    if (
      customFieldFilterId !== CUSTOM_FIELD_FILTER_ALL &&
      !customFields.some((field) => String(field.id) === customFieldFilterId)
    ) {
      setCustomFieldFilterId(CUSTOM_FIELD_FILTER_ALL);
      setCustomFieldFilterValue(CUSTOM_FIELD_FILTER_ANY_VALUE);
    }
  }, [customFieldFilterId, customFields, customFieldsQuery.isLoading]);

  const getTestCaseCustomFieldValue = (testCase: TestCase, fieldId: number): unknown => {
    return (testCase.custom_field_values || []).find(
      (fieldValue) => fieldValue.field_definition_id === fieldId
    )?.value;
  };

  const parseMultiSelectCustomFieldValue = (value: unknown): string[] => {
    if (Array.isArray(value)) {
      return value.map((item) => normalizeSearchValue(item));
    }

    if (typeof value !== 'string') {
      return normalizeSearchValue(value) ? [normalizeSearchValue(value)] : [];
    }

    try {
      const parsedValue = JSON.parse(value);
      if (Array.isArray(parsedValue)) {
        return parsedValue.map((item) => normalizeSearchValue(item));
      }
    } catch {
      // Fall back to comma-separated values for legacy serialized data.
    }

    return value.split(',').map((item) => normalizeSearchValue(item)).filter(Boolean);
  };

  const isTruthyCustomFieldValue = (value: unknown): boolean => {
    return ['true', '1', 'yes', 'on'].includes(normalizeSearchValue(value));
  };

  const matchesCustomFieldFilter = (testCase: TestCase): boolean => {
    if (!selectedCustomFieldFilter) {
      return true;
    }

    const rawValue = getTestCaseCustomFieldValue(testCase, selectedCustomFieldFilter.id);
    const normalizedValue = normalizeSearchValue(rawValue);
    const normalizedFilterValue = normalizeSearchValue(customFieldFilterValue);

    if (customFieldFilterValue === CUSTOM_FIELD_FILTER_ANY_VALUE) {
      return true;
    }
    if (customFieldFilterValue === CUSTOM_FIELD_FILTER_NO_VALUE) {
      return !normalizedValue;
    }
    if (!normalizedFilterValue) {
      return true;
    }
    if (!normalizedValue) {
      return false;
    }

    if (selectedCustomFieldFilter.field_type === 'boolean') {
      return isTruthyCustomFieldValue(rawValue) === (customFieldFilterValue === 'true');
    }

    if (selectedCustomFieldFilter.field_type === 'multiselect') {
      return parseMultiSelectCustomFieldValue(rawValue).includes(normalizedFilterValue);
    }

    if (selectedCustomFieldFilter.field_type === 'number') {
      return Number(normalizedValue) === Number(normalizedFilterValue);
    }

    if (selectedCustomFieldFilter.field_type === 'date') {
      return normalizedValue.slice(0, 10) === normalizedFilterValue.slice(0, 10);
    }

    if (selectedCustomFieldFilter.field_type === 'select') {
      return normalizedValue === normalizedFilterValue;
    }

    return normalizedValue.includes(normalizedFilterValue);
  };

  // Parse the search box once per keystroke into structured terms + key:value
  // filters so the per-row matcher stays cheap as the result set scales.
  const parsedSearchQuery = useMemo(() => parseSearchQuery(searchQuery), [searchQuery]);

  // Clicking a tag pill on a row drops a `tag:<name>` token into the search box
  // (quoting names with spaces) so it filters via the same query path as typing.
  const handleTagFilter = useCallback((tagName: string) => {
    const trimmed = tagName.trim();
    if (!trimmed) return;
    const token = `tag:${quoteSearchValue(trimmed)}`;
    setSearchQuery((prev) => {
      const existing = prev.trim();
      const alreadyPresent = parseSearchQuery(existing).filters.some(
        (filter) => filter.key === 'tag' && !filter.negate && filter.value === trimmed.toLowerCase(),
      );
      if (alreadyPresent) return existing;
      return existing ? `${existing} ${token}` : token;
    });
    setCurrentPage(1);
  }, []);

  // Suggestion catalog for the "/" advanced-search palette, derived from the
  // project's real priorities, types and tags so completions are always valid.
  const searchSuggestionGroups = useMemo<SearchSuggestionGroup[]>(() => {
    const tagCounts = new Map<string, number>();
    apiTestCases.forEach((tc) => {
      (tc.tags || []).forEach((tag) =>
        tagCounts.set(tag.name, (tagCounts.get(tag.name) || 0) + 1),
      );
    });
    const topTags = Array.from(tagCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([tag]) => ({ value: tag.toLowerCase(), label: tag }));

    return [
      {
        key: 'priority',
        label: t('priority'),
        values: priorityOptions.map((o) => ({ value: o.value.toLowerCase(), label: o.label })),
      },
      {
        key: 'type',
        label: t('type'),
        values: testTypeOptions.map((o) => ({ value: o.value.toLowerCase(), label: o.label })),
      },
      { key: 'tag', label: t('tag'), values: topTags },
      {
        key: 'is',
        label: t('automation'),
        values: [
          { value: 'automated', label: t('automated') },
          { value: 'manual', label: t('manual') },
        ],
      },
      { key: 'reference', label: t('reference'), values: [] },
    ];
  }, [apiTestCases, priorityOptions, testTypeOptions, t]);

  // Header summary counts — memoized so the strip doesn't re-scan the full list
  // on every unrelated re-render of this large component.
  const headerStatCounts = useMemo(() => {
    const norm = (v: unknown) => String(v ?? '').toLowerCase();
    return {
      total: apiTestCases.length,
      highPriority: apiTestCases.filter((tc) => ['high', 'critical'].includes(norm(tc.priority))).length,
      automated: apiTestCases.filter((tc) => norm(tc.test_type).includes('autom')).length,
      suites: testSuites.length,
    };
  }, [apiTestCases, testSuites]);

  const scopedTestCases = useMemo(() => {
    if (unresolvedSection) return EMPTY_TEST_CASES;
    if (selectedTestSuite === 'all') return apiTestCases;
    const selectedSuiteId = getSuiteIdFromSelectionValue(selectedTestSuite);
    if (selectedSuiteId != null) {
      const group = casesBySuite.get(selectedSuiteId);
      return (isUnsectionedSelectionValue(selectedTestSuite) ? group?.unsectioned : group?.cases) ?? EMPTY_TEST_CASES;
    }

    const selectedSectionIds = selectedSection && new Set(collectSectionAndDescendantIds(selectedSection));
    return apiTestCases.filter((testCase) => testCase.section_id != null && selectedSectionIds?.has(testCase.section_id));
  }, [apiTestCases, casesBySuite, selectedSection, selectedTestSuite, unresolvedSection]);

  const sortedTestCases = useMemo(() => {
    const field = manualOrder ? 'order_index' : sortField;
    const direction = manualOrder || sortDirection === 'asc' ? 1 : -1;
    return [...scopedTestCases].sort((left, right) => compareTestCases(left, right, field) * direction);
  }, [scopedTestCases, manualOrder, sortField, sortDirection]);

  const filteredAndSortedTestCases = useMemo(() => {
    const type = normalizeSearchValue(filterType);
    const priority = normalizeSearchValue(filterPriority);
    return sortedTestCases.filter((testCase) =>
      (type === 'all' || normalizeSearchValue(testCase.test_type) === type) &&
      (priority === 'all' || normalizeSearchValue(testCase.priority) === priority) &&
      matchesCustomFieldFilter(testCase) &&
      testCaseMatchesQuery(testCase, parsedSearchQuery));
  }, [sortedTestCases, parsedSearchQuery, customFieldFilterValue, filterType, filterPriority, selectedCustomFieldFilter]);

  // Reset page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, customFieldFilterId, customFieldFilterValue, filterType, filterPriority, selectedTestSuite, manualOrder, sortField, sortDirection]);

  useEffect(() => {
    setSelectedTestCases([]);
  }, [currentProjectId, selectedTestSuite, unresolvedSection]);

  // Keep selection across pages, but never act on cases hidden by a filter or removed on refresh.
  useEffect(() => {
    setSelectedTestCases((previous) => {
      if (!previous.length) return previous;
      const visible = new Set(filteredAndSortedTestCases.map(({ id }) => id));
      const next = previous.filter((id) => visible.has(id));
      return next.length === previous.length ? previous : next;
    });
  }, [filteredAndSortedTestCases]);

  // Pagination logic using filtered data
  const totalPages = Math.ceil(filteredAndSortedTestCases.length / itemsPerPage);
  // Clamp during render so the table never lands on an out-of-range empty
  // page after deletes/filtering/page-size changes shrink the result set.
  const safePage = Math.min(Math.max(1, currentPage), Math.max(1, totalPages));
  const startIndex = (safePage - 1) * itemsPerPage;
  const endIndex = Math.min(startIndex + itemsPerPage, filteredAndSortedTestCases.length);
  const paginatedTestCases = useMemo(() => filteredAndSortedTestCases.slice(startIndex, endIndex), [filteredAndSortedTestCases, startIndex, endIndex]);
  const pageIds = useMemo(() => paginatedTestCases.map(({ id }) => id), [paginatedTestCases]);

  // Validation functions
  const validateField = (field: string, value: any): string => {
    switch (field) {
      case 'title':
        if (!value || !value.trim()) {
          return t('testCaseTitleRequired');
        }
        if (value.trim().length < 3) {
          return t('titleMinLength');
        }
        return '';
      case 'test_type':
        if (!value) {
          return t('testTypeRequired');
        }
        return '';
      case 'priority':
        if (!value) {
          return t('priorityRequired');
        }
        return '';
      case 'tags':
        if (Array.isArray(value) && value.length > 30) {
          return t('tagCountExceeded', { max: 30 });
        }
        return '';
      default:
        return '';
    }
  };

  const validateCustomField = (field: CustomFieldDefinition, value: string): string =>
    validateCustomFieldValueShared(field, value, t);

  const validateAllFields = (): boolean => {
    const errors: Record<string, string> = {};

    // Validate standard fields
    const titleError = validateField('title', testCaseForm.title);
    if (titleError) errors.title = titleError;

    const typeError = validateField('test_type', testCaseForm.test_type);
    if (typeError) errors.test_type = typeError;

    const priorityError = validateField('priority', testCaseForm.priority);
    if (priorityError) errors.priority = priorityError;

    const tagsError = validateField('tags', testCaseForm.tags);
    if (tagsError) errors.tags = tagsError;

    // Validate custom fields
    customFields.forEach(field => {
      const error = validateCustomField(field, customFieldValues[field.id] ?? field.default_value ?? '');
      if (error) errors[`custom_${field.id}`] = error;
    });

    setValidationErrors(errors);

    // Focus on first field with error if validation fails
    if (Object.keys(errors).length > 0) {
      const firstErrorField = Object.keys(errors)[0];

      setTimeout(() => {
        if (firstErrorField === 'title' && titleInputRef.current) {
          titleInputRef.current.focus();
        } else if (firstErrorField === 'test_type' && testTypeRef.current) {
          testTypeRef.current.focus();
        } else if (firstErrorField === 'priority' && priorityRef.current) {
          priorityRef.current.focus();
        } else if (firstErrorField.startsWith('custom_')) {
          const fieldId = parseInt(firstErrorField.replace('custom_', ''));
          const customFieldRef = customFieldRefs.current[fieldId];
          if (customFieldRef) {
            customFieldRef.focus();
          }
        }
      }, 100);
    }

    return Object.keys(errors).length === 0;
  };

  // Real-time validation handlers
  const handleTitleChange = (value: string) => {
    setTestCaseForm(prev => ({ ...prev, title: value }));
    const error = validateField('title', value);
    setValidationErrors(prev => ({
      ...prev,
      title: error
    }));
  };

  const handleTestTypeChange = (value: string) => {
    setTestCaseForm(prev => ({ ...prev, test_type: value }));
    const error = validateField('test_type', value);
    setValidationErrors(prev => ({
      ...prev,
      test_type: error
    }));
  };

  const handlePriorityChange = (value: string) => {
    setTestCaseForm(prev => ({ ...prev, priority: value }));
    const error = validateField('priority', value);
    setValidationErrors(prev => ({
      ...prev,
      priority: error
    }));
  };

  const handleFieldChange = (field: keyof typeof testCaseForm, value: string) => {
    setTestCaseForm(prev => ({ ...prev, [field]: value }));
  };

  // Tags are a string[] of names (chip input); validated by count.
  const handleTagsChange = (next: string[]) => {
    setTestCaseForm(prev => ({ ...prev, tags: next }));
    setValidationErrors(prev => ({ ...prev, tags: validateField('tags', next) }));
  };

  const handleCustomFieldChange = (fieldId: number, value: string) => {
    setCustomFieldValues(prev => ({
      ...prev,
      [fieldId]: value
    }));

    const field = customFields.find(f => f.id === fieldId);
    if (field) {
      const error = validateCustomField(field, value);
      setValidationErrors(prev => ({
        ...prev,
        [`custom_${fieldId}`]: error
      }));
    }
  };

  // Multistep handlers
  const handleMultistepToggle = (isMultistep: boolean) => {
    setTestCaseForm(prev => ({ ...prev, is_multistep: isMultistep }));
    if (isMultistep && testSteps.length === 0) {
      // Initialize with one empty step
      setTestSteps([{
        step_number: 1,
        action: '',
        expected_result: '',
        step_type: 'manual'
      }]);
    }
  };

  const handleAddStep = () => {
    setTestSteps(prev => [...prev, {
      step_number: prev.length + 1,
      action: '',
      expected_result: '',
      step_type: 'manual'
    }]);
  };

  const handleRemoveStep = (stepNumber: number) => {
    setTestSteps(prev => {
      const filtered = prev.filter(step => step.step_number !== stepNumber);
      // Renumber remaining steps
      return filtered.map((step, index) => ({
        ...step,
        step_number: index + 1
      }));
    });
  };

  const handleStepChange = (stepNumber: number, field: 'action' | 'expected_result' | 'step_type', value: string) => {
    setTestSteps(prev => prev.map(step =>
      step.step_number === stepNumber
        ? { ...step, [field]: value }
        : step
    ));
  };

  const applyAIAssistantResult = () => {
    const result = aiAssistantResult;
    if (!result) return;
    if (Array.isArray(result.steps) && result.steps.length > 0) {
      setTestSteps(result.steps.map((step: any, index: number) => ({
        step_number: index + 1,
        action: step.action || '',
        expected_result: step.expected_result || '',
        step_type: step.step_type || 'manual',
      })));
      setTestCaseForm((prev) => ({ ...prev, is_multistep: true }));
    }
    if (result.expected_result) {
      setTestCaseForm((prev) => ({ ...prev, expected_result: result.expected_result }));
    }
    if (result.gherkin) {
      setTestCaseForm((prev) => ({ ...prev, steps: result.gherkin, is_multistep: false }));
    }
    if (Array.isArray(result.drafts) && result.drafts.length > 0) {
      const draft = result.drafts[0];
      setTestCaseForm((prev) => ({
        ...prev,
        title: draft.title || prev.title,
        description: draft.description || prev.description,
        preconditions: draft.preconditions || prev.preconditions,
        steps: draft.steps || prev.steps,
        expected_result: draft.expected_result || prev.expected_result,
        priority: draft.priority || prev.priority,
        test_type: draft.test_type || prev.test_type,
        tags: Array.isArray(draft.tags)
          ? draft.tags
          : draft.tags
            ? String(draft.tags).split(',').map((s: string) => s.trim()).filter(Boolean)
            : prev.tags,
        is_multistep: Array.isArray(draft.test_steps) && draft.test_steps.length > 0 ? true : prev.is_multistep,
      }));
      if (Array.isArray(draft.test_steps) && draft.test_steps.length > 0) {
        setTestSteps(draft.test_steps.map((step: any, index: number) => ({
          step_number: index + 1,
          action: step.action || '',
          expected_result: step.expected_result || '',
          step_type: step.step_type || 'manual',
        })));
      }
    }
    setAiAssistantDialogOpen(false);
  };

  const runAIDraftAssistant = async (action: AIAssistantAction) => {
    if (!currentProjectId || aiAssistantLoading) return;
    const request = ++aiDraftRequest.current;
    setAiAssistantAction(action);
    setAiAssistantLoading(true);
    setAiAssistantResult(null);
    try {
      const result = await testCasesAPI.assistDraft({
        project_id: currentProjectId,
        action,
        title: testCaseForm.title,
        description: testCaseForm.description,
        preconditions: testCaseForm.preconditions,
        steps: testCaseForm.steps,
        expected_result: testCaseForm.expected_result,
        priority: testCaseForm.priority || 'medium',
        test_type: testCaseForm.test_type || 'manual',
        tags: testCaseForm.tags.join(', '),
        reference: testCaseForm.reference,
        test_steps: testSteps
          .filter((step: any) => String(step?.action ?? '').trim() && String(step?.expected_result ?? '').trim())
          .slice(0, 30)
          .map((step: any) => ({
            step_number: step.step_number,
            action: String(step.action).slice(0, 2000),
            expected_result: String(step.expected_result).slice(0, 2000),
            step_type: step.step_type || 'manual',
          })),
      });
      if (request !== aiDraftRequest.current) return;
      setAiAssistantResult(result);
      setAiAssistantDialogOpen(true);
    } catch (error) {
      if (request !== aiDraftRequest.current) return;
      console.error('AI test case draft assistant failed:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('aiAssistantFailed')),
        variant: 'destructive',
      });
    } finally {
      if (request === aiDraftRequest.current) setAiAssistantLoading(false);
    }
  };

  // Requirements linking functions
  const loadAvailableRequirements = async () => {
    if (!currentProjectId || loadingRequirements) return;
    setLoadingRequirements(true);
    try {
      const requirements: Requirement[] = [];
      const pageSize = 100;
      for (let offset = 0; ; offset += pageSize) {
        const page: Requirement[] = await requirementsAPI.getAll(currentProjectId, offset, pageSize);
        requirements.push(...page);
        if (page.length < pageSize) break;
      }
      setAvailableRequirements(requirements.map((req) => ({
        id: req.id.toString(),
        title: req.title,
        reference: req.requirement_id || req.id.toString()
      })));
    } catch (error) {
      console.error('Failed to load requirements:', error);
      setAvailableRequirements([]);
      toast({ title: t('error'), description: t('failedToLoadRequirements'), variant: 'destructive' });
    } finally {
      setLoadingRequirements(false);
    }
  };

  // Shared steps functions
  const loadAvailableSharedSteps = async () => {
    if (!currentProjectId || loadingSharedSteps) return;
    try {
      setLoadingSharedSteps(true);
      const data: SharedStep[] = [];
      const pageSize = 100;
      for (let offset = 0; ; offset += pageSize) {
        const page = await sharedStepsAPI.getAll(currentProjectId, offset, pageSize);
        data.push(...page);
        if (page.length < pageSize) break;
      }
      setAvailableSharedSteps(data);
    } catch (error) {
      console.error('Failed to load shared steps:', error);
      setAvailableSharedSteps([]);
      toast({ title: t('error'), description: t('failedToLoadSharedSteps'), variant: 'destructive' });
    } finally {
      setLoadingSharedSteps(false);
    }
  };

  const handleInsertSharedStep = async (sharedStep: SharedStep) => {
    setTestSteps(prev => {
      const last = prev[prev.length - 1];
      const steps = last && !last.action.trim() && !last.expected_result.trim() && last.step_type === 'manual'
        ? prev.slice(0, -1) : prev;
      return [...steps, {
        step_number: steps.length + 1,
        action: sharedStep.action,
        expected_result: sharedStep.expected_result,
        step_type: 'manual'
      }];
    });

    // Increment usage count
    try {
      await sharedStepsAPI.incrementUsage(sharedStep.id);
    } catch (error) {
      console.error('Failed to increment usage count:', error);
    }

    toast({
      title: t('sharedStepAdded'),
      description: t('sharedStepAddedDescription', {name: sharedStep.name}),
    });
  };

  const filteredSharedSteps = availableSharedSteps.filter(step =>
    step.name.toLowerCase().includes(sharedStepSearchQuery.toLowerCase()) ||
    step.description?.toLowerCase().includes(sharedStepSearchQuery.toLowerCase())
  );

  const handleLinkRequirement = (requirement: {id: string, title: string, reference: string}) => {
    setLinkedRequirements((previous) => previous.some((req) => req.id === requirement.id)
      ? previous
      : [...previous, requirement]);
  };

  const handleUnlinkRequirement = (requirementId: string) => {
    setLinkedRequirements(prev => prev.filter(req => req.id !== requirementId));
  };

  const filteredRequirements = availableRequirements.filter(req =>
    req.title.toLowerCase().includes(requirementSearchQuery.toLowerCase()) ||
    req.reference.toLowerCase().includes(requirementSearchQuery.toLowerCase())
  );

  // Reset the create form (and multistep steps) to pristine defaults. Reused by
  // close/discard and after a successful create so no stale steps or field
  // values leak into the next case.
  const resetTestCaseForm = () => {
    aiDraftRequest.current += 1;
    setAiAssistantLoading(false);
    setAiAssistantResult(null);
    setAiAssistantDialogOpen(false);
    const defaultPriority = dbPriorities.find((p: any) => p.is_default);
    const defaultPriorityValue = defaultPriority
      ? defaultPriority.name.toLowerCase()
      : (priorityOptions[0]?.value ?? '');

    setTestCaseForm({
      title: '',
      description: '',
      reference: '',
      tags: [],
      test_type: '',
      priority: defaultPriorityValue,
      preconditions: '',
      steps: '',
      expected_result: '',
      is_multistep: false
    });
    setTestSteps([]);
    setCustomFieldValues({});
    setLinkedRequirements([]);
    setRequirementSearchQuery('');
    setSharedStepSearchQuery('');
    setValidationErrors({});
    setIsModalOpening(false);
  };

  // Proper state cleanup when modal closes
  const handleCloseModal = () => {
    if (createInProgress.current) return;
    // Check for unsaved changes
    const hasChanges =
      testCaseForm.title.trim() !== '' ||
      testCaseForm.description.trim() !== '' ||
      testCaseForm.reference.trim() !== '' ||
      testCaseForm.tags.length > 0 ||
      testCaseForm.test_type !== '' ||
      testCaseForm.priority !== initialCreatePriority.current ||
      testCaseForm.is_multistep ||
      testCaseForm.preconditions.trim() !== '' ||
      testCaseForm.steps.trim() !== '' ||
      testCaseForm.expected_result.trim() !== '' ||
      testSteps.length > 0 ||
      linkedRequirements.length > 0 ||
      Object.keys(customFieldValues).length > 0;

    if (hasChanges) {
      setShowUnsavedDialog(true);
      return;
    }

    resetTestCaseForm();
    setIsDialogOpen(false);
  };

  const handleUnsavedConfirm = (discard: boolean) => {
    setShowUnsavedDialog(false);
    if (discard) {
      resetTestCaseForm();
      setIsDialogOpen(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleCreateTestCase();
    }
  };

  const handleCreateTestCase = async () => {
    if (!canWrite || createInProgress.current || customFieldsUnavailable || isEnumsLoading) return;
    if (!currentProjectId) {
      toast({
        title: t('error'),
        description: t('noProjectSelected'),
        variant: "destructive",
      });
      return;
    }

    if (!currentTestSuiteId) {
      toast({
        title: t('error'),
        description: t('noTestSuiteFound'),
        variant: "destructive",
      });
      return;
    }

    // Validate all fields before submission
    if (!validateAllFields()) {
      toast({
        title: t('validationError'),
        description: t('fixValidationErrorsBeforeCreating'),
        variant: "destructive",
      });
      return;
    }

    const stepError = testCaseForm.is_multistep && getStepError(testSteps);
    if (stepError) {
      toast({ title: t('validationError'), description: t(stepError.key, { row: stepError.row }), variant: 'destructive' });
      return;
    }

    // Get the selected section ID. Suite and unsectioned scopes intentionally
    // create the test case without a section, but still inside currentTestSuiteId.
    const sectionId = selectedSection ? Number(selectedSection.id) : undefined;

    const newTestCase = {
      title: testCaseForm.title.trim(),
      description: testCaseForm.description,
      reference: testCaseForm.reference,
      tags: testCaseForm.tags,
      preconditions: testCaseForm.preconditions,
      steps: testCaseForm.steps,
      expected_result: testCaseForm.expected_result,
      test_type: testCaseForm.test_type,
      priority: testCaseForm.priority as 'low' | 'medium' | 'high' | 'critical',
      status: 'active' as const,
      test_suite_id: currentTestSuiteId,
      section_id: sectionId, // Add the selected section
      is_multistep: testCaseForm.is_multistep, // Add multistep flag
      test_steps: testCaseForm.is_multistep ? testSteps : undefined // Add steps if multistep
    };

    try {
      createInProgress.current = true;
      setIsCreating(true);

      const createdTestCase = await testCasesAPI.create(newTestCase);
      const customFieldValueRequests = customFields.flatMap((field) => {
        const value = customFieldValues[field.id] ?? field.default_value;
        return value?.trim() ? [{ field, promise: customFieldsAPI.createValue({
          field_definition_id: field.id,
          test_case_id: createdTestCase.id,
          value,
        }) }] : [];
      });

      const customFieldResults = await Promise.allSettled(customFieldValueRequests.map((request) => request.promise));
      const failedCustomFieldNames = customFieldResults.flatMap((result, index) =>
        result.status === 'rejected' ? [customFieldValueRequests[index]?.field.name || String(customFieldValueRequests[index]?.field.id ?? '')] : [],
      );
      if (failedCustomFieldNames.length > 0) {
        console.error('Failed to save some custom field values:', customFieldResults);
        toast({
          title: t('failedToSaveCustomField'),
          description: t('customFieldsPartialFailure', { fields: failedCustomFieldNames.join(', ') }),
          variant: 'destructive',
        });
      }

      // The create schema doesn't carry requirement links; persist them against
      // the freshly-created case so the dialog's selections aren't silently lost.
      // Best-effort: a link failure must not discard the case that was created.
      const linkedRequirementIds = linkedRequirements
        .map((requirement) => Number(requirement.id))
        .filter((id) => Number.isInteger(id) && id > 0);
      const linkResults = await Promise.allSettled(linkedRequirementIds.map(requirementId =>
        requirementsAPI.bulkUpdateTestCases(requirementId, {
          test_case_ids: [createdTestCase.id],
          action: 'link',
        })
      ));
      const failedLinks = linkResults.filter(result => result.status === 'rejected');
      if (failedLinks.length) {
        console.error('Failed to link requirements to the new test case:', failedLinks);
        toast({
          title: t('warning'),
          description: t('failedToLinkRequirements'),
          variant: 'destructive',
        });
      }

      resetTestCaseForm();
      setIsDialogOpen(false);

      if (!failedLinks.length && !failedCustomFieldNames.length) {
        toast({
          title: t('success'),
          description: t('testCaseCreatedSuccessfully', {section: getSelectedScopeName()}),
        });
      }

      // Refresh the test cases list and sections
      await Promise.all([invalidateSuiteProjectData(queryClient, currentProjectId), loadSections()]);
    } catch (error) {
      console.error('Error creating test case:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToCreateTestCase')),
        variant: "destructive",
      });
    } finally {
      createInProgress.current = false;
      setIsCreating(false);
    }
  };

  // Helper function to get selected scope name for creation and messages.
  const getSelectedScopeName = () => {
    if (selectedTestSuite === 'all') {
      const activeSuite = testSuites.find((suite) => suite.id === currentTestSuiteId);
      return activeSuite ? `${activeSuite.name} / ${t('unsectioned')}` : t('noSection');
    }

    const selectedSuiteId = getSuiteIdFromSelectionValue(selectedTestSuite);
    if (selectedSuiteId) {
      const suiteName = testSuites.find((suite) => suite.id === selectedSuiteId)?.name || t('suiteName');
      return isUnsectionedSelectionValue(selectedTestSuite)
        ? `${suiteName} / ${t('unsectioned')}`
        : suiteName;
    }

    return selectedSection?.name || t('noSection');
  };

  // Helper function to build breadcrumb path for selected section
  const getBreadcrumbPath = (): Section[] => {
    const path: Section[] = [];
    let section = selectedSection;
    while (section) {
      path.unshift(section);
      section = section.parentId ? findSectionById(sections, section.parentId) : null;
    }
    return path;
  };

  const handleExportSelected = async () => {
    if (selectedTestCases.length === 0) {
      toast({
        title: t('noSelection'),
        description: t('pleaseSelectAtLeastOneToExport'),
        variant: "destructive",
      });
      return;
    }

    try {
      // Get the selected test cases data and fill relations that are not always present in list responses.
      const selectedTestData = await Promise.all(
        apiTestCases
          .filter(tc => selectedIds.has(tc.id))
          .map(async (tc) => {
            const [testSteps, customFieldValues] = await Promise.all([
              tc.test_steps ?? (tc.is_multistep ? testCasesAPI.getSteps(tc.id) : []),
              tc.custom_field_values ?? customFieldsAPI.getValues(tc.id),
            ]);
            return { ...tc, test_steps: testSteps, custom_field_values: customFieldValues };
          })
      );
      const exportCustomFields = customFields.length > 0
        ? customFields
        : currentProjectId
          ? await customFieldsAPI.getDefinitions(currentProjectId, 'test_case')
          : [];

      const csvEscape = (value: unknown) => {
        const text = String(value ?? '').replace(/\0/g, '');
        const sanitized = /^[=+\-@]/.test(text.trimStart()) || /^[\t\r\n]/.test(text) ? `'${text}` : text;
        return `"${sanitized.replace(/"/g, '""')}"`;
      };

      // Keep selected exports compatible with the CSV import mapper and backend export.
      const baseCsvHeaders = [
        'id', 'title', 'description', 'test_type', 'preconditions', 'steps', 'expected_result',
        'priority', 'status', 'reference', 'tags', 'test_suite_id', 'section_id', 'order_index',
        'is_multistep', 'multistep_data', 'created_at', 'updated_at'
      ];
      const usedHeaders = new Set(baseCsvHeaders);
      const usedHeadersLower = new Set(baseCsvHeaders.map((header) => header.toLowerCase()));
      const customFieldHeaders = exportCustomFields.map((field) => {
        let header = field.name?.trim() || field.slug || `custom_field_${field.id}`;
        // Import normalizes headers to lowercase, so compare case-insensitively.
        if (usedHeadersLower.has(header.toLowerCase())) {
          header = field.slug || `${header}_${field.id}`;
        }
        while (usedHeadersLower.has(header.toLowerCase())) {
          header = `${header}_${field.id}`;
        }
        usedHeaders.add(header);
        usedHeadersLower.add(header.toLowerCase());
        return { field, header };
      });
      const csvHeaders = [...baseCsvHeaders, ...customFieldHeaders.map(({ header }) => header)];
      const csvRows = selectedTestData.map(tc => [
        ...[
          tc.id,
          tc.title,
          tc.description || '',
          tc.test_type || 'manual',
          tc.preconditions || '',
          tc.steps || '',
          tc.expected_result || '',
          tc.priority || 'medium',
          tc.status || 'active',
          tc.reference || '',
          (tc.tags || []).map((tag) => tag.name).join(','),
          tc.test_suite_id || currentTestSuiteId || '',
          tc.section_id || '',
          tc.order_index || 0,
          tc.is_multistep ? 'true' : 'false',
          tc.test_steps?.length ? JSON.stringify(tc.test_steps) : '',
          tc.created_at || '',
          tc.updated_at || ''
        ],
        ...customFieldHeaders.map(({ field }) => (
          tc.custom_field_values?.find((value) => value.field_definition_id === field.id)?.value || ''
        )),
      ].map(csvEscape));

      const csvContent = [csvHeaders.map(csvEscape).join(','), ...csvRows.map(row => row.join(','))].join('\n');

      // Create a blob and download the file
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `selected_test_cases_${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      toast({
        title: t('exportComplete'),
        description: t('successfullyExportedTestCases', {count: selectedTestData.length}),
      });

      // Clear selection after export
      const exportedIds = new Set(selectedTestData.map((testCase) => testCase.id));
      setSelectedTestCases((previous) => previous.filter((id) => !exportedIds.has(id)));
    } catch (error) {
      console.error('Export failed:', error);
      toast({
        title: t('exportFailed'),
        description: t('failedToExportSelectedTestCases'),
        variant: "destructive",
      });
    }
  };

  const handleExportCSV = async () => {
    if (!currentProjectId || exporting || unresolvedSection) return;

    setExporting(true);
    try {
      const result = await importExportAPI.exportTestCases(scopedSuiteId ?? undefined, 'csv', {
        projectId: currentProjectId,
        sectionId: selectedSection ? Number(selectedSection.id) : undefined,
        unsectioned: isUnsectionedSelectionValue(selectedTestSuite),
      });

      // Create a blob and download the file
      const blob = new Blob([result.content], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = result.filename || 'test_cases.csv';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      toast({
        title: t('exportComplete'),
        description: result.truncated
          ? t('exportLimitedToRows', { count: result.total_rows || 0 })
          : t('testCasesExportedSuccessfully'),
      });
    } catch (error) {
      console.error('Export failed:', error);
      toast({
        title: t('exportFailed'),
        description: getApiErrorMessage(error, t('failedToExportTestCases')),
        variant: "destructive",
      });
    } finally {
      setExporting(false);
    }
  };

  const handleImportClick = () => {
    if (!canWrite || !currentTestSuiteId) return;
    setImportDestination({ suiteId: currentTestSuiteId, sectionId: selectedSection ? Number(selectedSection.id) : undefined });
    setIsImportDialogOpen(true);
  };

  const leaveImport = (action: 'close' | 'replace', confirmed = false) => {
    if (importPending) return;
    if (importDirty && !confirmed) {
      setDiscardImport(action);
      return;
    }
    setDiscardImport(null);
    setImportDirty(false);
    setImportFile(null);
    setIsImportDragActive(false);
    if (action === 'close') {
      setIsImportDialogOpen(false);
      setImportDestination(null);
    }
  };

  const validateAndSetImportFile = useCallback((file: File | undefined | null): boolean => {
    if (!file) {
      return false;
    }

    if (!file.name.toLowerCase().endsWith('.csv')) {
      toast({
        title: t('invalidFileType'),
        description: t('pleaseSelectCSVFile'),
        variant: "destructive",
      });
      return false;
    }

    if (file.size > 10 * 1024 * 1024) {
      toast({
        title: t('fileTooLarge'),
        description: t('pleaseSelectCSVFileSmallerThan10MB'),
        variant: "destructive",
      });
      return false;
    }

    setImportFile(file);
    return true;
  }, [t, toast]);

  const handleImportFileSelect = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!validateAndSetImportFile(file)) {
      event.target.value = '';
    }
  }, [validateAndSetImportFile]);

  const handleImportDrop = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsImportDragActive(false);
    validateAndSetImportFile(event.dataTransfer.files?.[0]);
  }, [validateAndSetImportFile]);

  // Bulk actions
  const handleSelectAll = (checked: boolean | "indeterminate") => {
    const isChecked = checked === true;
    if (isChecked) {
      // Merge with existing selection so other pages stay selected.
      setSelectedTestCases(prev => Array.from(new Set([...prev, ...pageIds])));
    } else {
      // Only clear the rows visible on the current page.
      setSelectedTestCases(prev => prev.filter(id => !pageIds.includes(id)));
    }
  };

  const handleSelectTestCase = (testCaseId: number, checked: boolean) => {
    if (checked) {
      setSelectedTestCases(prev => (prev.includes(testCaseId) ? prev : [...prev, testCaseId]));
    } else {
      setSelectedTestCases(prev => prev.filter(id => id !== testCaseId));
    }
  };

  // Toggle direction when re-clicking the active column, otherwise start the
  // newly chosen column ascending (instead of inheriting the previous column's
  // direction, which made a fresh column sort backwards half the time).
  const toggleSort = (field: CaseSortField) => {
    if (manualOrder) {
      toggleManualOrder();
      setSortField(field);
      setSortDirection('asc');
      return;
    }
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  const toggleManualOrder = () => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (manualOrder) next.delete('sort');
      else next.set('sort', 'manual');
      return next;
    });
  };

  const confirmBulkDelete = async () => {
    if (!canDelete || isDeleting || selectedTestCases.length === 0) return;

    setIsDeleting(true);
    try {
      // allSettled, not all: one failing row must not discard the outcome of the
      // rows that did delete, nor leave them showing in the table.
      const ids = [...selectedTestCases];
      const outcomes = await Promise.allSettled(ids.map((id) => testCasesAPI.delete(id)));
      const deletedIds = new Set(ids.filter((_, index) => outcomes[index].status === 'fulfilled'));
      const failedCount = ids.length - deletedIds.size;

      setIsBulkDeleteOpen(false);

      if (failedCount === 0) {
        toast({
          title: t('success'),
          description: t('deletedTestCasesSuccessfully', { count: deletedIds.size }),
        });
      } else if (deletedIds.size === 0) {
        toast({
          title: t('error'),
          description: t('failedToDeleteSomeTestCases'),
          variant: "destructive",
        });
      } else {
        toast({
          title: t('partialSuccess'),
          description: t('deletedTestCasesPartial', { count: deletedIds.size, failed: failedCount }),
          variant: "destructive",
        });
      }

      if (deletedIds.size) await removeDeletedCases(deletedIds);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleBulkExecute = async () => {
    if (!canWrite || isBulkExecuting || !currentProjectId || selectedTestCases.length === 0) return;
    setIsBulkExecuting(true);
    try {
      const newRun = await testRunsAPI.create({
        name: t('bulkExecutionRunName', { count: selectedTestCases.length }),
        description: t('bulkExecutionRunDescription', { count: selectedTestCases.length }),
        project_id: currentProjectId,
        status: 'in_progress',
        test_case_ids: selectedTestCases,
      });
      const firstTestCaseId = selectedTestCases[0];
      const firstCase = apiTestCases.find((testCase) => testCase.id === firstTestCaseId);
      navigate(`/projects/${currentProjectId}/test-runs/${newRun.project_seq ?? newRun.id}/test-cases/${firstCase?.project_seq ?? firstTestCaseId}`);
    } catch (error) {
      console.error('Failed to create test run for bulk execution:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToCreateRunForExecution')),
        variant: "destructive",
      });
    } finally {
      setIsBulkExecuting(false);
    }
  };

  const handleEdit = (testCase: TestCase) => {
    if (canWrite) navigate(`${getTestCaseDetailUrl(projectId ? testCase.project_seq ?? testCase.id : testCase.id)}/edit`);
  };

  const handleExecute = (testCase: TestCase) => {
    if (canWrite) navigate(`${getTestCaseDetailUrl(projectId ? testCase.project_seq ?? testCase.id : testCase.id)}/execute`);
  };

  // Helper function to translate field names
  const translateFieldName = (fieldName: string) => {
    const fieldTranslations: Record<string, string> = {
      'title': t('fieldTitle'),
      'is_multistep': t('fieldIsMultistep'),
      'description': t('fieldDescription'),
      'priority': t('fieldPriority'),
      'test_type': t('fieldTestType'),
      'preconditions': t('fieldPreconditions'),
      'steps': t('fieldSteps'),
      'expected_result': t('fieldExpectedResult'),
      'environment': t('fieldEnvironment'),
      'tags': t('tags'),
    };
    return fieldTranslations[fieldName] || fieldName;
  };

  const handleViewHistory = async (testCase: TestCase) => {
    if (!canViewRevisions) return;
    const request = ++revisionRequest.current;
    setSelectedTestCaseForHistory(testCase);
    setHistoryDialogOpen(true);
    setIsLoadingRevisions(true);
    setRevisions([]);
    setRevisionsError(null);

    try {
      const response = await api.get(`/test-cases/${testCase.id}/revisions`);
      if (revisionRequest.current === request) setRevisions(response.data || []);
    } catch (error) {
      console.error('Failed to load revision history:', error);
      if (revisionRequest.current === request) setRevisionsError(getApiErrorMessage(error, t('failedToLoadData')));
    } finally {
      if (revisionRequest.current === request) setIsLoadingRevisions(false);
    }
  };

  const handleCompareRevision = (revision: { revision_number: number }) => {
    if (!selectedTestCaseForHistory) return;
    const { id, project_seq } = selectedTestCaseForHistory;
    navigate(`${getTestCaseDetailUrl(projectId ? project_seq ?? id : id)}/revisions?revision=${revision.revision_number}`);
  };

  const handleRestoreRevision = async () => {
    const revision = revisionToRestore;
    if (!canWrite || !canViewRevisions || !selectedTestCaseForHistory || !revision) return;
    setRevisionToRestore(null);

    try {
      await api.post(`/test-cases/${selectedTestCaseForHistory.id}/revisions/${revision.revision_number}/restore`);
      toast({
        title: t('success') || 'Success',
        description: t('revisionRestored') || `Revision ${revision.revision_number} restored successfully`,
      });
      // Reload the test case data
      loadTestCases();
      setHistoryDialogOpen(false);
    } catch (error) {
      console.error('Failed to restore revision:', error);
      toast({
        title: t('error') || 'Error',
        description: t('failedToRestoreRevision') || 'Failed to restore revision',
        variant: 'destructive',
      });
    }
  };

  const handleCreateTestSuiteForProject = async () => {
    if (!canWrite || isCreatingSuite) return;
    const trimmedSuiteName = suiteName.trim();

    if (!currentProjectId) {
      toast({
        title: t('error'),
        description: t('noProjectSelected'),
        variant: "destructive",
      });
      return;
    }

    if (!trimmedSuiteName) {
      toast({
        title: t('validationError'),
        description: t('pleaseEnterASuiteName'),
        variant: "destructive",
      });
      return;
    }

    try {
      setIsCreatingSuite(true);

      const createdSuite = await testSuitesAPI.create({
        name: trimmedSuiteName,
        description: suiteDescription.trim() || undefined,
        project_id: currentProjectId,
        status: 'active',
      });

      handleScopeSelection(getSuiteSelectionValue(createdSuite.id));
      setTestSuites(prev => [
        ...prev.filter((suite) => suite.id !== createdSuite.id),
        { id: createdSuite.id, project_seq: createdSuite.project_seq, name: createdSuite.name, description: createdSuite.description },
      ]);
      setSuiteName('');
      setSuiteDescription('');
      setIsSuiteDialogOpen(false);

      toast({
        title: t('success'),
        description: t('testSuiteCreatedSuccessfully'),
      });

      await loadSections();
    } catch (error) {
      console.error('Failed to create test suite:', error);
      toast({
        title: t('error'),
        description: t('failedToCreateTestSuiteRetry'),
        variant: "destructive",
      });
    } finally {
      setIsCreatingSuite(false);
    }
  };

  const toggleSectionExpansion = (sectionId: string) => {
    setExpandedSections(prev => {
      const newSet = new Set(prev);
      if (newSet.has(sectionId)) {
        newSet.delete(sectionId);
      } else {
        newSet.add(sectionId);
      }
      return newSet;
    });
  };

  // Row action: stage the case for deletion. The request only goes out once the
  // confirmation dialog is accepted.
  const handleDelete = (testCaseId: number) => {
    const target = apiTestCases.find((tc) => tc.id === testCaseId);
    if (!target) return;
    setTestCaseToDelete(target);
  };

  const confirmDeleteTestCase = async () => {
    if (!canDelete || isDeleting || !testCaseToDelete) return;
    const testCaseId = testCaseToDelete.id;
    setIsDeleting(true);
    try {
      await testCasesAPI.delete(testCaseId);

      setTestCaseToDelete(null);

      toast({
        title: t('success'),
        description: t('testCaseDeletedSuccessfully'),
      });

      await removeDeletedCases(new Set([testCaseId]));
    } catch (error) {
      console.error('Failed to delete test case:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToDeleteTestCase')),
        variant: "destructive",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleMoveTestCase = (testCase: TestCase) => {
    if (!canWrite || isMoving) return;
    setSelectedTestCaseToMove(testCase);
    setDestinationSection(getCaseDestination(testCase));
    setMoveDialogOpen(true);
  };

  const moveCases = async (ids: number[], destination: string): Promise<boolean> => {
    if (!canWrite || isMoving) return false;
    const section = findSectionById(sections, destination);
    const suiteId = section?.test_suite_id ?? getSuiteIdFromSelectionValue(destination);
    const suite = testSuites.find((suite) => suite.id === suiteId);
    if (!suite) return false;

    const sectionName = section?.name ?? `${suite.name} / ${t('unsectioned')}`;
    const cases = apiTestCases.filter((testCase) => ids.includes(testCase.id) && getCaseDestination(testCase) !== destination);
    if (!cases.length) return true;

    setIsMoving(true);
    try {
      const movedIds = new Set<number>();
      for (const testCase of cases) {
        try {
          await testCasesAPI.update(testCase.id, {
            section_id: section ? Number(section.id) : null,
            test_suite_id: suite.id,
          });
          movedIds.add(testCase.id);
        } catch (error) {
          console.error(`Failed to move test case ${testCase.id}:`, error);
        }
      }
      if (movedIds.size) {
        toast({
          title: t('success'),
          description: t('movedTestCasesSuccessfully', { count: movedIds.size, sectionName }),
        });
        setSelectedTestCases((previous) => previous.filter((id) => !movedIds.has(id)));
        await Promise.all([loadTestCases(), loadSections()]);
      }
      if (movedIds.size !== cases.length) {
        toast({ title: t('error'), description: t('failedToMoveTestCases'), variant: 'destructive' });
      }
      return movedIds.size === cases.length;
    } finally {
      setIsMoving(false);
    }
  };

  const handleConfirmMove = async () => {
    if (!selectedTestCaseToMove || !destinationSection) return;
    if (await moveCases([selectedTestCaseToMove.id], destinationSection)) setMoveDialogOpen(false);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || !canWrite || isMoving || typeof active.id !== 'number') return;
    const draggedId = active.id;
    const destination = event.over?.data.current?.destination;
    if (typeof destination === 'string') {
      await moveCases(selectedTestCases.includes(draggedId) ? selectedTestCases : [draggedId], destination);
      return;
    }

    if (!manualOrder || !currentProjectId || typeof over.id !== 'number' || over.id === draggedId) return;
    const from = paginatedTestCases.findIndex((testCase) => testCase.id === draggedId);
    const to = paginatedTestCases.findIndex((testCase) => testCase.id === over.id);
    if (from < 0 || to < 0) return;

    setIsMoving(true);
    try {
      await testCasesAPI.reorder(currentProjectId, draggedId, over.id, from < to);
      await loadTestCases();
    } catch (error) {
      console.error('Failed to reorder test case:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToReorderTestCase')),
        variant: 'destructive',
      });
    } finally {
      setIsMoving(false);
    }
  };

  return (
    <div className="space-y-6" dir={isRTL ? 'rtl' : 'ltr'}>
      {/* Page header */}
      <div className="relative overflow-hidden rounded-lg border border-gray-200 bg-gradient-to-br from-white to-gray-50/60 p-5 dark:border-gray-800 dark:from-gray-900 dark:to-gray-950">
        <div className="pointer-events-none absolute -right-10 -top-12 h-44 w-44 rounded-full bg-blue-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-16 right-24 h-40 w-40 rounded-full bg-indigo-500/10 blur-3xl" />
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-blue-600/20 bg-blue-600/10 text-blue-600 dark:text-blue-400">
              <FileText className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">{t('testCasesTitle')}</h1>
              <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">{t('testCasesDescription')}</p>
            </div>
          </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={testCasesQuery.isFetching || isTestSuiteLoading} onClick={() => void Promise.all([loadTestCases(), loadSections()])} title={t('refreshTestCases')} aria-label={t('refreshTestCases')}>
            <RefreshCw className={`h-4 w-4 ${testCasesQuery.isFetching || isTestSuiteLoading ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant={manualOrder ? 'secondary' : 'outline'} size="sm" onClick={toggleManualOrder} aria-pressed={manualOrder}>
            {t('testCaseManualOrder')}
          </Button>
          {currentTestSuite && (
            <Button
              variant="outline"
              onClick={() =>
                navigate(`/projects/${currentProjectId}/test-suites/${currentTestSuite.project_seq ?? currentTestSuite.id}`)
              }
              title={t('sectionsManagedInTestSuites')}
            >
              <FolderPlus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t('openTestSuiteToManageSections')}
            </Button>
          )}
          <Button variant="outline" onClick={handleExportCSV} disabled={exporting || unresolvedSection || !currentProjectId} aria-busy={exporting}>
            {exporting ? <RefreshCw className="me-2 h-4 w-4 animate-spin" /> : <Download className="me-2 h-4 w-4" />}
            {t('exportCSV')}
          </Button>
          {canWrite && <Button variant="outline" onClick={handleImportClick} disabled={!currentTestSuiteId || isTestSuiteLoading || sectionsFailed || testCasesQuery.data === undefined}>
            <Upload className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
            {t('importCSV')}
          </Button>}
          {isTestSuiteLoading ? (
            <Button disabled>
              {t('loading')}
            </Button>
          ) : sectionsFailed && !currentTestSuiteId ? (
            <Button variant="outline" onClick={loadSections}>{t('retry')}</Button>
          ) : unresolvedSection ? null : !currentTestSuiteId ? (
            <Dialog open={isSuiteDialogOpen} onOpenChange={setIsSuiteDialogOpen}>
              {canWrite && (
                <DialogTrigger asChild>
                  <Button>
                    <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                    {t('createTestSuite')}
                  </Button>
                </DialogTrigger>
              )}
              <DialogContent
                isRTL={isRTL}
                className={`sm:max-w-[600px] ${isRTL ? 'font-vazir' : ''}`}
                dir={isRTL ? 'rtl' : 'ltr'}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && suiteName.trim() && !isCreatingSuite) {
                    e.preventDefault();
                    void handleCreateTestSuiteForProject();
                  }
                }}
              >
                <DialogHeader>
                  <DialogTitle>{t('createNewTestSuite')}</DialogTitle>
                  <DialogDescription>
                    {t('noTestSuiteFound')}
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid grid-cols-4 items-center gap-4">
                    <Label htmlFor="suite-name" className={`text-right ${isRTL ? 'text-left' : ''}`}>
                      {t('suiteName')} <span className="text-red-500">*</span>
                    </Label>
                    <div className="col-span-3 space-y-1">
                      <Input
                        id="suite-name"
                        value={suiteName}
                        onChange={(event) => setSuiteName(event.target.value)}
                        placeholder={t('enterSuiteName')}
                        maxLength={200}
                      />
                      <div className="flex justify-between text-xs text-gray-500">
                        <span>{t('enterSuiteName')}</span>
                        <span>{suiteName.length}/200</span>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 items-start gap-4">
                    <Label htmlFor="suite-description" className={`text-right ${isRTL ? 'text-left' : ''}`}>
                      {t('suiteDescription')}
                    </Label>
                    <Textarea
                      id="suite-description"
                      value={suiteDescription}
                      onChange={(event) => setSuiteDescription(event.target.value)}
                      placeholder={t('enterSuiteDescription')}
                      className="col-span-3"
                      rows={3}
                      maxLength={500}
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setIsSuiteDialogOpen(false)}>
                    {t('cancel')}
                  </Button>
                  <Button onClick={handleCreateTestSuiteForProject} disabled={!suiteName.trim() || isCreatingSuite}>
                    {isCreatingSuite ? t('creating') : t('createTestSuite')}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          ) : (
            <Dialog open={isDialogOpen} onOpenChange={(open) => {
            if (open) {
              handleOpenModal();
            } else {
              handleCloseModal();
            }
          }}>
            {canWrite && (
              <DialogTrigger asChild>
                <Button className="gap-2">
                  <Plus className="h-4 w-4" />
                  {t('addNewTestCase')}
                </Button>
              </DialogTrigger>
            )}
            <DialogContent isRTL={isRTL} className={`flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[860px] ${isRTL ? 'font-vazir' : ''}`} onKeyDown={handleKeyDown}>
              {/* Sticky gradient header */}
              <DialogHeader className="shrink-0 space-y-0 border-b bg-gradient-to-br from-indigo-50 via-white to-white px-6 py-5 text-start dark:from-indigo-950/40 dark:via-slate-900 dark:to-slate-900">
                <div className="flex items-start gap-3 pe-8">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm shadow-indigo-600/30">
                    <FileText className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <DialogTitle className="text-xl font-semibold tracking-tight">{t('createNewTestCase')}</DialogTitle>
                    <DialogDescription className="mt-1 text-sm">
                      {t('createTestCaseDescription')}
                    </DialogDescription>
                  </div>
                </div>
                {selectedTestSuite !== 'all' && (
                  <div className="mt-3 flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-sm text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300">
                    <Folder className="h-4 w-4 shrink-0" />
                    <span className="truncate">{t('testCaseWillBeAddedTo')} <strong className="font-semibold">{getSelectedScopeName()}</strong></span>
                  </div>
                )}
              </DialogHeader>

              {/* Scrollable body */}
              <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
                {/* Basic Information */}
                <section className="overflow-hidden rounded-xl border bg-card shadow-sm transition-shadow hover:shadow-md">
                  <header className="flex items-center gap-2.5 border-b bg-muted/40 px-4 py-3">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-100 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
                      <Info className="h-4 w-4" />
                    </span>
                    <h3 className="text-sm font-semibold">{t('basicInformation')}</h3>
                  </header>
                  <div className="space-y-4 p-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="title" className="text-xs font-medium text-muted-foreground">
                        {t('testCaseTitle')} <span className="text-red-500">*</span>
                      </Label>
                      <Input
                        id="title"
                        ref={titleInputRef}
                        value={testCaseForm.title}
                        onChange={(e) => handleTitleChange(e.target.value)}
                        placeholder={t('testCaseTitle')}
                        className={validationErrors.title ? 'border-red-500 focus:border-red-500' : ''}
                        maxLength={200}
                      />
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        {validationErrors.title
                          ? <span className="text-red-500">{validationErrors.title}</span>
                          : <span />}
                        <span className="ms-auto tabular-nums">{testCaseForm.title.length}/200</span>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="reference" className="text-xs font-medium text-muted-foreground">{t('reference')}</Label>
                      <ReferenceField
                        value={testCaseForm.reference}
                        onChange={(value) => handleFieldChange('reference', value)}
                        projectId={currentProjectId ?? undefined}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="tags" className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <Tag className="h-3.5 w-3.5" /> {t('tags')}
                      </Label>
                      <TagChipInput
                        id="tags"
                        projectId={currentProjectId ?? null}
                        value={testCaseForm.tags}
                        onChange={handleTagsChange}
                        className={validationErrors.tags ? '[&>div]:border-red-500' : ''}
                      />
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        {validationErrors.tags
                          ? <span className="text-red-500">{validationErrors.tags}</span>
                          : <span>{t('tagsHelper')}</span>}
                      </div>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="type" className="text-xs font-medium text-muted-foreground">{t('fieldTestType')} <span className="text-red-500">*</span></Label>
                        <Select value={testCaseForm.test_type} onValueChange={handleTestTypeChange} disabled={isEnumsLoading}>
                          <SelectTrigger ref={testTypeRef} className={validationErrors.test_type ? 'border-red-500 focus:border-red-500' : ''}>
                            <SelectValue placeholder={isEnumsLoading ? t('loading') : t('selectTestType')} />
                          </SelectTrigger>
                          <SelectContent>
                            {testTypeOptions.length === 0 && !isEnumsLoading ? (
                              <div className="p-2">
                                <div className="text-sm text-gray-500 mb-2">{t('noTestTypesAvailable')}</div>
                                {!isCreatingTestType ? (
                                  <div>
                                    <Input
                                      placeholder={t('enterNewTestTypeName')}
                                      value={newTestTypeName}
                                      onChange={(e) => setNewTestTypeName(e.target.value)}
                                      className="mb-2"
                                    />
                                    <Button
                                      onClick={handleCreateTestType}
                                      disabled={!newTestTypeName.trim()}
                                      size="sm"
                                      className="w-full"
                                    >
                                      <Plus className="h-4 w-4 me-2" />
                                      {t('createNewTestType')}
                                    </Button>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-center py-2">
                                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600 me-2"></div>
                                    {t('creating')}
                                  </div>
                                )}
                              </div>
                            ) : (
                              testTypeOptions.map((option) => (
                                <SelectItem key={option.value} value={option.value}>
                                  {option.label}
                                </SelectItem>
                              ))
                            )}
                          </SelectContent>
                        </Select>
                        {validationErrors.test_type && (
                          <p className="text-red-500 text-xs">{validationErrors.test_type}</p>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="priority" className="text-xs font-medium text-muted-foreground">{t('fieldPriority')} <span className="text-red-500">*</span></Label>
                        <Select value={testCaseForm.priority} onValueChange={handlePriorityChange} disabled={isEnumsLoading}>
                          <SelectTrigger ref={priorityRef} className={validationErrors.priority ? 'border-red-500 focus:border-red-500' : ''}>
                            <SelectValue placeholder={isEnumsLoading ? t('loading') : t('selectPriority')} />
                          </SelectTrigger>
                          <SelectContent>
                            {priorityOptions.length === 0 && !isEnumsLoading ? (
                              <div className="p-2">
                                <div className="text-sm text-gray-500 mb-2">{t('noPrioritiesAvailable')}</div>
                                {!isCreatingPriority ? (
                                  <div>
                                    <Input
                                      placeholder={t('enterNewPriorityName')}
                                      value={newPriorityName}
                                      onChange={(e) => setNewPriorityName(e.target.value)}
                                      className="mb-2"
                                    />
                                    <div className="flex gap-2 mb-2">
                                      <Label htmlFor="priority-value" className="text-xs">{t('value')} (1-4):</Label>
                                      <Input
                                        id="priority-value"
                                        type="number"
                                        min="1"
                                        max="4"
                                        value={newPriorityValue}
                                        onChange={(e) => setNewPriorityValue(parseInt(e.target.value) || 2)}
                                        className="w-20"
                                      />
                                    </div>
                                    <Button
                                      onClick={handleCreatePriority}
                                      disabled={!newPriorityName.trim()}
                                      size="sm"
                                      className="w-full"
                                    >
                                      <Plus className="h-4 w-4 me-2" />
                                      {t('createNewPriority')}
                                    </Button>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-center py-2">
                                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600 me-2"></div>
                                    {t('creating')}
                                  </div>
                                )}
                              </div>
                            ) : (
                              priorityOptions.map((option) => (
                                <SelectItem key={option.value} value={option.value}>
                                  {option.label}
                                </SelectItem>
                              ))
                            )}
                          </SelectContent>
                        </Select>
                        {validationErrors.priority && (
                          <p className="text-red-500 text-xs">{validationErrors.priority}</p>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                {/* Requirements Linking */}
                <section className="overflow-hidden rounded-xl border bg-card shadow-sm transition-shadow hover:shadow-md">
                  <header className="flex items-center justify-between gap-3 border-b bg-muted/40 px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-100 text-sky-600 dark:bg-sky-950/60 dark:text-sky-400">
                        <Link2 className="h-4 w-4" />
                      </span>
                      <h3 className="text-sm font-semibold">{t('requirements')}</h3>
                      {linkedRequirements.length > 0 && (
                        <Badge variant="secondary" className="h-5 px-1.5 text-xs">{linkedRequirements.length}</Badge>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        loadAvailableRequirements();
                        setIsRequirementDialogOpen(true);
                      }}
                    >
                      <Plus className="h-4 w-4 me-2" />
                      {t('linkRequirements')}
                    </Button>
                  </header>
                  <div className="p-4">
                    {linkedRequirements.length > 0 ? (
                      <div className="space-y-2">
                        {linkedRequirements.map((requirement) => (
                          <div key={requirement.id} className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3 transition-colors hover:bg-muted/60">
                            <div className="flex min-w-0 items-center gap-3">
                              <div className="h-2 w-2 shrink-0 rounded-full bg-sky-500" />
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium">{requirement.title}</p>
                                <p className="truncate text-xs text-muted-foreground">{requirement.reference}</p>
                              </div>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => handleUnlinkRequirement(requirement.id)}
                              className="shrink-0 text-red-500 hover:text-red-700"
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-lg border-2 border-dashed border-muted-foreground/20 py-6 text-center text-muted-foreground">
                        <FileText className="mx-auto mb-2 h-8 w-8 text-muted-foreground/40" />
                        <p className="text-sm">{t('noRequirementsLinked')}</p>
                        <p className="mt-1 text-xs">{t('clickLinkRequirements')}</p>
                      </div>
                    )}
                  </div>
                </section>

                {/* Test Details */}
                <section className="overflow-hidden rounded-xl border bg-card shadow-sm transition-shadow hover:shadow-md">
                  <header className="flex items-center gap-2.5 border-b bg-muted/40 px-4 py-3">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
                      <ListChecks className="h-4 w-4" />
                    </span>
                    <h3 className="text-sm font-semibold">{t('testDetails')}</h3>
                  </header>
                  <div className="space-y-4 p-4">
                  <div className="rounded-lg border border-indigo-200 bg-gradient-to-br from-indigo-50 to-purple-50/50 p-3 dark:border-indigo-900 dark:from-indigo-950/40 dark:to-purple-950/20">
                    <div className="mb-2 flex items-center gap-2 text-sm font-medium">
                      <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                      {t('aiTestCaseAssistant')}
                    </div>
                     {aiStatusQuery.isLoading ? (
                      <div className="mb-2 rounded-md border border-slate-200 bg-white/70 p-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
                        <Loader2 className="inline h-3.5 w-3.5 animate-spin me-1" />
                        {t('loading')}
                      </div>
                     ) : aiStatusQuery.isError || (aiStatus && !aiStatus.available) ? (
                      <div className="mb-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                        <AlertTriangle className="inline h-3.5 w-3.5 me-1" />
                         {t(aiStatusQuery.isError ? 'failedToLoadData' : 'aiEnabledTokenMissing')}
                         {aiStatusQuery.isError && <Button type="button" variant="link" size="sm" onClick={() => void aiStatusQuery.refetch()}>{t('retry')}</Button>}
                      </div>
                    ) : (
                      <p className="mb-2 text-xs text-slate-600 dark:text-slate-300">{t('aiDraftReviewRequired')}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {([
                        ['suggest_steps', t('suggestSteps')],
                        ['improve_expected_result', t('improveExpectedResult')],
                        ['add_negative_cases', t('addNegativeCases')],
                        ['convert_to_gherkin', t('convertToGherkin')],
                        ['split_broad_case', t('splitBroadCase')],
                      ] as [AIAssistantAction, string][]).map(([action, label]) => (
                         <Button key={action} type="button" variant="outline" size="sm" onClick={() => runAIDraftAssistant(action)} disabled={aiAssistantLoading || !currentProjectId || !aiStatus?.available || aiStatusQuery.isError}>
                          {aiAssistantLoading && aiAssistantAction === action ? <Loader2 className="h-4 w-4 animate-spin me-2" /> : <Wand2 className="h-4 w-4 me-2" />}
                          {label}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="description">{t('testCaseDescription')}</Label>
                    <ContentEditor
                      value={testCaseForm.description}
                      onChange={(value) => handleFieldChange('description', value)}
                      placeholder={t('describeTestCase')}
                      format="markdown"
                      minHeight="120px"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="precondition">{t('fieldPreconditions')}</Label>
                    <ContentEditor
                      value={testCaseForm.preconditions}
                      onChange={(value) => handleFieldChange('preconditions', value)}
                      placeholder={t('describePreconditions')}
                      format="markdown"
                      minHeight="120px"
                    />
                  </div>
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label htmlFor="test-steps">{t('fieldSteps')}</Label>
                      <div className="inline-flex items-center rounded-lg border bg-muted/50 p-0.5 text-sm">
                        <button
                          type="button"
                          onClick={() => handleMultistepToggle(false)}
                          className={`rounded-md px-3 py-1 font-medium transition-colors ${
                            !testCaseForm.is_multistep ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {t('simple')}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMultistepToggle(true)}
                          className={`rounded-md px-3 py-1 font-medium transition-colors ${
                            testCaseForm.is_multistep ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {t('multistep')}
                        </button>
                      </div>
                    </div>
                    {!testCaseForm.is_multistep ? (
                      <ContentEditor
                        value={testCaseForm.steps}
                        onChange={(value) => handleFieldChange('steps', value)}
                        placeholder={t('stepPlaceholder')}
                        format="markdown"
                        minHeight="180px"
                      />
                    ) : (
                      <div className="space-y-4">
                        {testSteps.map((step) => (
                          <div key={step.step_number} className="border rounded-lg p-4 space-y-3">
                            <div className="flex items-center justify-between">
                              <h4 className="font-medium">{t('stepNumber', {number: step.step_number})}</h4>
                              {testSteps.length > 1 && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleRemoveStep(step.step_number)}
                                  className="text-red-500 hover:text-red-700"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              )}
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                              <div className="space-y-2">
                                <Label>{t('action')}</Label>
                                <Textarea
                                  value={step.action}
                                  onChange={(e) => handleStepChange(step.step_number, 'action', e.target.value)}
                                  placeholder={t('describeAction')}
                                  rows={3}
                                />
                              </div>
                              <div className="space-y-2">
                                <Label>{t('fieldExpectedResult')}</Label>
                                <Textarea
                                  value={step.expected_result}
                                  onChange={(e) => handleStepChange(step.step_number, 'expected_result', e.target.value)}
                                  placeholder={t('describeExpectedResult')}
                                  rows={3}
                                />
                              </div>
                            </div>
                            <div className="space-y-2">
                              <Label>{t('stepType')}</Label>
                              <Select
                                value={step.step_type}
                                onValueChange={(value) => handleStepChange(step.step_number, 'step_type', value)}
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="manual">{t('manual')}</SelectItem>
                                  <SelectItem value="automated">{t('automated')}</SelectItem>
                                  <SelectItem value="verification">{t('verification')}</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                        ))}
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={handleAddStep}
                            className="flex-1"
                          >
                            <Plus className="h-4 w-4 me-2" />
                            {t('addStep')}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              loadAvailableSharedSteps();
                              setIsSharedStepsDialogOpen(true);
                            }}
                            className="flex-1"
                          >
                            <Layers className="h-4 w-4 me-2" />
                            {t('insertSharedStep')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                  {!testCaseForm.is_multistep && (
                    <div className="space-y-2">
                      <Label htmlFor="expected-results">{t('fieldExpectedResult')}</Label>
                      <ContentEditor
                        value={testCaseForm.expected_result}
                        onChange={(value) => handleFieldChange('expected_result', value)}
                        placeholder={t('describeExpectedOutcome')}
                        format="markdown"
                        minHeight="150px"
                      />
                    </div>
                  )}
                  </div>
                </section>

                {/* Custom Fields with Optimized Loading */}
                 {(customFields.length > 0 || customFieldsUnavailable) && (
                  <section className="overflow-hidden rounded-xl border bg-card shadow-sm transition-shadow hover:shadow-md">
                    <header className="flex items-center gap-2.5 border-b bg-muted/40 px-4 py-3">
                      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-100 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
                        <SlidersHorizontal className="h-4 w-4" />
                      </span>
                      <h3 className="text-sm font-semibold">{t('customFields')}</h3>
                    </header>
                    <div className="p-4">
                    {isCustomFieldsLoading ? (
                      <div className="space-y-4">
                        {/* Show skeleton loaders while custom fields are loading */}
                        {Array.from({ length: 2 }).map((_, index) => (
                          <div key={index} className="space-y-1.5">
                            <div className="h-4 w-28 bg-gray-200 dark:bg-gray-700 rounded animate-pulse"></div>
                            <div className="h-10 bg-gray-200 dark:bg-gray-700 rounded animate-pulse"></div>
                          </div>
                        ))}
                      </div>
                     ) : customFieldsQuery.isError ? (
                       <div role="alert" className="flex flex-wrap items-center gap-2">
                         <span>{t('failedToLoadCustomFields')}</span>
                         <Button type="button" variant="outline" size="sm" onClick={() => void customFieldsQuery.refetch()}>{t('retry')}</Button>
                       </div>
                     ) : (
                      <div className="grid gap-4 sm:grid-cols-2">
                        {customFields.map((field) => {
                          const id = `field-${field.id}`;
                          const value = customFieldValues[field.id] ?? field.default_value ?? '';
                          const error = validationErrors[`custom_${field.id}`];
                          const options = field.field_type === 'boolean'
                            ? [{ value: 'true', label: t('yes') }, { value: 'false', label: t('no') }]
                            : parseCustomFieldOptions(field.options).map((option) => ({ value: option, label: option }));
                          const selectedOptions = parseMultiSelectValues(value);
                          return (
                            <div key={field.id} className="space-y-1.5">
                              <Label id={`${id}-label`} htmlFor={id} className="text-xs font-medium text-muted-foreground">
                                {field.name}
                                {field.is_required && (
                                  <>
                                    <span className="ms-1 text-red-500" aria-hidden="true">*</span>
                                    <span className="sr-only"> ({t('required')})</span>
                                  </>
                                )}
                              </Label>
                              {field.field_type === 'multiselect' ? (
                                <div role="group" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-3">
                                  {options.map((option, index) => (
                                    <label key={option.value} className="flex items-center gap-2 text-sm">
                                      <Checkbox
                                        ref={index === 0 ? (element) => { customFieldRefs.current[field.id] = element; } : undefined}
                                        checked={selectedOptions.includes(option.value)}
                                        onCheckedChange={(checked) => handleCustomFieldChange(field.id, formatMultiSelectValues(
                                          checked === true
                                            ? [...selectedOptions, option.value]
                                            : selectedOptions.filter((selected) => selected !== option.value)
                                        ))}
                                      />
                                      {option.label}
                                    </label>
                                  ))}
                                </div>
                              ) : ['boolean', 'select'].includes(field.field_type) ? (
                                <Select value={value} dir={isRTL ? 'rtl' : 'ltr'} onValueChange={(next) => handleCustomFieldChange(field.id, next === '__none__' ? '' : next)}>
                                  <SelectTrigger id={id} ref={(element) => { customFieldRefs.current[field.id] = element; }} aria-required={field.is_required || undefined} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}>
                                    <SelectValue placeholder={field.description || field.name} />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="__none__">{t('clearValue')}</SelectItem>
                                    {options.map((option) => (
                                      <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              ) : (
                                <Input
                                  id={id}
                                  ref={(element) => { customFieldRefs.current[field.id] = element; }}
                                  type={field.field_type}
                                  step={field.field_type === 'number' && !field.validation_rules?.integer_only ? 'any' : undefined}
                                  value={field.field_type === 'date' ? value.slice(0, 10) : value}
                                  onChange={(event) => handleCustomFieldChange(field.id, event.target.value)}
                                  placeholder={field.description}
                                  aria-required={field.is_required || undefined}
                                  aria-invalid={Boolean(error)}
                                  aria-describedby={error ? `${id}-error` : undefined}
                                />
                              )}
                              {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    </div>
                  </section>
                )}
              </div>

              {/* Sticky footer */}
              <DialogFooter className="shrink-0 flex-col gap-2 border-t bg-muted/30 px-6 py-4 sm:flex-row sm:items-center">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground sm:me-auto">
                  <Info className="h-3.5 w-3.5" />
                  {t('toSubmit')}
                </div>
                <Button variant="outline" onClick={handleCloseModal}>
                  {t('cancel')}
                </Button>
                 <Button onClick={handleCreateTestCase} disabled={isCreating || customFieldsUnavailable || isEnumsLoading} className="gap-2 transition-all duration-200">
                  {isCreating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  {isCreating ? t('creating') : t('createTestCase')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          )}

          <Dialog open={aiAssistantDialogOpen} onOpenChange={setAiAssistantDialogOpen}>
            <DialogContent isRTL={isRTL} className="max-w-3xl">
              <DialogHeader>
                <DialogTitle>{t('aiAssistantResult')}</DialogTitle>
                <DialogDescription>{t('aiAssistantResultDesc')}</DialogDescription>
              </DialogHeader>
              <div className="max-h-[60vh] space-y-4 overflow-y-auto py-2 text-sm">
                {aiAssistantResult?.warnings?.map((warning: string, index: number) => (
                  <div key={index} className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                    {warning}
                  </div>
                ))}
                {aiAssistantResult?.expected_result && <AIPreviewBlock title={t('expectedResult')} value={aiAssistantResult.expected_result} />}
                {aiAssistantResult?.gherkin && <AIPreviewBlock title={t('gherkinSyntax')} value={aiAssistantResult.gherkin} />}
                {Array.isArray(aiAssistantResult?.steps) && aiAssistantResult.steps.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="font-medium">{t('testSteps')}</h3>
                    {aiAssistantResult.steps.map((step: any, index: number) => (
                      <div key={index} className="rounded-md border p-3 dark:border-slate-800">
                        <p className="font-medium">{index + 1}. {step.action}</p>
                        <p className="mt-1 text-muted-foreground">{step.expected_result}</p>
                      </div>
                    ))}
                  </div>
                )}
                {Array.isArray(aiAssistantResult?.drafts) && aiAssistantResult.drafts.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="font-medium">{t('generatedDrafts')}</h3>
                    {aiAssistantResult.drafts.map((draft: any, index: number) => (
                      <div key={index} className="rounded-md border p-3 dark:border-slate-800">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{draft.title}</p>
                          {typeof draft.confidence === 'number' && <Badge variant="outline">{t('aiConfidence', { confidence: Math.round(draft.confidence * 100) })}</Badge>}
                        </div>
                        <p className="mt-1 text-muted-foreground">{draft.description}</p>
                      </div>
                    ))}
                  </div>
                )}
                {!aiAssistantResult?.expected_result && !aiAssistantResult?.gherkin && (!Array.isArray(aiAssistantResult?.steps) || aiAssistantResult.steps.length === 0) && (!Array.isArray(aiAssistantResult?.drafts) || aiAssistantResult.drafts.length === 0) && (
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                    {t('aiNoDraftContent')}
                  </div>
                )}
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAiAssistantDialogOpen(false)}>{t('cancel')}</Button>
                <Button type="button" onClick={applyAIAssistantResult}>{t('applyDraft')}</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Unsaved Changes Confirmation Dialog */}
          <Dialog open={showUnsavedDialog} onOpenChange={setShowUnsavedDialog}>
            <DialogContent isRTL={isRTL} className="sm:max-w-[400px]">
              <DialogHeader>
                <DialogTitle>{t('unsavedChangesTitle')}</DialogTitle>
                <DialogDescription>
                  {t('unsavedChangesModalMessage')}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => handleUnsavedConfirm(false)}>
                  {t('keepEditingModal')}
                </Button>
                <Button onClick={() => handleUnsavedConfirm(true)}>
                  {t('discardChangesModal')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
        </div>
      </div>

      {/* Summary stats */}
      {(() => {
        const stats = [
          { label: t('totalTestCases'), value: headerStatCounts.total, icon: FileText, tint: 'text-blue-600 dark:text-blue-400', ring: 'bg-blue-500/10' },
          { label: t('highPriority'), value: headerStatCounts.highPriority, icon: AlertTriangle, tint: 'text-amber-600 dark:text-amber-400', ring: 'bg-amber-500/10' },
          { label: t('automated'), value: headerStatCounts.automated, icon: Wand2, tint: 'text-emerald-600 dark:text-emerald-400', ring: 'bg-emerald-500/10' },
          { label: t('testSuites'), value: headerStatCounts.suites, icon: Layers, tint: 'text-indigo-600 dark:text-indigo-400', ring: 'bg-indigo-500/10' },
        ];
        const statsLoading = loading && headerStatCounts.total === 0;
        return (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {stats.map((s) => (
              <div
                key={s.label}
                className="flex items-center gap-3 rounded-lg border border-gray-200 bg-white p-4 transition-colors hover:border-gray-300 dark:border-gray-800 dark:bg-gray-900 dark:hover:border-gray-700"
              >
                <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${s.ring} ${s.tint}`}>
                  <s.icon className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  {statsLoading
                    ? <div className="h-7 w-10 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
                    : <div className="text-2xl font-bold leading-none text-gray-900 dark:text-white">{s.value}</div>}
                  <div className="mt-1 truncate text-xs font-medium text-gray-500 dark:text-gray-400">{s.label}</div>
                </div>
              </div>
            ))}
          </div>
        );
      })()}

      <DndContext
        sensors={sensors}
        collisionDetection={(args) => {
          const targets = args.droppableContainers.filter((container) => container.id !== args.active.id);
          const collisionArgs = { ...args, droppableContainers: targets };
          return args.pointerCoordinates ? pointerWithin(collisionArgs) : rectIntersection(collisionArgs);
        }}
        onDragStart={() => { if (!manualOrder) setSectionsPanelCollapsed(false); }}
        onDragEnd={handleDragEnd}
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:gap-6">
          {/* Sections Sidebar */}
        {sectionsPanelCollapsed ? (
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setSectionsPanelCollapsed(false)}
              title={t('sections')}
              className="group flex h-full min-h-[7rem] w-12 flex-col items-center gap-3 rounded-2xl border border-gray-200/80 bg-gradient-to-b from-white to-gray-50 py-4 shadow-sm transition-all duration-300 hover:border-blue-300 hover:from-blue-50/60 hover:shadow-md dark:border-gray-800 dark:from-gray-900 dark:to-gray-900/60 dark:hover:border-blue-800/70 dark:hover:from-blue-950/30"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600/10 text-blue-600 transition-colors group-hover:bg-blue-600 group-hover:text-white dark:text-blue-400">
                <Layers className="h-4 w-4" />
              </span>
              <span
                className="flex-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-400 [writing-mode:vertical-rl] group-hover:text-blue-600 dark:text-gray-500 dark:group-hover:text-blue-400"
                style={{ transform: 'rotate(180deg)' }}
              >
                {t('sections')}
              </span>
              <span className="flex h-6 w-6 items-center justify-center rounded-full text-gray-400 transition-all group-hover:bg-blue-600/10 group-hover:text-blue-600 dark:text-gray-500 dark:group-hover:text-blue-400">
                <ChevronRight className="h-4 w-4 rtl:rotate-180" />
              </span>
            </button>
          </div>
        ) : (
        <div className="w-full shrink-0 duration-300 animate-in fade-in slide-in-from-left-3 lg:w-64">
          <div className="overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm transition-shadow hover:shadow-md dark:border-gray-800 dark:bg-gray-900 lg:sticky lg:top-4">
            <div className="flex items-center justify-between gap-2 border-b border-gray-100 bg-gradient-to-r from-gray-50/80 to-transparent px-4 py-3 dark:border-gray-800 dark:from-gray-900/60">
              <span className="flex items-center gap-2 text-sm font-semibold text-gray-800 dark:text-gray-100">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600/10 text-blue-600 dark:text-blue-400">
                  <Layers className="h-4 w-4" />
                </span>
                {t('sections')}
              </span>
              <div className="flex items-center gap-0.5">
                {currentTestSuite && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 rounded-lg p-0 text-gray-500 hover:bg-blue-600/10 hover:text-blue-600 dark:text-gray-400"
                    onClick={() =>
                      navigate(`/projects/${currentProjectId}/test-suites/${currentTestSuite.project_seq ?? currentTestSuite.id}`)
                    }
                    title={t('sectionsManagedInTestSuites')}
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 rounded-lg p-0 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800"
                  onClick={() => setSectionsPanelCollapsed(true)}
                  title={t('collapse')}
                >
                  <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
                </Button>
              </div>
            </div>
            <div className="p-3">
              <div className="space-y-3">
                {/* Search input for sections */}
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400 rtl:left-auto rtl:right-3" />
                  <Input
                    placeholder={t('searchSections')}
                    value={sectionSearchQuery}
                    onChange={(e) => setSectionSearchQuery(e.target.value)}
                    className="h-9 rounded-xl border-gray-200 bg-gray-50/60 pl-9 text-xs transition-colors focus-visible:bg-white rtl:pl-3 rtl:pr-9 dark:border-gray-800 dark:bg-gray-800/40"
                  />
                </div>

                <div className="max-h-[calc(100vh-13rem)] space-y-1 overflow-y-auto pr-0.5">
                  <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.15em] text-gray-400 dark:text-gray-500">
                    {t('testCaseSections')}
                  </div>
                  <button
                    type="button"
                    className={`group flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition-all duration-200 ${
                      selectedTestSuite === 'all'
                        ? 'bg-blue-600/10 text-blue-700 shadow-sm dark:bg-blue-500/15 dark:text-blue-300'
                        : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800'
                    }`}
                    onClick={() => handleScopeSelection('all')}
                  >
                    <Folder className="h-4 w-4 shrink-0 text-blue-500" />
                    <span className="flex-1 truncate text-left rtl:text-right">{t('testCasesTitle')}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${
                      selectedTestSuite === 'all'
                        ? 'bg-blue-600 text-white'
                        : 'bg-gray-100 text-gray-500 group-hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400'
                  }`}>
                    {apiTestCases.length}
                  </span>
                </button>

                {/* Group sections by test suite */}
                {isTestSuiteLoading ? (
                  <div className="space-y-3 py-1" role="status" aria-busy="true" aria-label={t('loading')}>
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div key={i} className="space-y-1">
                        <div className="flex items-center gap-2 px-3 py-2">
                          <div className="h-4 w-4 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
                          <div className="h-3.5 flex-1 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
                        </div>
                        <div className="ml-4 space-y-1.5 rtl:ml-0 rtl:mr-4">
                          <div className="h-3 w-3/4 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />
                          <div className="h-3 w-2/3 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : sectionsFailed && testSuites.length === 0 ? (
                  <div className="space-y-2 px-3 py-4 text-center">
                    <p role="alert" className="text-sm text-destructive">{t('failedToLoadTestSuites')}</p>
                    <Button variant="outline" size="sm" onClick={loadSections}>{t('retry')}</Button>
                  </div>
                ) : (() => {
                  // Filter sections recursively based on search query
                  const filterSections = (sections: Section[], query: string): Section[] => {
                    if (!query.trim()) return sections;

                    const lowerQuery = query.trim().toLowerCase();

                    return sections.reduce((filtered: Section[], section) => {
                      // Check if current section matches
                      const sectionMatches = section.name.toLowerCase().includes(lowerQuery)
                        || section.test_suite_name?.toLowerCase().includes(lowerQuery);

                      // Filter children recursively
                      const filteredChildren = section.children
                        ? filterSections(section.children, query)
                        : [];

                      // Include section if it matches or has matching children
                      if (sectionMatches || filteredChildren.length > 0) {
                        filtered.push({
                          ...section,
                          children: sectionMatches ? section.children : filteredChildren,
                        });
                      }

                      return filtered;
                    }, []);
                  };

                  const normalizedQuery = sectionSearchQuery.trim().toLowerCase();
                  const sectionsBySuite = new Map<number, { name: string; sections: Section[]; matchesSuite: boolean }>();

                  testSuites.forEach((suite) => {
                    const matchesSuite = !normalizedQuery || suite.name.toLowerCase().includes(normalizedQuery);
                    const matchesUnsectioned = !!normalizedQuery && t('unsectioned').toLowerCase().includes(normalizedQuery);
                    if (matchesSuite || matchesUnsectioned || !normalizedQuery) {
                      sectionsBySuite.set(suite.id, {
                        name: suite.name,
                        sections: [],
                        matchesSuite,
                      });
                    }
                  });

                  // Apply search filter first
                  const filteredSections = filterSections(sections, sectionSearchQuery);

                  filteredSections.forEach(section => {
                    if (section.test_suite_id) {
                      if (!sectionsBySuite.has(section.test_suite_id)) {
                        sectionsBySuite.set(section.test_suite_id, {
                          name: section.test_suite_name || t('unknownSuite'),
                          sections: [],
                          matchesSuite: false,
                        });
                      }
                      sectionsBySuite.get(section.test_suite_id)!.sections.push(section);
                    }
                  });

                  // Show message if no results
                  if (sectionSearchQuery.trim() && sectionsBySuite.size === 0) {
                    return (
                      <div className="text-center py-6 px-3">
                        <Search className="h-8 w-8 text-gray-400 mx-auto mb-2" />
                        <p className="text-xs text-gray-500">{t('noSectionsFound')}</p>
                        <p className="text-xs text-gray-400 mt-1">{t('tryDifferentSearchTerm')}</p>
                      </div>
                    );
                  }

                  return Array.from(sectionsBySuite.entries()).map(([suiteId, suiteData]) => (
                    <div key={suiteId} className="mb-2 mt-1">
                      <button
                        type="button"
                        className={`group mb-0.5 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-all duration-200 ${
                          selectedTestSuite === getSuiteSelectionValue(suiteId)
                            ? 'bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                            : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800'
                        }`}
                        onClick={() => handleScopeSelection(getSuiteSelectionValue(suiteId))}
                      >
                        <Folder className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                        <span className="min-w-0 flex-1 truncate text-left rtl:text-right">
                          {suiteData.name}
                        </span>
                        <span className="shrink-0 text-[11px] font-medium text-gray-400">
                          {t('testCasesCountSimple', { count: casesBySuite.get(suiteId)?.cases.length ?? 0 })}
                        </span>
                      </button>
                      <div className="ml-2 space-y-0.5 border-l border-gray-100 pl-2 rtl:border-l-0 rtl:border-r rtl:pl-0 rtl:pr-2 dark:border-gray-800">
                        {(() => {
                          const unsectionedValue = getUnsectionedSelectionValue(suiteId);
                          const unsectionedCount = casesBySuite.get(suiteId)?.unsectioned.length ?? 0;
                          const unsectionedMatches = t('unsectioned').toLowerCase().includes(normalizedQuery);
                          const showUnsectioned = !normalizedQuery || suiteData.matchesSuite || unsectionedMatches;

                          return (
                            <>
                              {showUnsectioned && (
                                <TestCaseDropTarget destination={unsectionedValue}>
                                  <button
                                    type="button"
                                    className={`group flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-normal transition-all duration-200 ${
                                      selectedTestSuite === unsectionedValue
                                        ? 'bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                                        : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                                    }`}
                                    onClick={() => handleScopeSelection(unsectionedValue)}
                                    title={t('unsectionedTooltip')}
                                  >
                                    <Folder className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                                    <span className="min-w-0 flex-1 truncate text-left rtl:text-right">{t('unsectioned')}</span>
                                    <span className="shrink-0 rounded-full bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-500 dark:bg-gray-800">
                                      {unsectionedCount}
                                    </span>
                                  </button>
                                </TestCaseDropTarget>
                              )}
                              {suiteData.sections.length > 0 ? (
                                renderSectionTree(suiteData.sections)
                              ) : (
                                <p className="px-3 py-1.5 text-xs text-gray-500">{t('noSectionsYetForSuite')}</p>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  ));
                })()}
                </div>
              </div>
            </div>
          </div>
        </div>
        )}

        {/* Main Content */}
        <div className="flex-1 min-w-0 space-y-4">
          {/* Breadcrumb Navigation */}
          {(() => {
            const breadcrumbPath = getBreadcrumbPath();
            return breadcrumbPath.length >= 1 ? (
              <div className="rounded-lg border border-gray-200 bg-white px-4 py-2.5 dark:border-gray-800 dark:bg-gray-900">
                <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                  <Folder className="h-4 w-4 text-blue-500" />
                  {breadcrumbPath.map((section, index) => (
                    <div key={section.id} className="flex items-center gap-2">
                      {index > 0 && <ChevronRight aria-hidden className="h-3 w-3 text-gray-400 rtl:rotate-180" />}
                      <button
                        onClick={() => handleScopeSelection(section.id)}
                        className={`hover:text-blue-600 dark:hover:text-blue-400 transition-colors ${
                          index === breadcrumbPath.length - 1
                            ? 'text-blue-600 dark:text-blue-400 font-medium'
                            : 'hover:underline'
                        }`}
                      >
                        {section.name}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null;
          })()}

          {/* Search Bar and Bulk Actions */}
          <div className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="w-full sm:max-w-md sm:flex-1">
                <TestCaseSearchBar
                  value={searchQuery}
                  onChange={setSearchQuery}
                  placeholder={t('searchTestCases')}
                  groups={searchSuggestionGroups}
                  isRTL={isRTL}
                  resultCount={filteredAndSortedTestCases.length}
                  resultLabel={t('results')}
                />
              </div>
              {selectedTestCases.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 dark:border-blue-900 dark:bg-blue-950/40">
                  <span className="text-sm font-medium text-blue-700 dark:text-blue-300">
                    {t('selectedCount', { count: selectedTestCases.length })}
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedTestCases([])}>{t('deselectAll')}</Button>
                  {canWrite && <Button variant="outline" size="sm" onClick={() => setBulkEditOpen(true)}>
                    <Edit className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} /> {t('bulkEdit')}
                  </Button>}
                  {canWrite && <Button variant="outline" size="sm" onClick={handleBulkExecute} disabled={isBulkExecuting} className="text-blue-600">
                    <Play className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} /> {t('execute')}
                  </Button>}
                  <Button variant="outline" size="sm" onClick={handleExportSelected} className="text-green-600">
                    <Download className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} /> {t('exportCSV')}
                  </Button>
                  {canDelete && <Button variant="outline" size="sm" onClick={() => setIsBulkDeleteOpen(true)} className="text-red-600">
                    <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} /> {t('delete')}
                  </Button>}
                </div>
              )}
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-center gap-3 border-t border-gray-100 pt-4 dark:border-gray-800">
              <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
                <Filter className="h-4 w-4" />
                <span className="text-sm font-medium">{t('filters')}</span>
              </div>
              {currentProjectId && (
                <SavedFilters
                  projectId={currentProjectId}
                  scope="test_cases"
                  hasActiveFilters={
                    searchQuery.trim() !== ''
                    || filterType !== 'all'
                    || filterPriority !== 'all'
                    || customFieldFilterId !== CUSTOM_FIELD_FILTER_ALL
                    || customFieldFilterValue !== CUSTOM_FIELD_FILTER_ANY_VALUE
                  }
                  currentDefinition={{
                    searchQuery,
                    filterType,
                    filterPriority,
                    customFieldFilterId,
                    customFieldFilterValue,
                  }}
                  onApply={(def) => {
                    if (typeof def.searchQuery === 'string') setSearchQuery(def.searchQuery);
                    if (typeof def.filterType === 'string') setFilterType(def.filterType);
                    if (typeof def.filterPriority === 'string') setFilterPriority(def.filterPriority);
                    if (typeof def.customFieldFilterId === 'string') setCustomFieldFilterId(def.customFieldFilterId);
                    if (typeof def.customFieldFilterValue === 'string') setCustomFieldFilterValue(def.customFieldFilterValue);
                  }}
                />
              )}
              <Select value={filterType} onValueChange={setFilterType}>
                <SelectTrigger className="w-32"><SelectValue placeholder={t('type')} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('allTypes')}</SelectItem>
                  {testTypes.map((type) => (
                    <SelectItem key={type} value={type}>
                      {testTypeOptions.find((option) => option.value === type)?.label || type.charAt(0).toUpperCase() + type.slice(1)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={filterPriority} onValueChange={setFilterPriority}>
                <SelectTrigger className="w-32"><SelectValue placeholder={t('priority')} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('allPriorities')}</SelectItem>
                  {priorityOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {customFields.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={customFieldFilterId}
                    onValueChange={(value) => {
                      setCustomFieldFilterId(value);
                      setCustomFieldFilterValue(CUSTOM_FIELD_FILTER_ANY_VALUE);
                    }}
                  >
                    <SelectTrigger className="w-48" aria-label={t('customFieldFilter')}>
                      <SelectValue placeholder={t('customFieldFilter')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={CUSTOM_FIELD_FILTER_ALL}>{t('allCustomFields')}</SelectItem>
                      {customFields.map((field) => (
                        <SelectItem key={field.id} value={String(field.id)}>
                          {field.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {selectedCustomFieldFilter && selectedCustomFieldFilter.field_type === 'boolean' && (
                    <Select value={customFieldFilterValue} onValueChange={setCustomFieldFilterValue}>
                      <SelectTrigger className="w-36" aria-label={t('customFieldValue')}>
                        <SelectValue placeholder={t('customFieldValue')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={CUSTOM_FIELD_FILTER_ANY_VALUE}>{t('anyCustomFieldValue')}</SelectItem>
                        <SelectItem value={CUSTOM_FIELD_FILTER_NO_VALUE}>{t('customFieldNoValue')}</SelectItem>
                        <SelectItem value="true">{t('yes')}</SelectItem>
                        <SelectItem value="false">{t('no')}</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                  {selectedCustomFieldFilter && ['select', 'multiselect'].includes(selectedCustomFieldFilter.field_type) && (
                    <Select value={customFieldFilterValue} onValueChange={setCustomFieldFilterValue}>
                      <SelectTrigger className="w-44" aria-label={t('customFieldValue')}>
                        <SelectValue placeholder={t('customFieldValue')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={CUSTOM_FIELD_FILTER_ANY_VALUE}>{t('anyCustomFieldValue')}</SelectItem>
                        <SelectItem value={CUSTOM_FIELD_FILTER_NO_VALUE}>{t('customFieldNoValue')}</SelectItem>
                        {parseCustomFieldOptions(selectedCustomFieldFilter?.options).map((option) => (
                          <SelectItem key={option} value={option}>
                            {option}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {selectedCustomFieldFilter && !['boolean', 'select', 'multiselect'].includes(selectedCustomFieldFilter.field_type) && (
                    <Input
                      type={selectedCustomFieldFilter.field_type === 'number' ? 'number' : selectedCustomFieldFilter.field_type === 'date' ? 'date' : 'text'}
                      aria-label={t('customFieldValue')}
                      placeholder={t('enterCustomFieldValue')}
                      value={customFieldFilterValue === CUSTOM_FIELD_FILTER_ANY_VALUE ? '' : customFieldFilterValue}
                      onChange={(event) => setCustomFieldFilterValue(event.target.value)}
                      className="w-44"
                    />
                  )}
                </div>
              )}
              {(searchQuery.trim() !== ''
                || filterType !== 'all'
                || filterPriority !== 'all'
                || customFieldFilterId !== CUSTOM_FIELD_FILTER_ALL
                || customFieldFilterValue !== CUSTOM_FIELD_FILTER_ANY_VALUE) && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto h-8 text-gray-500 hover:text-gray-700 dark:text-gray-400"
                  onClick={() => {
                    setSearchQuery('');
                    setFilterType('all');
                    setFilterPriority('all');
                    setCustomFieldFilterId(CUSTOM_FIELD_FILTER_ALL);
                    setCustomFieldFilterValue(CUSTOM_FIELD_FILTER_ANY_VALUE);
                  }}
                >
                  <X className={`h-3.5 w-3.5 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} /> {t('clearFilters')}
                </Button>
              )}
            </div>
          </div>

          {/* Test Cases Table */}
          <Card className="overflow-hidden rounded-lg border-gray-200 dark:border-gray-800">
            <CardContent className="p-0">
              <SortableContext items={pageIds} strategy={verticalListSortingStrategy}>
                <Table className="min-w-[720px]">
                    <TableHeader>
                      <TableRow className="border-b border-gray-200 bg-gray-50/80 hover:bg-gray-50/80 dark:border-gray-800 dark:bg-gray-800/40 dark:hover:bg-gray-800/40 [&_th]:text-xs [&_th]:font-semibold [&_th]:uppercase [&_th]:tracking-wider [&_th]:text-gray-500 dark:[&_th]:text-gray-400">
                        <TableHead className="w-12">
                          <Checkbox
                            aria-label={t('selectAllOnPage')}
                            disabled={paginatedTestCases.length === 0}
                            checked={
                              pageIds.length > 0 && pageIds.every(id => selectedIds.has(id))
                                ? true
                                : pageIds.some(id => selectedIds.has(id))
                                  ? 'indeterminate'
                                  : false
                            }
                            onCheckedChange={handleSelectAll}
                          />
                        </TableHead>
                        <TableHead aria-sort={!manualOrder && sortField === 'id' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}>
                          <Button variant="ghost" size="sm" onClick={() => toggleSort('id')}>
                            ID {!manualOrder && sortField === 'id' && (sortDirection === 'asc' ? <ArrowUp className="ml-1 rtl:ml-0 rtl:mr-1 h-3 w-3" /> : <ArrowDown className="ml-1 rtl:ml-0 rtl:mr-1 h-3 w-3" />)}
                          </Button>
                        </TableHead>
                        <TableHead aria-sort={!manualOrder && sortField === 'title' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}>
                          <Button variant="ghost" size="sm" onClick={() => toggleSort('title')}>
                            {t('title')} {!manualOrder && sortField === 'title' && (sortDirection === 'asc' ? <ArrowUp className="ml-1 rtl:ml-0 rtl:mr-1 h-3 w-3" /> : <ArrowDown className="ml-1 rtl:ml-0 rtl:mr-1 h-3 w-3" />)}
                          </Button>
                        </TableHead>
                        <TableHead>{t('type')}</TableHead>
                        <TableHead>{t('priority')}</TableHead>
                        <TableHead>{t('tags')}</TableHead>
                        <TableHead aria-sort={!manualOrder && sortField === 'created_at' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}>
                          <Button variant="ghost" size="sm" onClick={() => toggleSort('created_at')}>
                            {t('created')} {!manualOrder && sortField === 'created_at' && (sortDirection === 'asc' ? <ArrowUp className="ml-1 rtl:ml-0 rtl:mr-1 h-3 w-3" /> : <ArrowDown className="ml-1 rtl:ml-0 rtl:mr-1 h-3 w-3" />)}
                          </Button>
                        </TableHead>
                        <TableHead className="w-12"><span className="sr-only">{t('actions')}</span></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {tableLoading && paginatedTestCases.length === 0 && (
                        Array.from({ length: 6 }).map((_, i) => (
                          <TableRow key={`skeleton-${i}`} className="hover:bg-transparent">
                            <TableCell className="py-3"><div className="h-4 w-4 animate-pulse rounded bg-gray-200 dark:bg-gray-700" /></TableCell>
                            <TableCell className="py-3"><div className="h-4 w-12 animate-pulse rounded bg-gray-200 dark:bg-gray-700" /></TableCell>
                            <TableCell className="py-3"><div className="h-4 w-48 animate-pulse rounded bg-gray-200 dark:bg-gray-700" /></TableCell>
                            <TableCell className="py-3"><div className="h-5 w-16 animate-pulse rounded-full bg-gray-200 dark:bg-gray-700" /></TableCell>
                            <TableCell className="py-3"><div className="h-5 w-16 animate-pulse rounded-full bg-gray-200 dark:bg-gray-700" /></TableCell>
                            <TableCell className="py-3"><div className="h-4 w-24 animate-pulse rounded bg-gray-200 dark:bg-gray-700" /></TableCell>
                            <TableCell className="py-3"><div className="h-4 w-20 animate-pulse rounded bg-gray-200 dark:bg-gray-700" /></TableCell>
                            <TableCell className="py-3"><div className="h-4 w-4 animate-pulse rounded bg-gray-200 dark:bg-gray-700" /></TableCell>
                          </TableRow>
                        ))
                      )}
                      {paginatedTestCases.map((testCase) => (
                        <SortableTestCaseRow
                          key={testCase.id}
                          testCase={testCase}
                          onEdit={canWrite ? handleEdit : undefined}
                          onMove={canWrite && !isMoving ? handleMoveTestCase : undefined}
                          onExecute={canWrite ? handleExecute : undefined}
                          onViewHistory={canViewRevisions ? handleViewHistory : undefined}
                          onDelete={canDelete ? handleDelete : undefined}
                          canDrag={canWrite && !isMoving}
                          canReorder={manualOrder && canWrite && !isMoving}
                          getTestCaseDetailUrl={getTestCaseDetailUrl}
                          isSelected={selectedIds.has(testCase.id)}
                          handleSelectTestCase={handleSelectTestCase}
                          getTypeBadge={getTypeBadge}
                          getPriorityBadge={getPriorityBadge}
                          onTagClick={handleTagFilter}
                          isRTL={isRTL}
                          projectId={currentProjectId}
                        />
                      ))}
                      {!tableLoading && testCasesQuery.isError && (
                        <TableRow>
                          <TableCell colSpan={8} className="h-40 text-center">
                            <p role="alert" className="mb-3 text-destructive">{getApiErrorMessage(testCasesQuery.error, t('failedToLoadData'))}</p>
                            <Button variant="outline" onClick={loadTestCases}>{t('retry')}</Button>
                          </TableCell>
                        </TableRow>
                      )}
                      {!tableLoading && unresolvedSection && (
                        <TableRow>
                          <TableCell colSpan={8} className="h-40 text-center">
                            <p role="alert" className="mb-3 text-destructive">{t(sectionsFailed ? 'failedToLoadTestSuites' : 'noSectionsFound')}</p>
                            <Button variant="outline" onClick={() => handleScopeSelection('all')}>{t('allTestCases')}</Button>
                          </TableCell>
                        </TableRow>
                      )}
                      {!tableLoading && !unresolvedSection && !testCasesQuery.isError && paginatedTestCases.length === 0 && (() => {
                        const filtersActive =
                          searchQuery.trim() !== '' ||
                          filterType !== 'all' ||
                          filterPriority !== 'all' ||
                          customFieldFilterId !== CUSTOM_FIELD_FILTER_ALL ||
                          customFieldFilterValue !== CUSTOM_FIELD_FILTER_ANY_VALUE;
                        return (
                          <TableRow className="hover:bg-transparent">
                            <TableCell colSpan={8} className="h-64 px-6 text-center">
                              <div className="flex flex-col items-center justify-center gap-3 text-gray-500 dark:text-gray-400">
                                <div className="flex h-14 w-14 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800/60">
                                  {filtersActive
                                    ? <Search className="h-7 w-7 text-gray-400 dark:text-gray-500" />
                                    : <FileText className="h-7 w-7 text-gray-400 dark:text-gray-500" />}
                                </div>
                                {filtersActive ? (
                                  <>
                                    <div>
                                      <p className="text-sm font-semibold text-gray-700 dark:text-gray-300">{t('noMatchingTestCases')}</p>
                                      <p className="mt-0.5 text-xs text-gray-400">{t('tryAdjustingSearch')}</p>
                                    </div>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className="mt-1 rounded-md"
                                      onClick={() => {
                                        setSearchQuery('');
                                        setFilterType('all');
                                        setFilterPriority('all');
                                        setCustomFieldFilterId(CUSTOM_FIELD_FILTER_ALL);
                                        setCustomFieldFilterValue(CUSTOM_FIELD_FILTER_ANY_VALUE);
                                      }}
                                    >
                                      <X className={`h-3.5 w-3.5 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} /> {t('clearFilters')}
                                    </Button>
                                  </>
                                ) : sectionsFailed ? (
                                  <p role="alert" className="text-destructive">{t('failedToLoadTestSuites')}</p>
                                ) : !currentTestSuiteId ? (
                                  <>
                                    <div>
                                      <p className="text-sm font-semibold text-gray-700 dark:text-gray-300">{t('noTestCasesYet')}</p>
                                      <p className="mt-0.5 max-w-xs text-xs text-gray-400">{t('createTestSuiteToStart')}</p>
                                    </div>
                                    {canWrite && !isTestSuiteLoading && (
                                      <Button size="sm" className="mt-1 rounded-md" onClick={() => setIsSuiteDialogOpen(true)}>
                                        <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} /> {t('createTestSuite')}
                                      </Button>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    <div>
                                      <p className="text-sm font-semibold text-gray-700 dark:text-gray-300">{t('noTestCasesYet')}</p>
                                      <p className="mt-0.5 max-w-xs text-xs text-gray-400">{t('createFirstTestCase')}</p>
                                    </div>
                                    {canWrite && (
                                      <Button size="sm" className="mt-1 rounded-md" onClick={handleOpenModal}>
                                        <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} /> {t('addNewTestCase')}
                                      </Button>
                                    )}
                                  </>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })()}
                    </TableBody>
                  </Table>
              </SortableContext>
            </CardContent>
          </Card>

          {/* Pagination */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-4 py-3 dark:border-gray-800 dark:bg-gray-900">
            <div className="flex flex-wrap items-center gap-4">
              <div className="text-sm text-gray-600 dark:text-gray-400">
                {t('showing', { start: filteredAndSortedTestCases.length > 0 ? startIndex + 1 : 0, end: endIndex, total: filteredAndSortedTestCases.length })}
              </div>
              <div className="flex items-center gap-2">
                <Label className="text-sm text-gray-600 dark:text-gray-400">{t('itemsPerPage')}:</Label>
                <Select value={itemsPerPage.toString()} onValueChange={(value) => {
                  const newItemsPerPage = parseInt(value);
                  setItemsPerPage(newItemsPerPage);
                  setCurrentPage(1); // Reset to first page
                  // Save user preference
                  userPreferencesAPI.updateItemsPerPage(newItemsPerPage).catch(console.error);
                }}>
                  <SelectTrigger aria-label={t('itemsPerPage')} className="w-20 h-8 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {![5, 10, 20, 50, 100].includes(itemsPerPage) && (
                      <SelectItem value={String(itemsPerPage)}>{itemsPerPage}</SelectItem>
                    )}
                    <SelectItem value="5">5</SelectItem>
                    <SelectItem value="10">10</SelectItem>
                    <SelectItem value="20">20</SelectItem>
                    <SelectItem value="50">50</SelectItem>
                    <SelectItem value="100">100</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" className="h-8" onClick={() => setCurrentPage(Math.max(1, safePage - 1))} disabled={safePage <= 1}>
                <ChevronLeft className="h-4 w-4 rtl:rotate-180" /> {t('previous')}
              </Button>
              <span className="rounded-md bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-300">{t('pageOf', { current: safePage, total: Math.max(1, totalPages) })}</span>
              <Button variant="outline" size="sm" className="h-8" onClick={() => setCurrentPage(Math.min(totalPages, safePage + 1))} disabled={safePage >= totalPages}>
                {t('next')} <ChevronRight className="h-4 w-4 rtl:rotate-180" />
              </Button>
            </div>
          </div>
        </div>
      </div>
      </DndContext>

      {/* Revisions Dialog */}
      <Dialog open={historyDialogOpen} onOpenChange={setHistoryDialogOpen}>
        <DialogContent isRTL={isRTL} className={`sm:max-w-[600px] ${isRTL ? 'font-vazir' : ''}`} dir={isRTL ? 'rtl' : 'ltr'}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History className={`h-5 w-5 text-blue-600 ${isRTL ? 'ml-2' : 'mr-2'}`} />
              {t('revisionHistory')}: {selectedTestCaseForHistory?.title}
            </DialogTitle>
            <DialogDescription>{t('viewComparePreviousVersions')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-2 rtl:pl-2 rtl:pr-0">
            {isLoadingRevisions ? (
              <div className="flex items-center justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                <span className={`ml-3 text-gray-600 ${isRTL ? 'mr-3 rtl:mr-0 rtl:ml-3' : ''}`}>{t('loadingRevisionHistory')}</span>
              </div>
            ) : revisionsError ? (
              <div className="space-y-3 py-8 text-center">
                <p role="alert" className="text-destructive">{revisionsError}</p>
                {selectedTestCaseForHistory && (
                  <Button variant="outline" onClick={() => handleViewHistory(selectedTestCaseForHistory)}>{t('retry')}</Button>
                )}
              </div>
            ) : revisions.length === 0 ? (
              <div className="text-center py-8 text-gray-500">
                <History className="h-12 w-12 mx-auto mb-3 text-gray-400" />
                <p className="text-sm font-medium">{t('noRevisionHistoryAvailable')}</p>
                <p className="text-xs mt-1">{t('editToCreateRevision')}</p>
              </div>
            ) : (
              revisions.map((rev) => (
                <div key={rev.id || rev.revision_number} className={`relative pb-6 border-l-2 border-gray-100 last:border-0 last:pb-0 ${isRTL ? 'pr-6 pl-0 border-r-2 border-l-0' : 'pl-6 pr-0 border-l-2'}`}>
                  <div className={`absolute top-0 w-4 h-4 rounded-full bg-white border-2 border-blue-500 ${isRTL ? 'right-[-9px] left-auto' : 'left-[-9px] right-auto'}`} />
                  <div className="flex items-center justify-between mb-1">
                    <Badge variant="secondary">{t('revision')} #{rev.revision_number || rev.version}</Badge>
                    <span className="text-xs text-gray-500 flex items-center">
                      <Clock className={`h-3 w-3 ${isRTL ? 'ml-1' : 'mr-1'}`} /> {formatDateTime(rev.created_at)}
                    </span>
                  </div>
                  <div className="bg-gray-50 dark:bg-gray-900 p-3 rounded-lg border border-gray-100 dark:border-gray-800">
                    {rev.change_reason && (
                      <p className="text-sm font-medium mb-1">{rev.change_reason.replace(/Updated fields/gi, t('updatedFields'))}</p>
                    )}
                    {rev.changed_fields && Object.keys(rev.changed_fields).length > 0 && (
                      <p className="text-xs text-gray-600 dark:text-gray-400 mb-2">
                        <span className="font-medium">{t('updatedFields') || 'Updated fields'}:</span> {Object.keys(rev.changed_fields).map(translateFieldName).join(', ')}
                      </p>
                    )}
                    <div className="flex items-center text-xs text-gray-500">
                      <User className={`h-3 w-3 ${isRTL ? 'ml-1' : 'mr-1'}`} /> {t('by')} {rev.creator?.full_name || rev.creator?.username || t('unknown')}
                    </div>
                    <div className="flex gap-2 mt-3">
                      <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => handleCompareRevision(rev)}>{t('compare')}</Button>
                      {canWrite && <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setRevisionToRestore(rev)}>{t('restore')}</Button>}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Move Test Case Dialog */}
      <Dialog open={moveDialogOpen} onOpenChange={(open) => { if (!isMoving) setMoveDialogOpen(open); }}>
        <DialogContent isRTL={isRTL}>
          <DialogHeader>
            <DialogTitle>{t('moveTestCase')}</DialogTitle>
            <DialogDescription>{t('moveTestCaseDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>{t('destinationSection')}</Label>
              <Select value={destinationSection} onValueChange={setDestinationSection}>
                <SelectTrigger>
                  <SelectValue placeholder={t('selectDestination')} />
                </SelectTrigger>
                <SelectContent>
                  {generateDestinationOptions()}
                </SelectContent>
              </Select>
            </div>
            <div className="text-sm text-gray-500">
              <p>{t('currentSection')}: <span className="font-medium">{selectedTestCaseToMove?.section?.name || t('unsectioned')}</span></p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={isMoving} onClick={() => setMoveDialogOpen(false)}>{t('cancelMove')}</Button>
            <Button onClick={handleConfirmMove} disabled={isMoving || !destinationSection || !selectedTestCaseToMove || destinationSection === getCaseDestination(selectedTestCaseToMove)}>
              {t('confirmMove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isImportDialogOpen} onOpenChange={(open) => { if (!open) leaveImport('close'); }}>
        <DialogContent isRTL={isRTL} aria-busy={importPending} onInteractOutside={(event) => { if (importFile) event.preventDefault(); }} className="flex max-h-[92dvh] max-w-6xl flex-col gap-0 overflow-hidden bg-background p-0 text-foreground aria-busy:[&>button]:hidden">
          {/* Clean minimalist header */}
          <div className="shrink-0 border-b border-border py-3 pe-12 ps-4 sm:ps-6">
            <DialogHeader className="space-y-1 text-start">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Upload className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <DialogTitle className="text-base font-semibold">{t('importTestCasesFromCSV')}</DialogTitle>
                  <DialogDescription className="truncate text-sm text-muted-foreground" title={importSuite?.name}>
                    {importFile ? `${t('testSuite')}: ${importSuite?.name ?? ''}` : t('importTestCasesFromCSVDescription')}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
          </div>

          <div className="min-h-0 overflow-y-auto overscroll-contain px-3 py-3 sm:px-6 sm:py-5">
            {importFile && isCustomFieldsLoading && <p role="status">{t('loadingCustomFields')}</p>}
            {importFile && customFieldsQuery.isError && (
              <div role="alert" className="flex flex-wrap items-center gap-2">
                <span>{t('failedToLoadCustomFields')}</span>
                <Button variant="outline" size="sm" onClick={() => void customFieldsQuery.refetch()}>{t('retry')}</Button>
              </div>
            )}
            {importFile && importDestination && !customFieldsUnavailable && (
              <Suspense fallback={<p role="status">{t('loading')}</p>}>
                <ImportPreview
                  file={importFile}
                  testSuiteId={importDestination.suiteId}
                  sectionId={importDestination.sectionId}
                  customFields={customFields}
                  sections={importSections}
                  existingTestCases={casesBySuite.get(importDestination.suiteId)?.cases ?? EMPTY_TEST_CASES}
                  onConfirm={async (validatedData, options) => {
                    try {
                      const result = await importExportAPI.importMappedTestCasesChunked(importDestination.suiteId, validatedData, options);
                      if (result.errors?.length) console.error('Import completed with errors:', result.errors);
                      if (result.warnings?.length) console.warn('Import completed with warnings:', result.warnings);
                      return result;
                    } finally {
                      if (!options.dryRun) {
                        options.onProgress({ phase: 'refreshing', message: t('importPhaseRefreshing') });
                        await Promise.allSettled([loadTestCases(), loadSections()]);
                      }
                    }
                  }}
                  onPendingChange={setImportPending}
                  onDirtyChange={setImportDirty}
                  onCancel={() => leaveImport('close')}
                  onChooseFile={() => leaveImport('replace')}
                />
              </Suspense>
            )}
            {!importFile && (
              <div className="mx-auto max-w-2xl py-1 duration-200 animate-in fade-in" dir={isRTL ? 'rtl' : 'ltr'}>
                <Label htmlFor="import-suite">{t('testSuite')}</Label>
                <Select value={String(importDestination?.suiteId ?? '')} onValueChange={(value) => {
                  const suiteId = Number(value);
                  setImportDestination({ suiteId, sectionId: selectedSection?.test_suite_id === suiteId ? Number(selectedSection.id) : undefined });
                }}>
                  <SelectTrigger id="import-suite" className="mb-4 mt-1 w-full">
                    <SelectValue placeholder={t('selectTestSuite')} />
                  </SelectTrigger>
                  <SelectContent>
                    {testSuites.map((suite) => <SelectItem key={suite.id} value={String(suite.id)}>{suite.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Input
                  ref={fileInputRef}
                  id="import-file"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleImportFileSelect}
                  className="hidden"
                />
                {/* Drag-and-drop dropzone */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click(); } }}
                  onDragOver={(e) => { e.preventDefault(); if (!isImportDragActive) setIsImportDragActive(true); }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsImportDragActive(false); }}
                  onDrop={handleImportDrop}
                  className={`group flex cursor-pointer flex-col items-center rounded-2xl border-2 border-dashed p-5 text-center outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-primary/40 sm:p-10 ${
                    isImportDragActive
                      ? 'border-primary bg-primary/5'
                      : 'border-border bg-muted/20 hover:border-primary/50 hover:bg-muted/40'
                  }`}
                >
                  <div className={`flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary transition-transform duration-200 ${isImportDragActive ? 'scale-105' : 'group-hover:scale-105'}`}>
                    <Upload className="h-6 w-6" />
                  </div>
                  <h3 className="mt-4 text-base font-semibold">{t('selectCSVFile')}</h3>
                  <p className="mt-1 max-w-sm text-sm text-muted-foreground">{t('selectCSVFileDescription')}</p>
                  <div className="mt-5 inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity group-hover:opacity-90">
                    <Upload className="h-4 w-4" />
                    {t('browseCSVFile')}
                  </div>
                  <p className="mt-3 text-xs text-muted-foreground">{t('csvImportLimitHint')}</p>
                </div>

                <div className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
                  {[
                    t('csvImportFeatureMapping'),
                    t('csvImportFeatureCustomFields'),
                    t('csvImportFeatureValidation'),
                    t('csvImportFeatureBulkSave'),
                  ].map((feature) => (
                    <div key={feature} className="flex items-center gap-1.5">
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      {feature}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={discardImport !== null} onOpenChange={(open) => { if (!open) setDiscardImport(null); }}>
        <AlertDialogContent isRTL={isRTL}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('discardUnsavedChanges')}</AlertDialogTitle>
            <AlertDialogDescription>{t('unsavedChangesModalMessage')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('keepEditingModal')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => discardImport && leaveImport(discardImport, true)}>
              {t('discardChangesModal')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Requirements Selection Dialog */}
      <Dialog open={isRequirementDialogOpen} onOpenChange={setIsRequirementDialogOpen}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[600px] max-h-[70vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('linkRequirements')}</DialogTitle>
            <DialogDescription>
              {t('searchAndSelectRequirements')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {/* Search */}
            <div className="space-y-2">
              <Label>{t('searchRequirementsLabel')}</Label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                <Input
                  placeholder={t('searchByTitleOrReference')}
                  value={requirementSearchQuery}
                  onChange={(e) => setRequirementSearchQuery(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>

            {/* Requirements List */}
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {loadingRequirements ? (
                <p role="status" className="p-3 text-center text-sm text-muted-foreground">{t('loading')}</p>
              ) : filteredRequirements.length > 0 ? (
                filteredRequirements.map((requirement) => {
                  const isLinked = linkedRequirements.find(req => req.id === requirement.id);
                  return (
                    <div
                      key={requirement.id}
                      className={`flex items-center justify-between p-3 border rounded-lg cursor-pointer transition-colors ${
                        isLinked
                          ? 'bg-blue-50 border-blue-200 dark:bg-blue-900/20 dark:border-blue-700'
                          : 'hover:bg-gray-50 dark:hover:bg-gray-800'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <Checkbox
                          checked={!!isLinked}
                          aria-label={requirement.title}
                          onCheckedChange={(checked) => checked === true ? handleLinkRequirement(requirement) : handleUnlinkRequirement(requirement.id)}
                        />
                        <div>
                          <p className="font-medium text-sm">{requirement.title}</p>
                          <p className="text-xs text-gray-500">{requirement.reference}</p>
                        </div>
                      </div>
                      {isLinked && (
                        <Check className="h-4 w-4 text-blue-600" />
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="text-center py-6 text-gray-500">
                  <FileText className="h-8 w-8 mx-auto mb-2 text-gray-400" />
                  <p className="text-sm">{t('noRequirementsFound')}</p>
                  <p className="text-xs mt-1">{t('tryAdjustingSearchTerms')}</p>
                </div>
              )}
            </div>

            {/* Linked Requirements Summary */}
            {linkedRequirements.length > 0 && (
              <div className="border-t pt-4">
                <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  {t('linkedRequirements')} ({linkedRequirements.length})
                </p>
                <div className="flex flex-wrap gap-2">
                  {linkedRequirements.map((requirement) => (
                    <Badge key={requirement.id} variant="secondary" className="text-xs">
                      {requirement.reference}
                      <button
                        onClick={() => handleUnlinkRequirement(requirement.id)}
                        className="ml-1 hover:text-red-500"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsRequirementDialogOpen(false)}>
              {t('done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Shared Steps Selection Dialog */}
      <Dialog open={isSharedStepsDialogOpen} onOpenChange={setIsSharedStepsDialogOpen}>
        <DialogContent isRTL={isRTL} className="sm:max-w-[700px] max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('insertSharedStep')}</DialogTitle>
            <DialogDescription>
              {t('browseAndInsertSharedSteps')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {/* Search */}
            <div className="space-y-2">
              <Label>{t('searchSharedSteps')}</Label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                <Input
                  placeholder={t('searchByNameOrDescription')}
                  value={sharedStepSearchQuery}
                  onChange={(e) => setSharedStepSearchQuery(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>

            {/* Loading State */}
            {loadingSharedSteps && (
              <div className="flex items-center justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                <span className={`${isRTL ? 'mr-3' : 'ml-3'} text-gray-600`}>{t('loadingSharedSteps')}</span>
              </div>
            )}

            {/* Shared Steps List */}
            {!loadingSharedSteps && (
              <div className="space-y-3 max-h-96 overflow-y-auto">
                {filteredSharedSteps.length > 0 ? (
                  filteredSharedSteps.map((step) => (
                    <div
                      key={step.id}
                      className="border rounded-lg p-4 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
                    >
                      <div className="flex items-start justify-between mb-2">
                        <div className="flex-1">
                          <h4 className="font-medium text-sm">{step.name}</h4>
                          {step.description && (
                            <p className="text-xs text-gray-600 mt-1">{step.description}</p>
                          )}
                          <div className="flex items-center gap-2 mt-2">
                            <div className="flex items-center text-xs text-gray-500">
                              <TrendingUp className="h-3 w-3 mr-1" />
                              {t('usedTimes', { count: step.usage_count || 0 })}
                            </div>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          onClick={() => {
                            handleInsertSharedStep(step);
                            setIsSharedStepsDialogOpen(false);
                          }}
                        >
                          <Plus className="h-4 w-4 mr-1" />
                          {t('insert')}
                        </Button>
                      </div>
                      <div className="mt-3 space-y-2 text-xs">
                        <div className="bg-gray-50 dark:bg-gray-900 p-2 rounded">
                          <p className="font-medium text-gray-700 dark:text-gray-300 mb-1">{t('action')}:</p>
                          <p className="text-gray-600 dark:text-gray-400">{step.action}</p>
                        </div>
                        <div className="bg-green-50 dark:bg-green-900/20 p-2 rounded">
                          <p className="font-medium text-gray-700 dark:text-gray-300 mb-1">{t('expectedResult')}:</p>
                          <p className="text-gray-600 dark:text-gray-400">{step.expected_result}</p>
                        </div>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="text-center py-8 text-gray-500">
                    <Layers className="h-12 w-12 mx-auto mb-3 text-gray-400" />
                    <p className="text-sm font-medium">{t('noSharedStepsFound')}</p>
                    <p className="text-xs mt-1">
                      {sharedStepSearchQuery
                        ? t('tryAdjustingSearchTerms')
                        : t('createSharedStepsToReuse')
                      }
                    </p>
                    {!sharedStepSearchQuery && projectId && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-4"
                        onClick={() => {
                          setIsSharedStepsDialogOpen(false);
                          window.open(`/projects/${projectId}/shared-steps`, '_blank');
                        }}
                      >
                        <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                        {t('createSharedStep')}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsSharedStepsDialogOpen(false)}>
              {t('close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={revisionToRestore !== null}
        onOpenChange={(open) => { if (!open) setRevisionToRestore(null); }}
      >
        <AlertDialogContent isRTL={isRTL}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('restoreRevisionTitle') || t('restore')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('confirmRestoreRevision') || `Are you sure you want to restore revision ${revisionToRestore?.revision_number}?`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => { event.preventDefault(); handleRestoreRevision(); }}
            >
              {t('restore')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={testCaseToDelete !== null}
        onOpenChange={(open) => { if (!open) setTestCaseToDelete(null); }}
      >
        <AlertDialogContent isRTL={isRTL}>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" />
              {t('deleteTestCaseConfirmTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('deleteTestCaseConfirmDesc', { title: testCaseToDelete?.title ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => { event.preventDefault(); confirmDeleteTestCase(); }}
              disabled={isDeleting}
              className="bg-red-600 hover:bg-red-700"
            >
              {isDeleting ? t('deleting') : t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={isBulkDeleteOpen} onOpenChange={(open) => { if (!open) setIsBulkDeleteOpen(false); }}>
        <AlertDialogContent isRTL={isRTL}>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" />
              {t('deleteTestCasesConfirmTitle', { count: selectedTestCases.length })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('deleteTestCasesConfirmDesc', { count: selectedTestCases.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => { event.preventDefault(); confirmBulkDelete(); }}
              disabled={isDeleting}
              className="bg-red-600 hover:bg-red-700"
            >
              {isDeleting ? t('deleting') : t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={sectionToDelete !== null}
        onOpenChange={(open) => { if (!open) setSectionToDelete(null); }}
      >
        <AlertDialogContent isRTL={isRTL}>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" />
              {t('deleteSectionConfirmTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('deleteSectionConfirmDesc', { name: sectionToDelete?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => { event.preventDefault(); confirmDeleteSection(); }}
              disabled={isDeleting}
              className="bg-red-600 hover:bg-red-700"
            >
              {isDeleting ? t('deleting') : t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <BulkEditTestCasesDialog
        open={bulkEditOpen}
        onOpenChange={setBulkEditOpen}
        ids={selectedTestCases}
        projectId={currentProjectId ?? null}
        priorityOptions={priorityOptions.map((opt) => ({ value: opt.value, label: opt.label }))}
        testTypeOptions={testTypes.map((tt) => ({
          value: tt,
          label: testTypeOptions.find((o) => o.value === tt)?.label || tt.charAt(0).toUpperCase() + tt.slice(1),
        }))}
        allowSectionChange={bulkSectionOptions.length > 0}
        sectionOptions={bulkSectionOptions}
        onApplied={({ skipped_ids }) => {
          // Refresh the list so updated rows reflect the new values, and
          // clear the selection so users don't immediately re-apply.
          loadTestCases();
          // Section counts in the sidebar change when a move was applied.
          loadSections();
          setSelectedTestCases(skipped_ids);
        }}
      />
    </div>
  );
}

function getCaseDestination(testCase: TestCase): string {
  return testCase.section_id != null
    ? String(testCase.section_id)
    : getUnsectionedSelectionValue(testCase.test_suite_id);
}

function TestCaseDropTarget({ destination, children }: { destination: string; children: React.ReactNode }) {
  const { t } = useTranslation();
  const { active } = useDndContext();
  const { setNodeRef, isOver } = useDroppable({
    id: `destination-${destination}`,
    data: { destination },
  });

  return (
    <div ref={setNodeRef} className={`relative rounded-lg ${isOver ? 'ring-2 ring-blue-400' : ''}`}>
      {children}
      {active && isOver && (
        <span className="pointer-events-none absolute end-1 top-1 rounded bg-blue-600 px-2 py-0.5 text-xs text-white">
          {t('dropToMove')}
        </span>
      )}
    </div>
  );
}

function AIPreviewBlock({ title, value }: { title: string; value: string }) {
  return (
    <div className="space-y-2">
      <h3 className="font-medium">{title}</h3>
      <pre className="whitespace-pre-wrap rounded-md border bg-slate-50 p-3 text-sm dark:border-slate-800 dark:bg-slate-950">{value}</pre>
    </div>
  );
}
