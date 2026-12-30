import { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { getStepError } from '@/utils/testCaseSteps';
import { CASE_TAG_COUNT_LIMIT, CASE_TEXT_LIMIT, caseTagError, caseTextError } from '@/utils/testCaseValidation';
import { decodeStoredText } from '@/utils/testSuites';
import { invalidateSuiteProjectData, useTestSuites } from '@/hooks/queries/testSuites';
import { useTestSuiteSections } from '@/hooks/queries/testSuiteDetail';
import type { SectionTreeNode } from '@/components/SectionTree';
import { testCaseRevisionKeys } from '@/hooks/queries/testCaseRevisions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ContentEditor } from '@/components/ui/content-editor';
import { ReferenceField } from '@/components/ui/reference-field';
import { TagChipInput } from '@/components/TestCases/TagChipInput';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
import { ArrowLeft, Save, Trash2, Plus, AlertTriangle, RefreshCw, Loader2, Sparkles, ListChecks, Target, FileCode2, Split, ShieldAlert, Check, CopyPlus, ExternalLink, type LucideIcon } from 'lucide-react';
import { ToastAction } from '@/components/ui/toast';
import { aiManagerAPI, AIManagerStatus, getApiErrorMessage, testCasesAPI, testSuitesAPI, customFieldsAPI, enumsAPI, datasetsAPI, parseCustomFieldOptions, type TestDataset, type GlobalParameter } from '@/lib/api';
import { useResolvedEntityId } from '@/hooks/useResolvedEntityId';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { loadProjectParameters } from '@/utils/parameters';
import { CustomFieldDefinition } from '@/types';
import { DateField } from '@/components/ui/DateField';
import { getCustomFieldValidationError as validateCustomFieldValue, parseMultiSelectValues, formatMultiSelectValues } from '@/lib/customFieldValidation';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';

type TestCasePriority = string;
type TestCaseStatus = 'active' | 'inactive' | 'archived';
type TestCaseType = string;
type SelectOption = { value: string; label: string };
const definitionOptions = (definitions: { name: string }[]): SelectOption[] =>
  definitions.filter(({ name }) => name).map(({ name }) => ({ value: name.toLowerCase(), label: name }));
type AIAssistantAction = 'suggest_steps' | 'improve_expected_result' | 'add_negative_cases' | 'convert_to_gherkin' | 'split_broad_case';

// Each action maps to the kind of output the assistant returns, which drives how
// the result is applied: 'steps'/'expected_result'/'gherkin' patch the current
// case, while 'drafts' are separate cases the user creates without overwriting.
type AIAssistantOutput = 'steps' | 'expected_result' | 'gherkin' | 'drafts';

const AI_ASSISTANT_ACTIONS: {
  action: AIAssistantAction;
  labelKey: string;
  descKey: string;
  icon: LucideIcon;
  output: AIAssistantOutput;
}[] = [
  { action: 'suggest_steps', labelKey: 'suggestSteps', descKey: 'aiSuggestStepsDesc', icon: ListChecks, output: 'steps' },
  { action: 'improve_expected_result', labelKey: 'improveExpectedResult', descKey: 'aiImproveExpectedResultDesc', icon: Target, output: 'expected_result' },
  { action: 'add_negative_cases', labelKey: 'addNegativeCases', descKey: 'aiAddNegativeCasesDesc', icon: ShieldAlert, output: 'drafts' },
  { action: 'convert_to_gherkin', labelKey: 'convertToGherkin', descKey: 'aiConvertToGherkinDesc', icon: FileCode2, output: 'gherkin' },
  { action: 'split_broad_case', labelKey: 'splitBroadCase', descKey: 'aiSplitBroadCaseDesc', icon: Split, output: 'drafts' },
];

const parseBooleanFlag = (value: unknown): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.toLowerCase() === 'true';
  return Boolean(value);
};

export function TestCaseEdit() {
  const queryClient = useQueryClient();
  const { id, projectId } = useParams<{ id: string; projectId?: string }>();
  // The URL carries the per-project sequence; resolve it to the global test-case id.
  const { id: resolvedTcId, loading: tcIdLoading } = useResolvedEntityId(projectId, 'test-cases', id);
  const navigate = useNavigate();
  const { t, isRTL, language } = useTranslation();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadedCaseSequence, setLoadedCaseSequence] = useState<number | null>(null);
  // Snapshot of the record as loaded, used to tell real edits from a pristine
  // form so leaving the page can't silently discard work.
  const pristineSnapshot = useRef<string | null>(null);
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    preconditions: '',
    steps: '',
    expected_result: '',
    test_type: 'manual' as TestCaseType,
    priority: 'medium' as TestCasePriority,
    status: 'active' as TestCaseStatus,
    tags: [] as string[],
    reference: '',
    test_suite_id: null as number | null,
    section_id: null as number | null,
    is_multistep: false,
    dataset_id: null as number | null,
  });
  
  // Multistep test case steps state
  const [testSteps, setTestSteps] = useState<any[]>([]);
  const [isValidatingProject, setIsValidatingProject] = useState(false);
  const [currentProjectId, setCurrentProjectId] = useState<number | null>(null);
  const suitesQuery = useTestSuites(currentProjectId);
  const { data: testSuiteOptions = [], isLoading: testSuitesLoading } = suitesQuery;
  const sectionsQuery = useTestSuiteSections(currentProjectId, formData.test_suite_id, Boolean(currentProjectId && formData.test_suite_id));
  const sectionsLoading = sectionsQuery.isLoading;
  const sectionOptions = useMemo(() => {
    const flat = new Map<number, { id: number; name: string; indent: number }>();
    const visit = (node: SectionTreeNode, indent: number): void => {
      if (flat.has(node.id)) return;
      flat.set(node.id, { id: node.id, name: node.name, indent });
      node.subsections?.forEach(child => visit(child, indent + 1));
    };
    sectionsQuery.data?.forEach(node => visit(node, 0));
    return [...flat.values()];
  }, [sectionsQuery.data]);
  const routeProjectId = projectId ? Number(projectId) : null;
  const permissions = useProjectPermissions(routeProjectId ?? currentProjectId);
  const [caseCanEdit, setCaseCanEdit] = useState<boolean | null>(null);
  const canWrite = caseCanEdit ?? permissions.canWrite;
  const [customFields, setCustomFields] = useState<CustomFieldDefinition[]>([]);
  const [customFieldValues, setCustomFieldValues] = useState<Record<number, string>>({});
  const [existingCustomFieldValueIds, setExistingCustomFieldValueIds] = useState<Record<number, number>>({});
  const [customFieldsLoading, setCustomFieldsLoading] = useState(false);
  const [customFieldsError, setCustomFieldsError] = useState<string | null>(null);
  const [customFieldsReload, setCustomFieldsReload] = useState(0);
  const [touchedCustomFields, setTouchedCustomFields] = useState<Record<number, boolean>>({});
  const [initialCustomFieldValues, setInitialCustomFieldValues] = useState<Record<number, string>>({});
  const [testTypeOptions, setTestTypeOptions] = useState<SelectOption[]>([]);
  const [priorityOptions, setPriorityOptions] = useState<SelectOption[]>([]);
  const [testTypesLoading, setTestTypesLoading] = useState(false);
  const [datasets, setDatasets] = useState<TestDataset[]>([]);
  const [globalParams, setGlobalParams] = useState<GlobalParameter[]>([]);
  const [aiDialogOpen, setAiDialogOpen] = useState(false);
  const [aiAssistantAction, setAiAssistantAction] = useState<AIAssistantAction>('suggest_steps');
  const [aiInstructions, setAiInstructions] = useState('');
  const [aiAssistantLoading, setAiAssistantLoading] = useState(false);
  const [aiAssistantResult, setAiAssistantResult] = useState<any>(null);
  const [aiStatus, setAiStatus] = useState<AIManagerStatus | null>(null);
  const [loadingAIStatus, setLoadingAIStatus] = useState(false);
  const [creatingDraftIndex, setCreatingDraftIndex] = useState<number | null>(null);
  const [creatingAllDrafts, setCreatingAllDrafts] = useState(false);
  const creatingDrafts = creatingAllDrafts || creatingDraftIndex !== null;
  const [createdDraftInfo, setCreatedDraftInfo] = useState<Record<number, { id: number; project_seq?: number | null; title: string }>>({});
  const [draftTitleOverrides, setDraftTitleOverrides] = useState<Record<number, string>>({});
  // Suggest Steps: how to apply (replace vs append) and which steps are selected.
  const [aiStepMode, setAiStepMode] = useState<'replace' | 'append'>('replace');
  const [aiSelectedSteps, setAiSelectedSteps] = useState<Set<number>>(new Set());

  const displayedTestTypeOptions = useMemo(() => {
    if (!formData.test_type || testTypeOptions.some((option) => option.value === formData.test_type)) {
      return testTypeOptions;
    }

    return [
      { value: formData.test_type, label: formData.test_type },
      ...testTypeOptions,
    ];
  }, [formData.test_type, testTypeOptions]);

  const navigateBack = () => {
    const targetProjectId = currentProjectId ?? routeProjectId;
    if (targetProjectId && loadedCaseSequence) {
      navigate(`/projects/${targetProjectId}/test-cases/${loadedCaseSequence}`);
    } else if (Number.isSafeInteger(resolvedTcId) && resolvedTcId > 0) {
      navigate(`/test-cases/${resolvedTcId}`);
    } else {
      navigate(targetProjectId ? `/projects/${targetProjectId}/test-cases` : '/projects');
    }
  };

  // A section saved against this case that the current suite's tree no longer
  // offers (moved suite, deleted section). Rendered as an explicit option so the
  // trigger doesn't sit blank and read as "no section" while the id is still set.
  const orphanedSectionId = useMemo(() => {
    if (formData.section_id === null || sectionsLoading) return null;
    return sectionOptions.some((option) => option.id === formData.section_id)
      ? null
      : formData.section_id;
  }, [formData.section_id, sectionOptions, sectionsLoading]);

  // Serialized form state; compared against the load-time snapshot to detect edits.
  const formSignature = useMemo(
    () => JSON.stringify({ formData, testSteps, customFieldValues }),
    [formData, testSteps, customFieldValues],
  );
  const isDirty = pristineSnapshot.current !== null && pristineSnapshot.current !== formSignature;

  // Leaving with unsaved edits asks first; saving clears the snapshot so the
  // post-save navigation isn't challenged.
  const requestNavigateBack = () => {
    if (saving) return;
    if (isDirty) {
      setShowDiscardDialog(true);
      return;
    }
    navigateBack();
  };

  // Covers reloads and tab closes, which React Router never sees.
  useEffect(() => {
    if (!isDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isDirty]);

  const [loadError, setLoadError] = useState<string | null>(null);
  const savedSteps = useRef<string | null>(null);

  useEffect(() => {
    let isMounted = true;

    const fetchTestCase = async () => {
      setLoading(true);
      setIsValidatingProject(true);
      setLoadError(null);
      setCurrentProjectId(null);
      setLoadedCaseSequence(null);
      pristineSnapshot.current = null;

      if (tcIdLoading) return;  // wait for the seq -> id resolution
      const numericId = resolvedTcId;
      if (!id || !Number.isFinite(numericId) || numericId <= 0) {
        if (isMounted) {
          setLoadError('invalidTestCaseId');
          setLoading(false);
          setIsValidatingProject(false);
        }
        return;
      }

      try {
        const testCaseData = await testCasesAPI.getById(numericId);
        if (!isMounted) return;
        setLoadedCaseSequence(testCaseData.project_seq ?? null);
        setCaseCanEdit(testCaseData.can_edit ?? null);

        // Legacy case URLs have no project parameter. Resolve the owner before
        // loading project-specific options or checking permissions.
        let actualProjectId = testCaseData.project_id ?? testCaseData.test_suite?.project_id ?? null;
        if (!actualProjectId && testCaseData.test_suite_id) {
          const suite = await testSuitesAPI.getById(testCaseData.test_suite_id);
          if (!isMounted) return;
          actualProjectId = suite?.project_id ?? null;
        }
        if (routeProjectId && actualProjectId && routeProjectId !== actualProjectId) {
          const target = testCaseData.project_seq
            ? `/projects/${actualProjectId}/test-cases/${testCaseData.project_seq}/edit`
            : `/test-cases/${numericId}/edit`;
          navigate(target, { replace: true });
          return;
        }
        setCurrentProjectId(actualProjectId ?? routeProjectId);

        const suiteId = (testCaseData as any).test_suite_id ?? null;
        const sectionId = (testCaseData as any).section_id ?? null;
        const existingCustomValues = ((testCaseData as any).custom_field_values || []).reduce(
          (
            values: {
              fieldValues: Record<number, string>;
              valueIds: Record<number, number>;
            },
            fieldValue: { id: number; field_definition_id: number; value?: string | null }
          ) => {
            values.fieldValues[fieldValue.field_definition_id] = fieldValue.value || '';
            values.valueIds[fieldValue.field_definition_id] = fieldValue.id;
            return values;
          },
          { fieldValues: {}, valueIds: {} }
        );

        const isMultistep = parseBooleanFlag((testCaseData as any).is_multistep);

        if (!isMounted) return;
        const loadedFormData = {
          title: decodeStoredText(testCaseData.title || ''),
          description: testCaseData.description || '',
          preconditions: testCaseData.preconditions || '',
          steps: testCaseData.steps || '',
          expected_result: testCaseData.expected_result || '',
          test_type: (testCaseData.test_type as TestCaseType) || 'manual',
          priority: (testCaseData.priority as TestCasePriority) || 'medium',
          status: (testCaseData.status as TestCaseStatus) || 'active',
          tags: Array.isArray(testCaseData.tags)
            ? testCaseData.tags.map((tag) => tag.name)
            : testCaseData.tags
              ? String(testCaseData.tags).split(',').map((name) => name.trim()).filter(Boolean)
              : [],
          reference: decodeStoredText(testCaseData.reference || ''),
          test_suite_id: suiteId,
          section_id: sectionId,
          is_multistep: isMultistep,
          dataset_id: (testCaseData as any).dataset_id ?? null,
        };
        setFormData(loadedFormData);
        setCustomFieldValues(existingCustomValues.fieldValues);
        setTouchedCustomFields({});
        setInitialCustomFieldValues(existingCustomValues.fieldValues);
        setExistingCustomFieldValueIds(existingCustomValues.valueIds);

        let loadedSteps: any[] = [];
        if (isMultistep) {
          loadedSteps = [...(testCaseData.test_steps ?? await testCasesAPI.getSteps(numericId))]
            .sort((a, b) => a.step_number - b.step_number);
        }
        if (!isMounted) return;
        savedSteps.current = isMultistep ? JSON.stringify(loadedSteps) : null;
        setTestSteps(loadedSteps);
        // Baseline for the unsaved-changes guard, captured only once everything
        // the form renders has been applied.
        pristineSnapshot.current = JSON.stringify({
          formData: loadedFormData,
          testSteps: loadedSteps,
          customFieldValues: existingCustomValues.fieldValues,
        });

      } catch (error) {
        console.error('Failed to fetch test case:', error);
        if (isMounted) setLoadError('failedToLoadTestCase');
      } finally {
        if (isMounted) {
          setLoading(false);
          setIsValidatingProject(false);
        }
      }
    };

    fetchTestCase();
    return () => {
      isMounted = false;
    };

  }, [id, routeProjectId, resolvedTcId, tcIdLoading, navigate]);

  useEffect(() => {
    let isMounted = true;

    const loadAIStatus = async () => {
      setLoadingAIStatus(true);
      try {
        const status = await aiManagerAPI.getStatus();
        if (isMounted) setAiStatus(status);
      } catch (error) {
        console.error('Failed to load AI status:', error);
        if (isMounted) setAiStatus({ active_provider: 'openai', available: false, reason: 'active_provider_not_configured' });
      } finally {
        if (isMounted) setLoadingAIStatus(false);
      }
    };

    loadAIStatus();
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    const optionsProjectId = routeProjectId ?? currentProjectId;
    if (!optionsProjectId) {
      setTestTypeOptions([]);
      setPriorityOptions([]);
      return;
    }
    let cancelled = false;
    const loadTestTypes = async () => {
      setTestTypesLoading(true);
      try {
        const [types, priorities] = await Promise.allSettled([
          enumsAPI.getTestTypes(optionsProjectId),
          enumsAPI.getPriorities(optionsProjectId),
        ]);
        if (cancelled) return;
        setTestTypeOptions(types.status === 'fulfilled' ? definitionOptions(types.value) : []);
        setPriorityOptions(priorities.status === 'fulfilled' ? definitionOptions(priorities.value) : []);
        if (types.status === 'rejected') throw types.reason;
        if (priorities.status === 'rejected') throw priorities.reason;
      } catch (error) {
        if (cancelled) return;
        console.error('Failed to load project definitions:', error);
        toast({ title: t('error'), description: t('failedToLoadEnums'), variant: 'destructive' });
      } finally {
        if (!cancelled) setTestTypesLoading(false);
      }
    };

    loadTestTypes();
    return () => { cancelled = true; };
  }, [currentProjectId, routeProjectId, language, t]);

  useEffect(() => {
    if (!currentProjectId) {
      setCustomFields([]);
      setCustomFieldsError(null);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      setCustomFieldsLoading(true);
      setCustomFieldsError(null);
      try {
        const fields = await customFieldsAPI.getDefinitions(currentProjectId, 'test_case', controller.signal);
        if (!cancelled) setCustomFields(Array.isArray(fields) ? fields : []);
      } catch (error) {
        if (cancelled) return;
        console.error('Failed to load custom fields:', error);
        setCustomFields([]);
        setCustomFieldsError(t('failedToLoadCustomFields'));
      } finally {
        if (!cancelled) setCustomFieldsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentProjectId, customFieldsReload]);

  // Reusable datasets this case can iterate over during a run.
  useEffect(() => {
    if (!currentProjectId) {
      setDatasets([]);
      return;
    }
    let cancelled = false;
    datasetsAPI
      .list(currentProjectId)
      .then((rows) => { if (!cancelled) setDatasets(rows); })
      .catch(() => { if (!cancelled) setDatasets([]); });
    return () => { cancelled = true; };
  }, [currentProjectId]);

  // Global parameters this case can reference as ${name} in its step text.
  useEffect(() => {
    if (!currentProjectId) {
      setGlobalParams([]);
      return;
    }
    let cancelled = false;
    loadProjectParameters(currentProjectId)
      .then((rows) => { if (!cancelled) setGlobalParams(rows); })
      .catch(() => { if (!cancelled) setGlobalParams([]); });
    return () => { cancelled = true; };
  }, [currentProjectId]);

  const handleInputChange = (field: string, value: string | number | null) => {
    setFormData(prev => {
      const updated = {
        ...prev,
        [field]: value
      };
      
      // If test suite changes, reset section
      if (field === 'test_suite_id' && value !== prev.test_suite_id) {
        updated.section_id = null;
      }
      
      return updated;
    });
  };

  const handleTagsChange = (next: string[]) => {
    setFormData(prev => ({ ...prev, tags: next }));
  };

  // Multistep handlers
  const handleMultistepToggle = (isMultistep: boolean) => {
    setFormData(prev => ({ ...prev, is_multistep: isMultistep }));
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
    const newStepNumber = testSteps.length + 1;
    setTestSteps(prev => [...prev, {
      step_number: newStepNumber,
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

  const normalizeAISteps = (steps: any[]) =>
    steps.map((step: any, index: number) => ({
      step_number: index + 1,
      action: step.action || '',
      expected_result: step.expected_result || '',
      step_type: step.step_type || 'manual',
    }));

  // Every apply mutates form state, so pair it with an Undo so the user can
  // back out a suggestion they didn't want.
  const toastWithUndo = (description: string, undo: () => void) => {
    toast({
      title: t('applied'),
      description,
      action: (
        <ToastAction altText={t('undo')} onClick={undo}>
          {t('undo')}
        </ToastAction>
      ),
    });
  };

  const toggleSelectedStep = (index: number) => {
    setAiSelectedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index); else next.add(index);
      return next;
    });
  };

  // Suggest Steps: apply only the selected steps, either replacing the list or
  // appending to the existing steps; never a blind overwrite.
  const applyAISteps = () => {
    const steps = aiAssistantResult?.steps;
    if (!Array.isArray(steps) || steps.length === 0) return;
    const chosen = steps.filter((_: any, index: number) => aiSelectedSteps.has(index));
    if (chosen.length === 0) {
      toast({ variant: 'destructive', title: t('validationError'), description: t('aiSelectAtLeastOneStep') });
      return;
    }
    const previousSteps = testSteps;
    const previousMultistep = formData.is_multistep;
    const nextSteps = aiStepMode === 'append'
      ? normalizeAISteps([...testSteps, ...chosen])
      : normalizeAISteps(chosen);
    setTestSteps(nextSteps);
    setFormData((current) => ({ ...current, is_multistep: true }));
    setAiDialogOpen(false);
    toastWithUndo(
      aiStepMode === 'append' ? t('aiStepsAppended', { count: chosen.length }) : t('aiStepsApplied'),
      () => {
        setTestSteps(previousSteps);
        setFormData((current) => ({ ...current, is_multistep: previousMultistep }));
      },
    );
  };

  const applyAIExpectedResult = () => {
    const perStep = aiAssistantResult?.step_expected_results;
    // Multistep-aware: when the model returns per-step expected results and the
    // case is multistep, improve each step's expected result in place rather
    // than the legacy single field the user isn't even looking at.
    if (formData.is_multistep && Array.isArray(perStep) && perStep.length > 0 && testSteps.length > 0) {
      const byNumber = new Map<number, string>();
      perStep.forEach((item: any) => {
        if (item && typeof item.step_number === 'number' && item.expected_result) {
          byNumber.set(item.step_number, item.expected_result);
        }
      });
      if (byNumber.size === 0) return;
      const previousSteps = testSteps;
      const nextSteps = testSteps.map((step, index) => {
        const improved = byNumber.get(step.step_number ?? index + 1);
        return improved ? { ...step, expected_result: improved } : step;
      });
      setTestSteps(nextSteps);
      setAiDialogOpen(false);
      toastWithUndo(t('aiExpectedResultApplied'), () => setTestSteps(previousSteps));
      return;
    }
    if (!aiAssistantResult?.expected_result) return;
    const previous = formData.expected_result;
    setFormData((current) => ({ ...current, expected_result: aiAssistantResult.expected_result }));
    setAiDialogOpen(false);
    toastWithUndo(t('aiExpectedResultApplied'), () => setFormData((current) => ({ ...current, expected_result: previous })));
  };

  // Keep Gherkin verbatim. The steps field is a Markdown editor that collapses
  // single newlines, so wrap it in a fenced code block; that round-trips
  // losslessly and renders as monospace, which suits BDD text.
  const applyAIGherkin = () => {
    if (!aiAssistantResult?.gherkin) return;
    const gherkin = String(aiAssistantResult.gherkin).trim();
    const fenced = `\`\`\`gherkin\n${gherkin}\n\`\`\``;
    const previousSteps = formData.steps;
    const previousMultistep = formData.is_multistep;
    setFormData((current) => ({ ...current, steps: fenced, is_multistep: false }));
    setAiDialogOpen(false);
    toastWithUndo(t('aiGherkinApplied'), () => setFormData((current) => ({ ...current, steps: previousSteps, is_multistep: previousMultistep })));
  };

  // Turn a Gherkin scenario into structured multistep rows: Given/When/And/But
  // become step actions; a Then (and its trailing And/But) becomes the expected
  // result of the step it follows. Feature/Scenario/Background lines are skipped.
  const parseGherkinToSteps = (gherkin: string) => {
    const stepLine = /^(Given|When|Then|And|But|\*)\b\s*(.*)$/i;
    const steps: { step_number: number; action: string; expected_result: string; step_type: string }[] = [];
    let lastWasThen = false;
    for (const raw of gherkin.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const match = line.match(stepLine);
      if (!match) continue; // Feature/Scenario/Background/Rule/comments
      const keyword = match[1].toLowerCase();
      const full = `${match[1]} ${match[2].trim()}`.trim();
      const isOutcome = keyword === 'then' || ((keyword === 'and' || keyword === 'but' || keyword === '*') && lastWasThen);
      if (isOutcome && steps.length > 0) {
        const prev = steps[steps.length - 1];
        prev.expected_result = prev.expected_result ? `${prev.expected_result}\n${full}` : full;
      } else {
        steps.push({ step_number: steps.length + 1, action: full, expected_result: '', step_type: 'manual' });
      }
      lastWasThen = keyword === 'then' || (lastWasThen && (keyword === 'and' || keyword === 'but' || keyword === '*'));
    }
    return steps;
  };

  const convertGherkinToSteps = () => {
    if (!aiAssistantResult?.gherkin) return;
    const parsed = parseGherkinToSteps(String(aiAssistantResult.gherkin));
    if (parsed.length === 0) {
      toast({ variant: 'destructive', title: t('error'), description: t('aiGherkinNoSteps') });
      return;
    }
    const previousSteps = testSteps;
    const previousMultistep = formData.is_multistep;
    setTestSteps(parsed);
    setFormData((current) => ({ ...current, is_multistep: true }));
    setAiDialogOpen(false);
    toastWithUndo(t('aiGherkinConverted', { count: parsed.length }), () => {
      setTestSteps(previousSteps);
      setFormData((current) => ({ ...current, is_multistep: previousMultistep }));
    });
  };

  // Drafts (negative cases / split) are separate test cases; create them in the
  // current suite/section without disturbing the case being edited. New cases
  // inherit the source case's reference (traceability) and carry an origin tag.
  const createDraftAsTestCase = async (draft: any, index: number) => {
    if (!canWrite) return null;
    if (!formData.test_suite_id) {
      toast({ variant: 'destructive', title: t('validationError'), description: t('testSuiteRequired') });
      return null;
    }
    if (createdDraftInfo[index]) return createdDraftInfo[index];
    setCreatingDraftIndex(index);
    try {
      const draftSteps = Array.isArray(draft.test_steps) ? normalizeAISteps(draft.test_steps) : [];
      const title = (draftTitleOverrides[index] ?? draft.title ?? '').trim();
      const stepError = draftSteps.length > 0 && getStepError(draftSteps);
      const textError = caseTextError(title, formData.reference);
      if (textError || stepError) {
        toast({
          variant: 'destructive',
          title: t('validationError'),
          description: stepError ? t(stepError.key, { row: stepError.row }) : t(textError),
        });
        return null;
      }
      const originTag = aiAssistantAction === 'add_negative_cases' ? 'negative' : aiAssistantAction === 'split_broad_case' ? 'split' : '';
      const draftTags: string[] = Array.isArray(draft.tags) ? draft.tags : String(draft.tags ?? '').split(',');
      const tags = [...new Set([...draftTags, originTag].map(value => value.trim()).filter(Boolean))];
      const tagsError = caseTagError(tags);
      if (tagsError) {
        toast({ variant: 'destructive', title: t('validationError'), description: t(tagsError, { max: CASE_TAG_COUNT_LIMIT }) });
        return null;
      }
      const created = await testCasesAPI.create({
        title,
        description: draft.description || '',
        preconditions: draft.preconditions || '',
        steps: draft.steps || '',
        expected_result: draft.expected_result || '',
        priority: draft.priority || 'medium',
        test_type: draft.test_type || 'manual',
        status: 'active',
        tags,
        reference: formData.reference || '',
        test_suite_id: formData.test_suite_id,
        section_id: formData.section_id,
        is_multistep: draftSteps.length > 0,
        test_steps: draftSteps.length > 0 ? draftSteps : undefined,
      });
      setCreatedDraftInfo((prev) => ({ ...prev, [index]: { id: created.id, project_seq: (created as any).project_seq ?? null, title } }));
      if (currentProjectId) void invalidateSuiteProjectData(queryClient, currentProjectId);
      toast({ title: t('aiDraftCreated'), description: title });
      return { id: created.id, project_seq: (created as any).project_seq ?? null, title };
    } catch (error: any) {
      console.error('Failed to create draft test case:', error);
      toast({
        variant: 'destructive',
        title: t('saveFailed'),
        description: getApiErrorMessage(error, t('failedToCreateTestCase')),
      });
      return null;
    } finally {
      setCreatingDraftIndex(null);
    }
  };

  const createAllDrafts = async () => {
    const drafts = aiAssistantResult?.drafts;
    if (!Array.isArray(drafts) || drafts.length === 0) return;
    setCreatingAllDrafts(true);
    try {
      for (let index = 0; index < drafts.length; index += 1) {
        if (!createdDraftInfo[index]) {
          // Sequential so failures are isolated and the backend isn't hammered.
          await createDraftAsTestCase(drafts[index], index);
        }
      }
    } finally {
      setCreatingAllDrafts(false);
    }
  };

  const runAIAssistant = async (action: AIAssistantAction) => {
    const numericId = resolvedTcId;
    if (!Number.isFinite(numericId) || numericId <= 0) return;
    setAiAssistantAction(action);
    setAiAssistantLoading(true);
    setAiAssistantResult(null);
    setCreatedDraftInfo({});
    setDraftTitleOverrides({});
    setCreatingDraftIndex(null);
    setAiStepMode('replace');
    setAiSelectedSteps(new Set());
    try {
      const result = currentProjectId
        ? await testCasesAPI.assistDraft({
            project_id: currentProjectId,
            action,
            instructions: aiInstructions.trim() || undefined,
            title: formData.title,
            description: formData.description,
            preconditions: formData.preconditions,
            steps: formData.steps,
            expected_result: formData.expected_result,
            priority: formData.priority,
            test_type: formData.test_type,
            tags: formData.tags.join(', '),
            reference: formData.reference,
            // Backend caps steps at 30 and requires non-empty action+expected.
            test_steps: testSteps
              .filter((step: any) => String(step?.action ?? '').trim() && String(step?.expected_result ?? '').trim())
              .slice(0, 30)
              .map((step: any) => ({
                step_number: step.step_number,
                action: String(step.action).slice(0, 2000),
                expected_result: String(step.expected_result).slice(0, 2000),
                step_type: step.step_type || 'manual',
              })),
          })
        : await testCasesAPI.assist(numericId, {
            action,
            instructions: aiInstructions.trim() || undefined,
          });
      setAiAssistantResult(result);
      // Default-select every suggested step so "Apply" works with one click.
      if (Array.isArray(result?.steps) && result.steps.length > 0) {
        setAiSelectedSteps(new Set(result.steps.map((_: any, index: number) => index)));
      }
      setAiDialogOpen(true);
    } catch (error: any) {
      console.error('AI test case assistant failed:', error);
      toast({
        variant: 'destructive',
        title: t('error'),
        description: getApiErrorMessage(error, t('aiAssistantFailed')),
      });
    } finally {
      setAiAssistantLoading(false);
    }
  };

  const handleCustomFieldChange = (fieldId: number, value: string | boolean) => {
    setTouchedCustomFields((prev) => ({ ...prev, [fieldId]: true }));
    setCustomFieldValues((prev) => ({
      ...prev,
      [fieldId]: String(value),
    }));
  };

  // Effective value: an explicitly set value wins (including ''), otherwise
  // the definition default applies — same semantics as the create modal.
  const getEffectiveCustomFieldValue = (field: CustomFieldDefinition): string =>
    customFieldValues[field.id] ?? field.default_value ?? '';

  const handleCustomFieldMultiSelectToggle = (field: CustomFieldDefinition, option: string, checked: boolean) => {
    const fieldId = field.id;
    setTouchedCustomFields((prev) => ({ ...prev, [fieldId]: true }));
    setCustomFieldValues((prev) => {
      const current = parseMultiSelectValues(prev[fieldId] ?? field.default_value ?? '');
      const next = checked
        ? [...current, option]
        : current.filter((value) => value !== option);

      return {
        ...prev,
        [fieldId]: formatMultiSelectValues(next),
      };
    });
  };

  const getCustomFieldValidationError = (field: CustomFieldDefinition): string =>
    validateCustomFieldValue(field, getEffectiveCustomFieldValue(field), t);

  const customFieldValidationErrors = useMemo(() => {
    const errors: Record<number, string> = {};
    customFields.forEach((field) => {
      if (!touchedCustomFields[field.id]) return;
      const error = getCustomFieldValidationError(field);
      if (error) {
        errors[field.id] = error;
      }
    });
    return errors;
  }, [customFields, customFieldValues, touchedCustomFields, language]);

  const syncCustomFieldValues = async (testCaseId: number): Promise<{ failedFields: string[] }> => {
    const results = await Promise.allSettled(customFields.map(async (field) => {
      const rawValue = getEffectiveCustomFieldValue(field);
      let value = field.field_type === 'boolean'
        ? (rawValue === 'true' || rawValue === 'false' ? rawValue : '')
        : (rawValue === undefined || rawValue === null ? '' : String(rawValue));
      if (field.field_type === 'multiselect') {
        const allowedOptions = new Set(parseCustomFieldOptions(field.options));
        const sanitizedValues = parseMultiSelectValues(value).filter((selectedOption) => allowedOptions.has(selectedOption));
        value = formatMultiSelectValues(sanitizedValues);
      }
      // Only sync fields the user actually changed: re-saving untouched
      // legacy values would fail the whole save if rules tightened since.
      const initialRaw = initialCustomFieldValues[field.id] ?? field.default_value ?? '';
      if (rawValue === initialRaw) return;
      const existingValueId = existingCustomFieldValueIds[field.id];

      if (existingValueId && value.trim() === '') {
        await customFieldsAPI.deleteValue(existingValueId);
        setExistingCustomFieldValueIds((previous) => {
          const next = { ...previous };
          delete next[field.id];
          return next;
        });
        return;
      }

      if (existingValueId) {
        await customFieldsAPI.updateValue(existingValueId, { value });
        return;
      }

      if (value.trim() !== '') {
        const createdValue = await customFieldsAPI.createValue({
          field_definition_id: field.id,
          test_case_id: testCaseId,
          value,
        });
        setExistingCustomFieldValueIds((previous) => ({ ...previous, [field.id]: createdValue.id }));
      }
    }));

    const failedFields: string[] = [];
    results.forEach((outcome, index) => {
      if (outcome.status === 'rejected') {
        const fieldName = customFields[index]?.name || `Field #${customFields[index]?.id ?? '?'}`;
        failedFields.push(fieldName);
        console.error(`Failed to sync custom field "${fieldName}":`, outcome.reason);
      }
    });

    setInitialCustomFieldValues((prev) => {
      const next = { ...prev };
      results.forEach((outcome, index) => {
        if (outcome.status !== 'fulfilled') return;
        const field = customFields[index];
        next[field.id] = getEffectiveCustomFieldValue(field);
      });
      return next;
    });

    return { failedFields };
  };

  const handleSave = async () => {
    if (!canWrite || saving || customFieldsLoading) return;
    if (customFieldsError) {
      toast({
        variant: 'destructive',
        title: t('validationError'),
        description: t('failedToLoadCustomFields'),
      });
      return;
    }
    // Write against the resolved global id, never the raw URL param: that param is
    // the per-project sequence, so PUTting to it would overwrite whichever test case
    // happens to own that global id.
    const numericId = resolvedTcId;
    if (!id || tcIdLoading || !Number.isFinite(numericId) || numericId <= 0) {
      toast({
        variant: 'destructive',
        title: t('validationError'),
        description: t('invalidTestCaseId'),
      });
      return;
    }

    const textError = caseTextError(formData.title, formData.reference);
    if (textError) {
      toast({
        variant: 'destructive',
        title: t('validationError'),
        description: t(textError),
      });
      return;
    }

    const tagsError = caseTagError(formData.tags);
    if (tagsError) {
      toast({
        variant: 'destructive',
        title: t('validationError'),
        description: t(tagsError, { max: CASE_TAG_COUNT_LIMIT }),
      });
      return;
    }

    if (formData.test_suite_id === null) {
      toast({
        variant: 'destructive',
        title: t('validationError'),
        description: t('testSuiteRequired'),
      });
      return;
    }

    const nextSteps = formData.is_multistep ? JSON.stringify(testSteps) : null;
    const stepsChanged = nextSteps !== savedSteps.current;
    const stepError = stepsChanged && formData.is_multistep && getStepError(testSteps);
    if (stepError) {
      toast({ title: t('validationError'), description: t(stepError.key, { row: stepError.row }), variant: 'destructive' });
      return;
    }

    const customFieldError = customFields
      .map(getCustomFieldValidationError)
      .find(Boolean);

    if (customFieldError) {
      toast({
        variant: 'destructive',
        title: t('validationError'),
        description: customFieldError,
      });
      return;
    }

    setSaving(true);
    let caseUpdated = false;
    try {
      // Payload notes:
      //   - test_suite_id: must be a number (backend column is non-nullable). Null was
      //     blocked above.
      //   - section_id: explicit null clears the assignment server-side, which would
      //     otherwise be impossible because exclude_unset drops undefined fields.
      // The step endpoint switches modes in the transaction replacing the rows.
      const { is_multistep, ...caseFields } = formData;
      const payload = {
        ...caseFields,
        title: formData.title.trim(),
        test_suite_id: formData.test_suite_id,
        section_id: formData.section_id,
      };

      await testCasesAPI.update(numericId, payload);
      caseUpdated = true;
      // Until all writes succeed, even reverting to the original form may
      // require another save to undo changes already persisted on the server.
      pristineSnapshot.current = '';

      // The step endpoint replaces every row, including its database identity.
      if (stepsChanged) {
        await testCasesAPI.createWithSteps(numericId, is_multistep ? testSteps : []);
        savedSteps.current = nextSteps;
      }

      const { failedFields } = await syncCustomFieldValues(numericId);

      if (failedFields.length > 0) {
        toast({
          variant: 'destructive',
          title: t('failedToSaveCustomField'),
          description: t('customFieldsPartialFailure', { fields: failedFields.join(', ') }),
        });
        return;
      }

      pristineSnapshot.current = null;
      navigateBack();
    } catch (error) {
      console.error('Failed to save test case:', error);
      toast({
        variant: 'destructive',
        title: t('saveFailed'),
        description: getApiErrorMessage(error, t('failedToSaveTestCase')),
      });
    } finally {
      if (caseUpdated) {
        if (currentProjectId) void invalidateSuiteProjectData(queryClient, currentProjectId);
        void queryClient.invalidateQueries({ queryKey: testCaseRevisionKeys.detail(numericId) });
      }
      setSaving(false);
    }
  };

  if (loading || tcIdLoading || isValidatingProject) {
    return (
      <div className="container mx-auto p-6">
        <div className="animate-pulse">
          <div className="h-8 bg-gray-200 rounded w-1/4 mb-4"></div>
          <div className="h-64 bg-gray-200 rounded"></div>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="container mx-auto p-6" dir={isRTL ? 'rtl' : 'ltr'}>
        <div className="flex items-center gap-4 mb-6">
          <Button variant="ghost" size="sm" onClick={navigateBack}>
            <ArrowLeft className={`h-4 w-4 ${isRTL ? 'mr-0 ml-2' : 'mr-2'}`} />
            {t('back')}
          </Button>
        </div>
        <Card>
          <CardContent className="py-12 text-center space-y-4">
            <AlertTriangle className="h-10 w-10 mx-auto text-amber-500" />
            <p className="text-sm text-muted-foreground">
              {t(loadError as 'invalidTestCaseId' | 'failedToLoadTestCase')}
            </p>
            <Button variant="outline" onClick={() => window.location.reload()}>
              <RefreshCw className={`h-4 w-4 ${isRTL ? 'ml-2 mr-0' : 'mr-2'}`} />
              {t('retry')}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const aiActionsDisabled = creatingDrafts || loadingAIStatus || aiStatus?.available === false || !canWrite || !currentProjectId;

  return (
    <div className="container mx-auto p-6" dir={isRTL ? 'rtl' : 'ltr'}>
      <div className="flex items-center gap-4 mb-6">
        <Button variant="ghost" size="sm" onClick={requestNavigateBack} disabled={saving}>
          <ArrowLeft className={`h-4 w-4 ${isRTL ? 'mr-0 ml-2' : 'mr-2'}`} />
          {t('back')}
        </Button>
        <h1 className="text-2xl font-bold">{canWrite ? t('editTestCase') : t('readOnlyAccess')}</h1>
      </div>
      {!canWrite && <p role="status" className="mb-4 text-muted-foreground">{t('readOnlyAccessDescription')}</p>}

      <Card>
        <CardHeader>
          <CardTitle>{t('testCaseDetails')}</CardTitle>
          {!currentProjectId && (
            <p className="text-sm text-amber-600 dark:text-amber-400 mt-2">
              ⚠️ {t('testCaseNotAssociatedWarning')}
            </p>
          )}
        </CardHeader>
        <CardContent className="space-y-6" inert={!canWrite || saving} aria-busy={saving}>
          <div className="rounded-xl border border-indigo-200/70 bg-gradient-to-br from-indigo-50/80 to-purple-50/40 p-4 dark:border-indigo-900/60 dark:from-indigo-950/30 dark:to-purple-950/20">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
                  <Sparkles className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{t('aiTestCaseAssistant')}</h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{t('aiAssistantPanelDescription')}</p>
                </div>
              </div>
              {loadingAIStatus ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white/70 px-2.5 py-1 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('loading')}
                </span>
              ) : aiStatus && !aiStatus.available ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {t('aiEnabledTokenMissing')}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">
                  <Sparkles className="h-3.5 w-3.5" />
                  {aiStatus?.active_provider ? t('aiReadyWithProvider', { provider: aiStatus.active_provider }) : t('aiReady')}
                </span>
              )}
            </div>

            <div className="mt-3 space-y-1.5">
              <Label htmlFor="ai-assistant-instructions" className="text-xs text-slate-600 dark:text-slate-400">{t('aiAssistantInstructionsLabel')}</Label>
              <Input
                id="ai-assistant-instructions"
                value={aiInstructions}
                onChange={(event) => setAiInstructions(event.target.value)}
                placeholder={t('aiAssistantInstructionsPlaceholder')}
                maxLength={2000}
                disabled={aiActionsDisabled}
                className="bg-white/80 dark:bg-slate-950/50"
              />
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {AI_ASSISTANT_ACTIONS.map(({ action, labelKey, descKey, icon: Icon }) => {
                const isRunning = aiAssistantLoading && aiAssistantAction === action;
                return (
                  <button
                    key={action}
                    type="button"
                    onClick={() => runAIAssistant(action)}
                    disabled={aiActionsDisabled || aiAssistantLoading}
                    className="group flex items-start gap-2.5 rounded-lg border border-slate-200 bg-white/80 p-2.5 text-start transition hover:border-indigo-300 hover:bg-white hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-800 dark:bg-slate-950/50 dark:hover:border-indigo-700 dark:hover:bg-slate-900"
                  >
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-indigo-100 text-indigo-700 transition group-hover:bg-indigo-600 group-hover:text-white dark:bg-indigo-950/60 dark:text-indigo-300">
                      {isRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-slate-900 dark:text-slate-100">{t(labelKey)}</span>
                      <span className="block text-xs text-slate-500 dark:text-slate-400">{t(descKey)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <Label htmlFor="title">
              {t('title')}<span className="text-red-500 ml-1">*</span>
            </Label>
            <Input
              id="title"
              value={formData.title}
              onChange={(e) => handleInputChange('title', e.target.value)}
              maxLength={CASE_TEXT_LIMIT}
              placeholder={t('enterTestCaseTitle')}
              className="w-full"
              required
              aria-invalid={formData.title.trim().length === 0}
            />
            {formData.title.trim().length === 0 && (
              <p className="text-xs text-red-600 dark:text-red-400 mt-1">{t('titleRequired')}</p>
            )}
          </div>

          <ReferenceField
            value={formData.reference}
            onChange={(value) => handleInputChange('reference', value)}
            projectId={currentProjectId}
          />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="test_suite">{t('testSuite')} {currentProjectId && <span className="text-xs text-muted-foreground">({t('projectId')}: {currentProjectId})</span>}</Label>
              <Select
                value={formData.test_suite_id === null ? '' : String(formData.test_suite_id)}
                onValueChange={(value) => handleInputChange('test_suite_id', value ? parseInt(value, 10) : null)}
                disabled={testSuitesLoading || !currentProjectId}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={
                    testSuitesLoading
                      ? t('loadingTestSuites')
                      : !currentProjectId
                        ? t('noProjectSelected')
                        : testSuiteOptions.length === 0
                          ? t('noTestSuitesAvailable')
                          : t('selectTestSuite')
                  } />
                </SelectTrigger>
                <SelectContent>
                  {testSuiteOptions.map((suite) => (
                    <SelectItem key={suite.id} value={String(suite.id)}>
                      {suite.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {suitesQuery.isError && (
                <p role="alert">{t('failedToLoadTestSuites')} <Button type="button" variant="link" onClick={() => void suitesQuery.refetch()}>{t('retry')}</Button></p>
              )}
              {formData.test_suite_id === null && (
                <p className="text-xs text-red-600 dark:text-red-400 mt-1">{t('testSuiteRequired')}</p>
              )}
              {!testSuitesLoading && !currentProjectId && (
                <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                  {t('ensureTestCaseBelongsToProject')}
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="test_type">{t('testType')}</Label>
              <Select value={formData.test_type} onValueChange={(value) => handleInputChange('test_type', value as TestCaseType)}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={testTypesLoading ? t('loading') : t('selectTestType')} />
                </SelectTrigger>
                <SelectContent>
                  {displayedTestTypeOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="priority">{t('priority')}</Label>
              <Select value={formData.priority} onValueChange={(value) => handleInputChange('priority', value as TestCasePriority)}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={t('selectPriority')} />
                </SelectTrigger>
                <SelectContent>
                  {!priorityOptions.some(option => option.value === formData.priority) && (
                    <SelectItem value={formData.priority}>{formData.priority}</SelectItem>
                  )}
                  {priorityOptions.map(option => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="status">{t('status')}</Label>
              <Select value={formData.status} onValueChange={(value) => handleInputChange('status', value as TestCaseStatus)}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={t('selectStatus')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">{t('active')}</SelectItem>
                  <SelectItem value="inactive">{t('inactive')}</SelectItem>
                  <SelectItem value="archived">{t('archived')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {currentProjectId && formData.test_suite_id && (
            <div>
              <Label htmlFor="section">{t('section')}</Label>
              <Select
                value={formData.section_id === null ? 'no-section' : String(formData.section_id)}
                onValueChange={(value) =>
                  handleInputChange('section_id', value === 'no-section' ? null : parseInt(value, 10))
                }
                disabled={sectionsLoading || (sectionOptions.length === 0 && formData.section_id === null)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={
                    sectionsLoading 
                      ? t('loadingSections') 
                      : sectionOptions.length === 0 
                        ? t('noSectionsAvailable') 
                        : t('selectSection')
                  } />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="no-section">
                    {t('noSection')}
                  </SelectItem>
                  {orphanedSectionId !== null && (
                    <SelectItem value={String(orphanedSectionId)}>
                      {t('unknownSectionOption', { id: String(orphanedSectionId) })}
                    </SelectItem>
                  )}
                  {sectionOptions.map((opt) => (
                    <SelectItem key={opt.id} value={String(opt.id)}>
                      {'\u00A0'.repeat(opt.indent * 2)}{opt.indent > 0 ? '↳ ' : ''}{opt.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {sectionsQuery.isError ? (
                <p role="alert">{t('failedToLoadSections')} <Button type="button" variant="link" onClick={() => void sectionsQuery.refetch()}>{t('retry')}</Button></p>
              ) : !sectionsLoading && sectionOptions.length === 0 && formData.test_suite_id && (
                <p className="text-xs text-muted-foreground mt-1">
                  {t('noSectionsFoundForSuite')}
                </p>
              )}
            </div>
          )}

          <div>
            <Label htmlFor="dataset">{t('testDataSet')}</Label>
            <Select
              value={formData.dataset_id === null ? 'none' : String(formData.dataset_id)}
              onValueChange={(value) =>
                handleInputChange('dataset_id', value === 'none' ? null : parseInt(value, 10))
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder={t('selectDataset')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t('noDataset')}</SelectItem>
                {datasets.map((ds) => (
                  <SelectItem key={ds.id} value={String(ds.id)}>
                    {ds.name} ({t('datasetRowCount', { count: String(ds.rows.length) })})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {(() => {
              const selected = datasets.find((d) => d.id === formData.dataset_id);
              if (!selected) {
                return <p className="text-xs text-muted-foreground mt-1">{t('datasetAttachHint')}</p>;
              }
              return (
                <p className="text-xs text-muted-foreground mt-1">
                  {t('datasetParametersLabel')}: {selected.parameters.map((p) => `\${${p}}`).join(', ')}
                </p>
              );
            })()}
          </div>

          {globalParams.length > 0 && (
            <div>
              <Label>{t('globalParameters')}</Label>
              <p className="text-xs text-muted-foreground mt-1">{t('globalParamsEditorHint')}</p>
              <div className="flex flex-wrap gap-1 mt-2">
                {globalParams.map((p) => (
                  <Badge
                    key={p.id}
                    variant="secondary"
                    className="font-mono text-[10px] cursor-pointer"
                    title={p.is_encrypted ? t('encrypted') : p.value}
                    onClick={() => navigator.clipboard?.writeText(`\${${p.name}}`)}
                  >
                    {`\${${p.name}}`}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          <div>
            <Label htmlFor="tags">{t('tags')}</Label>
            <TagChipInput
              id="tags"
              projectId={currentProjectId}
              value={formData.tags}
              onChange={handleTagsChange}
              className="mt-1"
            />
            <p className="mt-1 text-xs text-muted-foreground">{t('tagsHelper')}</p>
          </div>

          <div>
            <Label htmlFor="description">{t('description')}</Label>
            <ContentEditor
              value={formData.description}
              onChange={(value) => handleInputChange('description', value)}
              placeholder={t('enterTestCaseDescription')}
              format="markdown"
              minHeight="120px"
              className="mt-1"
            />
          </div>

          <div>
            <Label htmlFor="preconditions">{t('preconditions')}</Label>
            <ContentEditor
              value={formData.preconditions}
              onChange={(value) => handleInputChange('preconditions', value)}
              placeholder={t('describePreconditions')}
              format="markdown"
              minHeight="120px"
              className="mt-1"
            />
          </div>

          {(customFieldsLoading || customFieldsError || customFields.length > 0) && (
            <Card className="border-slate-200 shadow-xs dark:border-slate-800">
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold">{t('customFields')}</CardTitle>
                {customFieldsLoading && (
                  <p className="text-sm text-muted-foreground">{t('loadingCustomFields')}</p>
                )}
                {customFieldsError && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-destructive" role="alert">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{customFieldsError}</span>
                    <Button type="button" size="sm" variant="outline" onClick={() => setCustomFieldsReload((n) => n + 1)}>
                      {t('retry')}
                    </Button>
                  </div>
                )}
              </CardHeader>
              <CardContent className="space-y-4">
                {!customFieldsLoading && !customFieldsError && customFields.map((field) => {
                  const fieldError = customFieldValidationErrors[field.id];
                  const fieldOptions = parseCustomFieldOptions(field.options);
                  const effectiveValue = customFieldValues[field.id] ?? field.default_value ?? '';
                  const selectedValues = parseMultiSelectValues(effectiveValue);

                  return (
                    <div key={field.id} className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="space-y-1">
                          <Label htmlFor={`custom-field-${field.id}`} className="text-sm font-semibold text-slate-900 dark:text-white">
                            {field.name}
                            {field.is_required && (
                              <>
                                <span className="text-red-500 ms-1" aria-hidden="true">*</span>
                                <span className="sr-only"> ({t('required')})</span>
                              </>
                            )}
                          </Label>
                          {field.description && (
                            <p className="text-xs leading-5 text-muted-foreground">{field.description}</p>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Badge variant="outline" className="rounded-full text-[10px]">{{ text: t('textType'), number: t('numberType'), date: t('dateType'), boolean: t('booleanType'), select: t('selectType'), multiselect: t('multiselectType') }[field.field_type] || field.field_type}</Badge>
                          {field.is_required && (
                            <Badge className="rounded-full bg-amber-100 text-[10px] text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">{t('requiredBadge')}</Badge>
                          )}
                        </div>
                      </div>

                      {field.field_type === 'boolean' ? (
                        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                          <Checkbox
                            id={`custom-field-${field.id}`}
                            checked={effectiveValue === 'true'}
                            disabled={!canWrite}
                            onCheckedChange={(checked) => handleCustomFieldChange(field.id, checked === true)}
                          />
                          <Label htmlFor={`custom-field-${field.id}`} className="text-sm text-slate-700 dark:text-slate-300">
                            {effectiveValue === 'true' ? t('true') : effectiveValue === 'false' ? t('false') : t('notSet')}
                          </Label>
                          {field.is_required && effectiveValue !== 'true' && effectiveValue !== 'false' && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => handleCustomFieldChange(field.id, false)}
                            >
                              {t('setDefaultFalse')}
                            </Button>
                          )}
                        </div>
                      ) : field.field_type === 'select' ? (
                        <Select
                          value={effectiveValue || '__none__'}
                          disabled={!canWrite}
                          onValueChange={(value) => handleCustomFieldChange(field.id, value === '__none__' ? '' : value)}
                        >
                          <SelectTrigger id={`custom-field-${field.id}`} className="bg-white dark:bg-slate-900" aria-invalid={!!fieldError} aria-describedby={fieldError ? `custom-field-${field.id}-error` : undefined}>
                            <SelectValue placeholder={t('customFieldValue')} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__">{t('clearValue')}</SelectItem>
                            {effectiveValue && !fieldOptions.includes(effectiveValue) && (
                              <SelectItem value={effectiveValue}>{effectiveValue}</SelectItem>
                            )}
                            {fieldOptions.map((option) => (
                              <SelectItem key={option} value={option}>
                                {option}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : field.field_type === 'multiselect' ? (
                        <div id={`custom-field-${field.id}`} role="group" aria-label={field.name} className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                          {fieldOptions.length === 0 && selectedValues.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t('noCustomFieldValues')}</p>
                          ) : (
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              {selectedValues.filter((option) => !fieldOptions.includes(option)).map((option) => (
                                <label key={`orphan-${option}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-destructive transition hover:bg-slate-50 dark:hover:bg-slate-800">
                                  <Checkbox
                                    checked={true}
                                    disabled={!canWrite}
                                    onCheckedChange={(checked) => handleCustomFieldMultiSelectToggle(field, option, checked === true)}
                                  />
                                  <span>{option}</span>
                                </label>
                              ))}
                              {fieldOptions.map((option) => {
                                const isChecked = selectedValues.includes(option);
                                return (
                                  <label key={option} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition hover:bg-slate-50 dark:hover:bg-slate-800">
                                    <Checkbox
                                      checked={isChecked}
                                      disabled={!canWrite}
                                      onCheckedChange={(checked) => handleCustomFieldMultiSelectToggle(field, option, checked === true)}
                                    />
                                    <span>{option}</span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ) : field.field_type === 'date' ? (
                        <DateField
                          id={`custom-field-${field.id}`}
                          value={(effectiveValue || '').slice(0, 10)}
                          disabled={!canWrite}
                          required={field.is_required}
                          min={typeof field.validation_rules?.min_date === 'string' ? field.validation_rules.min_date.slice(0, 10) : undefined}
                          max={typeof field.validation_rules?.max_date === 'string' ? field.validation_rules.max_date.slice(0, 10) : undefined}
                          onChange={(value) => handleCustomFieldChange(field.id, value)}
                        />
                      ) : (
                        <Input
                          id={`custom-field-${field.id}`}
                          type={field.field_type === 'number' ? 'number' : 'text'}
                          step={field.field_type === 'number' ? (field.validation_rules?.integer_only ? '1' : 'any') : undefined}
                          min={field.field_type === 'number' && typeof field.validation_rules?.min_value === 'number' ? field.validation_rules.min_value : undefined}
                          max={field.field_type === 'number' && typeof field.validation_rules?.max_value === 'number' ? field.validation_rules.max_value : undefined}
                          value={effectiveValue || ''}
                          disabled={!canWrite}
                          aria-invalid={!!fieldError}
                          aria-describedby={fieldError ? `custom-field-${field.id}-error` : undefined}
                          onChange={(event) => handleCustomFieldChange(field.id, event.target.value)}
                          placeholder={t('enterCustomFieldValue')}
                          className="bg-white dark:bg-slate-900"
                        />
                      )}

                      {fieldError && (
                        <p id={`custom-field-${field.id}-error`} role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{fieldError}</p>
                      )}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}

          <div>
            <div className="flex items-center justify-between">
              <Label htmlFor="steps">{t('testSteps')}</Label>
              <div className="flex items-center space-x-2 rtl:space-x-reverse">
                <span className="text-sm text-gray-600">{t('simple')}</span>
                <button
                  type="button"
                  onClick={() => handleMultistepToggle(!formData.is_multistep)}
                  className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                    formData.is_multistep ? 'bg-blue-600' : 'bg-gray-200'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      isRTL
                        ? formData.is_multistep
                          ? '-translate-x-6'
                          : '-translate-x-1'
                        : formData.is_multistep
                          ? 'translate-x-6'
                          : 'translate-x-1'
                    }`}
                  />
                </button>
                <span className="text-sm text-gray-600">{t('multistep')}</span>
              </div>
            </div>
            {!formData.is_multistep ? (
              <ContentEditor
                value={formData.steps}
                onChange={(value) => handleInputChange('steps', value)}
                placeholder={t('stepOneTwoThree')}
                format="markdown"
                minHeight="180px"
                className="mt-1"
              />
            ) : (
              <div className="space-y-4 mt-2">
                {testSteps.map((step) => (
                  <div key={step.step_number} className="border rounded-lg p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="font-medium">{t('stepNumber', { number: step.step_number })}</h4>
                      {testSteps.length > 1 && canWrite && (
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
                        <Label>{t('expectedResult')}</Label>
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
                {canWrite && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleAddStep}
                  className="w-full"
                >
                  <Plus className={`h-4 w-4 ${isRTL ? 'ml-2 mr-0' : 'mr-2'}`} />
                  {t('addStep')}
                </Button>
                )}
              </div>
            )}
          </div>

          {!formData.is_multistep && (
            <div>
              <Label htmlFor="expected_result">{t('expectedResult')}</Label>
              <ContentEditor
                value={formData.expected_result}
                onChange={(value) => handleInputChange('expected_result', value)}
                placeholder={t('describeExpectedOutcome')}
                format="markdown"
                minHeight="150px"
                className="mt-1"
              />
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4">
            <Button type="button" variant="outline" onClick={requestNavigateBack}>
              {t('cancel')}
            </Button>
            {canWrite && (
            <Button
              onClick={handleSave}
              disabled={saving || customFieldsLoading || !!customFieldsError || formData.title.trim().length === 0 || formData.test_suite_id === null}
            >
              {saving ? (
                <>
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                  {t('saving')}
                </>
              ) : (
                <>
                  <Save className={`h-4 w-4 ${isRTL ? 'ml-2 mr-0' : 'mr-2'}`} />
                  {t('saveChanges')}
                </>
              )}
            </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <AlertDialog open={showDiscardDialog} onOpenChange={setShowDiscardDialog}>
        <AlertDialogContent isRTL={isRTL}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('unsavedChangesTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('unsavedChangesModalMessage')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('keepEditingModal')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                pristineSnapshot.current = null;
                setShowDiscardDialog(false);
                navigateBack();
              }}
              className="bg-red-600 hover:bg-red-700"
            >
              {t('discardChanges')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={aiDialogOpen} onOpenChange={setAiDialogOpen}>
        <DialogContent isRTL={isRTL} className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-indigo-600" />
              {t('aiAssistantResult')}
            </DialogTitle>
            <DialogDescription>{t('aiAssistantResultDesc')}</DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-4 overflow-y-auto py-2 text-sm">
            {aiAssistantResult?.warnings?.map((warning: string, index: number) => (
              <div key={index} className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{warning}</span>
              </div>
            ))}
            {(aiAssistantResult?.expected_result || (Array.isArray(aiAssistantResult?.step_expected_results) && aiAssistantResult.step_expected_results.length > 0)) && (
              <div className="space-y-2">
                {Array.isArray(aiAssistantResult?.step_expected_results) && aiAssistantResult.step_expected_results.length > 0 ? (
                  <div className="space-y-2">
                    <h3 className="font-medium">{t('aiExpectedResultPerStep')}</h3>
                    <p className="text-xs text-muted-foreground">{t('aiExpectedResultPerStepHint')}</p>
                    {aiAssistantResult.step_expected_results.map((item: any, index: number) => (
                      <div key={index} className="rounded-md border p-3 dark:border-slate-800">
                        <p className="font-medium">#{item.step_number}</p>
                        <p className="mt-1 text-muted-foreground">{item.expected_result}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <PreviewBlock title={t('expectedResult')} value={aiAssistantResult.expected_result} />
                )}
                <Button type="button" size="sm" onClick={applyAIExpectedResult}>
                  <Check className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                  {t('aiApplyExpectedResult')}
                </Button>
              </div>
            )}
            {aiAssistantResult?.gherkin && (
              <div className="space-y-2">
                <PreviewBlock title={t('gherkinSyntax')} value={aiAssistantResult.gherkin} />
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" onClick={applyAIGherkin}>
                    <Check className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                    {t('aiApplyGherkin')}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={convertGherkinToSteps}>
                    <ListChecks className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                    {t('aiConvertGherkinToSteps')}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t('aiGherkinApplyHint')}</p>
              </div>
            )}
            {Array.isArray(aiAssistantResult?.steps) && aiAssistantResult.steps.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">{t('testSteps')}</h3>
                  <div className="flex items-center gap-2">
                    <div className="inline-flex overflow-hidden rounded-md border dark:border-slate-700">
                      {(['replace', 'append'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setAiStepMode(mode)}
                          className={`px-2.5 py-1 text-xs transition ${aiStepMode === mode ? 'bg-indigo-600 text-white' : 'bg-transparent text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
                        >
                          {mode === 'replace' ? t('aiApplyModeReplace') : t('aiApplyModeAppend')}
                        </button>
                      ))}
                    </div>
                    <Button type="button" size="sm" onClick={applyAISteps} disabled={aiSelectedSteps.size === 0}>
                      <Check className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                      {t('aiApplySteps')}
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">{t('aiStepsSelected', { selected: aiSelectedSteps.size, total: aiAssistantResult.steps.length })}</p>
                {aiAssistantResult.steps.map((step: any, index: number) => {
                  const selected = aiSelectedSteps.has(index);
                  return (
                    <label
                      key={index}
                      className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition dark:border-slate-800 ${selected ? 'border-indigo-300 bg-indigo-50/40 dark:border-indigo-800 dark:bg-indigo-950/20' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => toggleSelectedStep(index)}
                        className="mt-1 h-4 w-4 accent-indigo-600"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium">{index + 1}. {step.action}</span>
                        <span className="mt-1 block text-muted-foreground">{step.expected_result}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            {Array.isArray(aiAssistantResult?.drafts) && aiAssistantResult.drafts.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">{t('generatedDrafts')}</h3>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={createAllDrafts}
                    disabled={creatingDrafts || aiAssistantResult.drafts.every((_: any, index: number) => !!createdDraftInfo[index])}
                  >
                    {creatingAllDrafts ? <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} /> : <CopyPlus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />}
                    {t('aiCreateAll')}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t('aiDraftsCreateHint')}</p>
                {aiAssistantResult.drafts.map((draft: any, index: number) => {
                  const createdInfo = createdDraftInfo[index];
                  const created = !!createdInfo;
                  const stepCount = Array.isArray(draft.test_steps) ? draft.test_steps.length : 0;
                  return (
                    <div key={index} className="rounded-md border p-3 dark:border-slate-800">
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          value={draftTitleOverrides[index] ?? draft.title ?? ''}
                          onChange={(event) => setDraftTitleOverrides((prev) => ({ ...prev, [index]: event.target.value }))}
                          disabled={created || creatingDrafts}
                          maxLength={CASE_TEXT_LIMIT}
                          className="h-8 max-w-md flex-1 text-sm font-medium"
                        />
                        {typeof draft.confidence === 'number' && <Badge variant="outline">{t('aiConfidence', { confidence: Math.round(draft.confidence * 100) })}</Badge>}
                        {stepCount > 0 && <Badge variant="secondary">{t('aiStepCount', { count: stepCount })}</Badge>}
                      </div>
                      {draft.description && <p className="mt-1 text-muted-foreground">{draft.description}</p>}
                      <div className="mt-2 flex flex-wrap items-center gap-3">
                        <Button
                          type="button"
                          size="sm"
                          variant={created ? 'outline' : 'default'}
                          disabled={created || creatingDrafts}
                          onClick={() => createDraftAsTestCase(draft, index)}
                        >
                          {creatingDraftIndex === index ? (
                            <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />
                          ) : created ? (
                            <Check className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                          ) : (
                            <CopyPlus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                          )}
                          {created ? t('aiDraftCreated') : t('aiCreateAsNewTestCase')}
                        </Button>
                        {created && currentProjectId && (
                          <a
                            href={`/projects/${currentProjectId}/test-cases/${createdInfo.project_seq ?? createdInfo.id}/edit`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-sm text-indigo-600 hover:underline dark:text-indigo-400"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            {t('open')}
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {!aiAssistantResult?.expected_result && !aiAssistantResult?.gherkin && (!Array.isArray(aiAssistantResult?.steps) || aiAssistantResult.steps.length === 0) && (!Array.isArray(aiAssistantResult?.drafts) || aiAssistantResult.drafts.length === 0) && (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                {t('aiNoDraftContent')}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAiDialogOpen(false)}>{t('close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PreviewBlock({ title, value }: { title: string; value: string }) {
  return (
    <div className="space-y-2">
      <h3 className="font-medium">{title}</h3>
      <pre className="whitespace-pre-wrap rounded-md border bg-slate-50 p-3 text-sm dark:border-slate-800 dark:bg-slate-950">{value}</pre>
    </div>
  );
}
