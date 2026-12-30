import { useEffect, useMemo, useState } from 'react';
import { isAxiosError } from 'axios';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateSuiteProjectData } from '@/hooks/queries/testSuites';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  AlertTriangle,
  CheckCircle,
  ClipboardCopy,
  Database,
  Edit,
  Eye,
  FileText,
  History,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Share2,
  Tag,
  Trash2,
  Wrench,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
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
import { TagBadge } from '@/components/TestCases/TagBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { WatchButton } from '@/components/WatchButton';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useToast } from '@/hooks/use-toast';
import { api, customFieldsAPI, datasetsAPI, getApiErrorMessage, sectionsAPI, testCasesAPI, parseCustomFieldOptions, type TestDataset, type GlobalParameter } from '@/lib/api';
import { useResolvedEntityId } from '@/hooks/useResolvedEntityId';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { entityKey, entitySeq, testCaseAutomationToken } from '@/lib/utils';
import { copyToClipboard } from '@/utils/clipboard';
import { loadProjectParameters, paramsToMap, referencedKeys, resolveParameters } from '@/utils/parameters';
import { unescapeMarkdown } from '@/utils/markdown';
import { decodeStoredText } from '@/utils/testSuites';
import { CustomFieldDefinition, CustomFieldValue, Requirement, TestCase } from '@/types';
import type { SectionTreeNode } from '@/components/SectionTree';
import { useAuthStore } from '@/stores/authStore';
import { normalizeRole, USER_ROLES } from '@/utils/roles';

type SectionCrumb = { id: number; name: string };
type CustomFieldDisplayRow = { field: CustomFieldDefinition | null; value: string; valueId?: number; fieldDefinitionId: number };
type CaseDetail = TestCase & { project_id?: number | null; dataset_id?: number | null };

function findSectionPath(nodes: SectionTreeNode[], sectionId: number): SectionCrumb[] | undefined {
  for (const node of nodes) {
    const crumb = { id: node.id, name: node.name };
    if (node.id === sectionId) return [crumb];
    const children = findSectionPath(node.subsections, sectionId);
    if (children) return [crumb, ...children];
  }
}

const SIDEBAR_VISIBLE_STORAGE_KEY = 'testCaseDetail.showSidebar';


// `unknownLabel` is supplied by callers that have the translator in scope; the
// em-dash default only applies where the value is already known to be present.
const formatStatusLabel = (status: string | null | undefined, unknownLabel = '—') => {
  if (!status) return unknownLabel;
  return status.replace(/[-_]/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
};


export function TestCaseDetail() {
  const queryClient = useQueryClient();
  const { t, isRTL } = useTranslation();
  const { formatDateTime: fmtDateTime } = useDateFormat();
  const formatDateTime = (value?: string | null) =>
    value
      ? fmtDateTime(value, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) || 'N/A'
      : 'N/A';
  const { toast } = useToast();
  const { id, projectId } = useParams<{ id: string; projectId?: string }>();
  // The URL carries the per-project sequence; resolve it to the global test-case id.
  const { id: resolvedTcId, loading: tcIdLoading, error: resolutionError, retry } = useResolvedEntityId(projectId, 'test-cases', id);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const role = normalizeRole(useAuthStore((state) => state.user?.role));
  const canViewRevisions = role === USER_ROLES.ADMIN || role === USER_ROLES.MANAGER;
  const navigate = useNavigate();
  const [testCase, setTestCase] = useState<CaseDetail | null>(null);
  const [dataset, setDataset] = useState<TestDataset | null>(null);
  const [globalParams, setGlobalParams] = useState<GlobalParameter[]>([]);
  const testSuite = testCase?.test_suite;
  const [section, setSection] = useState<{ name: string; path: SectionCrumb[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [revisions, setRevisions] = useState<any[]>([]);
  const [revisionsLoading, setRevisionsLoading] = useState(false);
  const [revisionsFailed, setRevisionsFailed] = useState(false);
  const [testRunHistory, setTestRunHistory] = useState<any[]>([]);
  const [executionHistoryStatus, setExecutionHistoryStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [showLinkedRequirements, setShowLinkedRequirements] = useState(true);
  const [linkedRequirements, setLinkedRequirements] = useState<Requirement[]>([]);
  const [linkedRequirementsLoading, setLinkedRequirementsLoading] = useState(false);
  const [customFields, setCustomFields] = useState<CustomFieldDefinition[]>([]);
  const [customFieldsLoading, setCustomFieldsLoading] = useState(false);
  const [customFieldsError, setCustomFieldsError] = useState(false);
  const [isValidatingProject, setIsValidatingProject] = useState(false);
  // Set when the URL number resolves to a case that lives in another project
  // (a stale bookmark, or a link that carried a global id across projects).
  const [wrongProject, setWrongProject] = useState(false);
  const [showSidebar, setShowSidebar] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const stored = window.localStorage.getItem(SIDEBAR_VISIBLE_STORAGE_KEY);
      return stored === null ? true : stored !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(SIDEBAR_VISIBLE_STORAGE_KEY, showSidebar ? 'true' : 'false');
    } catch {
      // localStorage may be unavailable (private mode, quota); ignore.
    }
  }, [showSidebar]);

  const parseIsMultistep = (rawValue: unknown): boolean => {
    if (typeof rawValue === 'boolean') return rawValue;
    if (typeof rawValue === 'string') return rawValue.toLowerCase() === 'true';
    return Boolean(rawValue);
  };

  const isMultistepCase = useMemo(() => {
    if (!testCase) return false;
    return parseIsMultistep((testCase as any).is_multistep);
  }, [testCase]);

  const effectiveProjectId = projectId || testSuite?.project_id?.toString() || testCase?.project_id?.toString();
  const permissions = useProjectPermissions(effectiveProjectId ? Number(effectiveProjectId) : null);
  const canWrite = testCase?.can_edit ?? permissions.canWrite;
  const canDelete = testCase?.can_delete ?? permissions.canDelete;
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const casePath = testCase && (
    effectiveProjectId && testCase.project_seq
      ? `/projects/${effectiveProjectId}/test-cases/${testCase.project_seq}`
      : `/test-cases/${testCase.id}`
  );

  const navigateBack = () => {
    if (effectiveProjectId) {
      navigate(`/projects/${effectiveProjectId}/test-cases`);
      return;
    }
    navigate('/projects');
  };

  const resetDetailState = () => {
    setTestCase(null);
    setSection(null);
    setRevisions([]);
    setRevisionsFailed(false);
    setTestRunHistory([]);
    setLinkedRequirements([]);
    setCustomFields([]);
    setCustomFieldsError(false);
  };

  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();

    const fetchTestCase = async () => {
      if (tcIdLoading) return;  // wait for the seq -> id resolution
      setLoading(true);
      setIsValidatingProject(true);
      setWrongProject(false);
      setLoadError(null);
      setIsDeleteDialogOpen(false);
      resetDetailState();
      setExecutionHistoryStatus('loading');

      const testCaseId = resolvedTcId;
      if (!testCaseId || Number.isNaN(testCaseId)) {
        resetDetailState();
        setLoading(false);
        setIsValidatingProject(false);
        return;
      }

      try {
        const testCaseData: CaseDetail = await testCasesAPI.getById(testCaseId, {
          includeLinkedRequirements: true,
          signal: controller.signal,
        });
        if (!isMounted) return;

        // The seq resolver falls back to treating the URL number as a global id
        // when the project has no such sequence, so a case from another project
        // can come back here. Validate against the case's own project (and its
        // suite's, as a fallback) before rendering anything.
        const owningProjectId = testCaseData.test_suite?.project_id ?? testCaseData.project_id;
        if (projectId && Number(projectId) !== owningProjectId) {
          setWrongProject(true);
          return;
        }

        setTestCase({
          ...testCaseData,
          title: decodeStoredText(testCaseData.title),
          reference: decodeStoredText(testCaseData.reference ?? ''),
          description: decodeStoredText(testCaseData.description ?? ''),
          preconditions: decodeStoredText(testCaseData.preconditions ?? ''),
          steps: decodeStoredText(testCaseData.steps ?? ''),
          expected_result: decodeStoredText(testCaseData.expected_result ?? ''),
        });
        setLinkedRequirements(Array.isArray(testCaseData.linked_requirements) ? testCaseData.linked_requirements : []);

        const projectForCustomFields = owningProjectId;
        if (projectForCustomFields && !Number.isNaN(projectForCustomFields)) {
          setCustomFieldsLoading(true);
          customFieldsAPI.getDefinitions(projectForCustomFields, 'test_case', controller.signal)
            .then((fields) => {
              if (isMounted) setCustomFields(Array.isArray(fields) ? fields : []);
            })
            .catch((customFieldError) => {
              if (isMounted) {
                console.error('Failed to fetch custom field definitions:', customFieldError);
                setCustomFieldsError(true);
              }
            })
            .finally(() => {
              if (isMounted) setCustomFieldsLoading(false);
            });
        } else {
          setCustomFields([]);
        }

        if (testCaseData.section) {
          const { id, name } = testCaseData.section;
          setSection({ name, path: [{ id, name }] });
        }
        const sectionId = testCaseData.section_id;
        if (sectionId && owningProjectId) {
          void sectionsAPI.getProjectSectionHierarchy(owningProjectId, controller.signal)
            .then(({ hierarchy }) => {
              if (!isMounted) return;
              const suite = hierarchy.find(({ test_suite }) => test_suite.id === testCaseData.test_suite_id);
              const path = suite && findSectionPath(suite.sections, sectionId);
              if (path) setSection({ name: path.map((crumb) => crumb.name).join(' > '), path });
            })
            .catch((error: unknown) => {
              if (isMounted) console.error('Failed to load section breadcrumb:', error);
            });
        }

        setRevisionsLoading(canViewRevisions);
        if (canViewRevisions) {
          void api.get(`/test-cases/${testCaseId}/revisions`, { signal: controller.signal })
            .then(({ data }) => {
              if (isMounted) setRevisions(Array.isArray(data) ? data : []);
            })
            .catch((error: unknown) => {
              if (!isMounted) return;
              console.error('Failed to fetch revisions:', error);
              setRevisionsFailed(true);
            })
            .finally(() => {
              if (isMounted) setRevisionsLoading(false);
            });
        }

        void testCasesAPI.getExecutionHistory(testCaseId, 50, controller.signal)
          .then((historyData) => {
            if (!isMounted) return;
            setTestRunHistory(Array.isArray(historyData) ? historyData : []);
            setExecutionHistoryStatus('ready');
          })
          .catch((error: unknown) => {
            if (!isMounted) return;
            console.error('Failed to fetch execution history:', error);
            setExecutionHistoryStatus('error');
          });
      } catch (error) {
        if (isMounted) {
          console.error('Failed to fetch test case:', error);
          setLoadError(error);
        }
      } finally {
        if (isMounted) {
          setLoading(false);
          setIsValidatingProject(false);
        }
      }
    };

    void fetchTestCase();

    return () => {
      isMounted = false;
      controller.abort();
    };
    // resetDetailState only closes over setters (stable), so it doesn't belong in deps.

  }, [id, projectId, resolvedTcId, tcIdLoading, canViewRevisions, attempt]);

  // Load the attached dataset (if any) for read-only display.
  const attachedDatasetId = testCase?.dataset_id;
  useEffect(() => {
    if (!attachedDatasetId) {
      setDataset(null);
      return;
    }
    let cancelled = false;
    datasetsAPI
      .get(attachedDatasetId)
      .then((ds) => { if (!cancelled) setDataset(ds); })
      .catch(() => { if (!cancelled) setDataset(null); });
    return () => { cancelled = true; };
  }, [attachedDatasetId]);

  // Load the project's global parameters so we can show which ones this case
  // references via ${name} and what they resolve to.
  useEffect(() => {
    const numericProjectId = Number(effectiveProjectId);
    if (!Number.isFinite(numericProjectId)) {
      setGlobalParams([]);
      return;
    }
    let cancelled = false;
    loadProjectParameters(numericProjectId)
      .then((rows) => { if (!cancelled) setGlobalParams(rows); })
      .catch(() => { if (!cancelled) setGlobalParams([]); });
    return () => { cancelled = true; };
  }, [effectiveProjectId]);

  // The dataset payload is user-authored; treat its collections as optional so a
  // partially-saved row can't blow up the whole detail view.
  const datasetParameters = useMemo(
    () => (Array.isArray(dataset?.parameters) ? dataset.parameters : []),
    [dataset],
  );
  const datasetRows = useMemo(
    () => (Array.isArray(dataset?.rows) ? dataset.rows : []),
    [dataset],
  );

  const displaySteps = useMemo(() => {
    const parseLegacyText = (text: string | undefined | null) =>
      (parseCodeFence(text || '')?.code ?? (text || ''))
        .split('\n')
        .map((step) => step.trim())
        .filter(Boolean)
        .map((step, index) => ({
          step_number: index + 1,
          action: step.replace(/^(\d+[.)]|[-*])\s*/, ''),
          // Only attach the test case's overall expected_result on the FINAL parsed
          // step (or on the only step) so it isn't repeated misleadingly under each row.
          expected_result: '',
          step_type: 'manual',
        }));

    if (isMultistepCase) {
      if (testCase?.test_steps?.length) {
        return [...testCase.test_steps].sort((left, right) => left.step_number - right.step_number);
      }
      return parseLegacyText(testCase?.steps);
    }

    const parsed = parseLegacyText(testCase?.steps);
    if (parsed.length > 0) {
      parsed[parsed.length - 1].expected_result = testCase?.expected_result || '';
    }
    return parsed;
  }, [isMultistepCase, testCase]);

  // Global parameters actually referenced by this case's text, paired with the
  // value they resolve to during a run.
  const referencedParams = useMemo(() => {
    if (globalParams.length === 0) return [];
    const text = [
      testCase?.preconditions,
      testCase?.steps,
      testCase?.expected_result,
      ...displaySteps.flatMap((s) => [s.action, s.expected_result]),
    ].filter(Boolean).join('\n');
    const keys = new Set(referencedKeys(text));
    return globalParams.filter((p) => keys.has(p.name));
  }, [globalParams, testCase, displaySteps]);

  // Resolve ${name} placeholders to their global-parameter values for display.
  // Unescape markdown backslash escapes (`\_`) too: this reading view prints plain text.
  const globalMap = useMemo(() => paramsToMap(globalParams), [globalParams]);
  const resolve = (text: string | null | undefined): string =>
    unescapeMarkdown(resolveParameters(text, globalMap));

  const latestExecution = testRunHistory[0];
  const uniqueRunCount = new Set(
    testRunHistory.map((item) => item.test_run_id).filter((value) => value != null)
  ).size;
  const uniqueExecutors = useMemo(() => {
    const ids = new Set<string>();
    for (const item of testRunHistory) {
      const explicitId = item.executed_by_id ?? null;
      if (explicitId != null) {
        ids.add(`id:${explicitId}`);
        continue;
      }
      const fallback = item.executed_by_email || item.executed_by || item.executed_by_full_name;
      if (fallback) ids.add(`name:${fallback}`);
    }
    return ids.size;
  }, [testRunHistory]);

  const tags = testCase?.tags ?? [];
  const hasReference = Boolean(testCase?.reference?.trim());

  const customFieldRows = useMemo<CustomFieldDisplayRow[]>(() => {
    const savedValues = ((testCase as any)?.custom_field_values || []) as CustomFieldValue[];
    const valuesByFieldId = new Map(savedValues.map((value) => [value.field_definition_id, value]));
    const definitionsById = new Map(customFields.map((field) => [field.id, field]));

    const rows = customFields.map((field) => ({
      field,
      value: valuesByFieldId.get(field.id)?.value || '',
      valueId: valuesByFieldId.get(field.id)?.id,
      fieldDefinitionId: field.id,
    }));

    savedValues.forEach((value) => {
      if (!definitionsById.has(value.field_definition_id)) {
        rows.push({
          field: null,
          value: value.value || '',
          valueId: value.id,
          fieldDefinitionId: value.field_definition_id,
        });
      }
    });

    return rows.filter((row) => row.value.trim() || row.field?.is_required || !row.field);
  }, [customFields, testCase]);

  const hasCustomFieldRows = customFieldsLoading || customFieldsError || customFieldRows.length > 0;

  const handleExecute = () => {
    if (casePath) navigate(`${casePath}/execute`);
  };

  const handleEdit = () => {
    if (casePath) navigate(`${casePath}/edit`);
  };

  const handleDelete = () => {
    if (!canDelete || isDeleting || !testCase) return;
    setIsDeleteDialogOpen(true);
  };

  const confirmDelete = async () => {
    if (!canDelete || isDeleting || !testCase) return;
    setIsDeleting(true);
    try {
      await testCasesAPI.delete(testCase.id);
      if (effectiveProjectId) void invalidateSuiteProjectData(queryClient, Number(effectiveProjectId));
      setIsDeleteDialogOpen(false);
      toast({
        title: t('success'),
        description: t('testCaseDeletedSuccessfully'),
      });
      navigateBack();
    } catch (error) {
      console.error('Failed to delete test case:', error);
      toast({
        title: t('error'),
        description: getApiErrorMessage(error, t('failedToDeleteTestCase')),
        variant: 'destructive',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleCopyAutomationToken = async () => {
    if (!testCase) return;
    const token = testCaseAutomationToken(testCase, effectiveProjectId ? Number(effectiveProjectId) : null);
    const copied = await copyToClipboard(token);
    toast(
      copied
        ? { title: t('copied'), description: t('automationKeyCopied', { token }) }
        : { title: t('error'), description: t('failedToCopyAutomationKey'), variant: 'destructive' },
    );
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast({
        title: t('copied'),
        description: t('urlCopied'),
        variant: 'success',
      });
    } catch {
      toast({
        title: t('copyLink'),
        description: window.location.href,
      });
    }
  };

  // Project-first requirement URLs carry the per-project sequence; linking by the
  // global id opens whichever requirement happens to own that number in this project.
  const getLinkedRequirementPath = (requirement: Requirement) => (
    effectiveProjectId ? `/projects/${effectiveProjectId}/requirements/${entitySeq(requirement)}` : null
  );
  const renderReferenceValue = (reference: string) => {
    const requirementsByKey = new Map(
      linkedRequirements
        .filter((requirement) => requirement.requirement_id)
        .map((requirement) => [String(requirement.requirement_id).toLowerCase(), requirement]),
    );

    if (requirementsByKey.size === 0) return reference;

    const parts = reference.split(/(\s+|[,;|/]+)/);
    return (
      <span className="wrap-break-word">
        {parts.map((part, index) => {
          const normalized = part.trim().replace(/^[()[\]{}"']+|[()[\]{}"',.]+$/g, '').toLowerCase();
          const requirement = requirementsByKey.get(normalized);
          const path = requirement ? getLinkedRequirementPath(requirement) : null;

          if (!requirement || !path) {
            return <span key={`${part}-${index}`}>{part}</span>;
          }

          return (
            <Link
              key={`${requirement.id}-${index}`}
              to={path}
              className="font-mono text-blue-600 hover:underline dark:text-blue-400"
            >
              {part}
            </Link>
          );
        })}
      </span>
    );
  };
  const openRevisionsPage = () => { if (casePath) navigate(`${casePath}/revisions`); };
  const openExecutionHistoryPage = () => { if (casePath) navigate(`${casePath}/execution-history`); };

  if (loading || tcIdLoading || isValidatingProject) {
    return (
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-6">
        <div className="h-44 animate-pulse rounded-3xl bg-slate-200 dark:bg-slate-800" />
        <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
          <div className="h-96 animate-pulse rounded-2xl bg-slate-200 dark:bg-slate-800" />
          <div className="h-96 animate-pulse rounded-2xl bg-slate-200 dark:bg-slate-800" />
        </div>
      </div>
    );
  }

  const failure = resolutionError ?? loadError;
  if (failure && !(isAxiosError(failure) && failure.response?.status === 404)) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center px-4" dir={isRTL ? 'rtl' : 'ltr'}>
        <Card className="max-w-lg text-center">
          <CardHeader><CardTitle>{t('failedToLoadTestCase')}</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" onClick={navigateBack}>{t('backToTestCases')}</Button>
            <Button onClick={() => resolutionError ? retry() : setAttempt(previous => previous + 1)}>{t('retry')}</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!testCase) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center px-4">
        <Card className="max-w-lg text-center">
          <CardHeader>
            <CardTitle>{wrongProject ? t('testCaseWrongProject') : t('testCaseNotFound')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {wrongProject ? t('testCaseWrongProjectDesc') : t('testCaseNotFoundDesc')}
            </p>
            <Button onClick={navigateBack}>{t('backToTestCases')}</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const testCaseIdLabel = entityKey('TC', testCase);

  return (
    <div className="min-h-screen bg-linear-to-b from-slate-50 via-white to-white px-4 py-6 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900" dir={isRTL ? 'rtl' : 'ltr'}>
      <div className="mx-auto max-w-7xl space-y-6">
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 bg-[radial-gradient(circle_at_top_left,rgba(59,130,246,0.18),transparent_34%),linear-gradient(135deg,rgba(15,23,42,0.04),transparent)] p-6 dark:border-slate-800 dark:bg-[radial-gradient(circle_at_top_left,rgba(59,130,246,0.18),transparent_34%),linear-gradient(135deg,rgba(255,255,255,0.04),transparent)]">
            <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
              <div className="space-y-4">
                <Button variant="ghost" onClick={navigateBack} className="-mx-3 h-9 text-slate-600 dark:text-slate-300">
                  {isRTL ? <ArrowRight className="ml-2 h-4 w-4" /> : <ArrowLeft className="mr-2 h-4 w-4" />}
                  {t('backToTestCases')}
                </Button>
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="rounded-full border-slate-300 bg-white/80 px-3 py-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950/80">
                      {testCaseIdLabel}
                    </Badge>
                    <Badge className={`${getStatusBadge(testCase.status)} rounded-full px-3 py-1 text-xs font-semibold`}>
                      {formatStatusLabel(testCase.status, t('unknown'))}
                    </Badge>
                    <Badge className={`${getPriorityBadge(testCase.priority)} rounded-full px-3 py-1 text-xs font-semibold`}>
                      {formatStatusLabel(testCase.priority, t('unknown'))}
                    </Badge>
                  </div>
                  <h1 className="max-w-4xl text-3xl font-semibold tracking-tight text-slate-950 dark:text-white lg:text-4xl">
                    {testCase.title}
                  </h1>
                  <p className="max-w-3xl text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {testCase.description ? unescapeMarkdown(testCase.description) : t('noDescription')}
                  </p>
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:min-w-[380px] lg:grid-cols-1">
                {canWrite && (
                  <Button onClick={handleExecute} className="h-10 justify-center bg-blue-600 hover:bg-blue-700">
                    <Play className={`${isRTL ? 'ml-2' : 'mr-2'} h-4 w-4`} />
                    {t('execute')}
                  </Button>
                )}
                {canWrite && (
                  <Button variant="outline" onClick={handleEdit} className="h-10 justify-center">
                    <Edit className={`${isRTL ? 'ml-2' : 'mr-2'} h-4 w-4`} />
                    {t('edit')}
                  </Button>
                )}
                {canDelete && (
                  <Button
                    variant="outline"
                    onClick={handleDelete}
                    className="h-10 justify-center text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/30"
                  >
                    <Trash2 className={`${isRTL ? 'ml-2' : 'mr-2'} h-4 w-4`} />
                    {t('delete')}
                  </Button>
                )}
                <Button variant="outline" onClick={handleShare} className="h-10 justify-center">
                  <Share2 className={`${isRTL ? 'ml-2' : 'mr-2'} h-4 w-4`} />
                  {t('copyLink')}
                </Button>
                <Button variant="outline" onClick={() => void handleCopyAutomationToken()} className="h-10 justify-center">
                  <ClipboardCopy className={`${isRTL ? 'ml-2' : 'mr-2'} h-4 w-4`} />
                  {t('copyAutomationKey')}
                </Button>
                <WatchButton entityType="test_case" entityId={testCase.id} />
                <Button
                  variant="outline"
                  onClick={() => setShowSidebar((prev) => !prev)}
                  className="h-10 justify-center"
                  aria-pressed={showSidebar}
                  title={showSidebar ? t('hideSidebar') : t('showSidebar')}
                >
                  {showSidebar ? (
                    <PanelRightClose className={`${isRTL ? 'ml-2' : 'mr-2'} h-4 w-4`} />
                  ) : (
                    <PanelRightOpen className={`${isRTL ? 'ml-2' : 'mr-2'} h-4 w-4`} />
                  )}
                  {showSidebar ? t('hideSidebar') : t('showSidebar')}
                </Button>
              </div>
            </div>
          </div>

          <div className="grid gap-px bg-slate-200 dark:bg-slate-800 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard label={t('stepCount')} value={displaySteps.length.toString()} />
            <MetricCard label={t('totalRuns')} value={executionHistoryStatus === 'ready' ? uniqueRunCount.toString() : '—'} />
            <MetricCard label={t('latestResult')} value={executionHistoryStatus !== 'ready' ? '—' : latestExecution ? formatStatusLabel(latestExecution.status, t('unknown')) : t('neverExecuted')} />
            <MetricCard label={t('revisionCount')} value={canViewRevisions && !revisionsLoading && !revisionsFailed ? revisions.length.toString() : '—'} />
          </div>
        </div>

        <div className={`grid gap-6 ${showSidebar ? 'lg:grid-cols-[minmax(0,1fr)_380px]' : 'lg:grid-cols-1'}`}>
          <div className="space-y-6">
            <Card className="border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                  <span className="rounded-lg bg-amber-100 p-1.5 dark:bg-amber-900/30">
                    <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-300" />
                  </span>
                  {t('preconditions')}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                  <p className="whitespace-pre-wrap wrap-break-word text-[15px] leading-7 text-slate-700 dark:text-slate-300">
                    {testCase.preconditions ? resolve(testCase.preconditions) : t('noPreconditions')}
                  </p>
                </div>
              </CardContent>
            </Card>

            {dataset && (
              <Card className="border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
                <CardHeader className="pb-3">
                  <CardTitle className="flex flex-wrap items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                    <span className="rounded-lg bg-emerald-100 p-1.5 dark:bg-emerald-900/30">
                      <Database className="h-4 w-4 text-emerald-600 dark:text-emerald-300" />
                    </span>
                    {t('testDataSet')}: {dataset.name}
                    <Badge className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {t('datasetRowCount', { count: String(datasetRows.length) })}
                    </Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0 space-y-2">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('datasetUsageHint', { params: datasetParameters.map((p) => `\${${p}}`).join(', ') })}
                  </p>
                  <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-950/60">
                          <th className="px-3 py-2 text-start font-medium text-slate-500">#</th>
                          {datasetParameters.map((p) => (
                            <th key={p} className="px-3 py-2 text-start font-mono text-xs text-slate-700 dark:text-slate-300">{p}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {datasetRows.map((row, i) => (
                          <tr key={i} className="border-t border-slate-200 dark:border-slate-800">
                            <td className="px-3 py-2 text-slate-400">{i + 1}</td>
                            {datasetParameters.map((p) => (
                              <td key={p} className="px-3 py-2 text-slate-700 dark:text-slate-300">{row[p] ?? ''}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            )}

            {referencedParams.length > 0 && (
              <Card className="border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
                <CardHeader className="pb-3">
                  <CardTitle className="flex flex-wrap items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                    <span className="rounded-lg bg-amber-100 p-1.5 dark:bg-amber-900/30">
                      <Wrench className="h-4 w-4 text-amber-600 dark:text-amber-300" />
                    </span>
                    {t('globalParameters')}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0 space-y-2">
                  <p className="text-xs text-slate-500 dark:text-slate-400">{t('globalParamsReferencedHint')}</p>
                  <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-950/60">
                          <th className="px-3 py-2 text-start font-mono text-xs text-slate-700 dark:text-slate-300">{t('name')}</th>
                          <th className="px-3 py-2 text-start text-xs text-slate-500">{t('value')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {referencedParams.map((p) => (
                          <tr key={p.id} className="border-t border-slate-200 dark:border-slate-800">
                            <td className="px-3 py-2 font-mono text-xs text-slate-700 dark:text-slate-300">{`\${${p.name}}`}</td>
                            <td className="px-3 py-2 text-slate-700 dark:text-slate-300">
                              {p.is_encrypted ? <span className="text-slate-400">••••••</span> : p.value}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            )}

            <Card className="border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <CardHeader className="pb-3">
                <CardTitle className="flex flex-wrap items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                  <span className="rounded-lg bg-blue-100 p-1.5 dark:bg-blue-900/30">
                    <FileText className="h-4 w-4 text-blue-600 dark:text-blue-300" />
                  </span>
                  {t('testSteps')}
                  {isMultistepCase && (
                    <Badge className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {t('multistep')}
                    </Badge>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                {isMultistepCase ? (
                  displaySteps.length > 0 ? (
                    <div className="space-y-4">
                      {displaySteps.map((step) => (
                        <div key={step.step_number} className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                          <div className="mb-3 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2">
                              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-blue-100 text-xs font-bold text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">
                                {step.step_number}
                              </span>
                              {step.step_type && (
                                <Badge variant="secondary" className="rounded-full px-2 py-0.5 text-xs">
                                  {step.step_type}
                                </Badge>
                              )}
                            </div>
                          </div>
                          <div className="space-y-3">
                            <div>
                              <h5 className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-300">{t('action')}</h5>
                              <p className="whitespace-pre-wrap wrap-break-word text-sm leading-7 text-slate-600 dark:text-slate-300">
                                {step.action ? resolve(step.action) : t('noStepsDefined')}
                              </p>
                            </div>
                            <div>
                              <h5 className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-300">{t('expectedResult')}</h5>
                              <p className="whitespace-pre-wrap wrap-break-word text-sm leading-7 text-slate-600 dark:text-slate-300">
                                {step.expected_result ? resolve(step.expected_result) : t('noExpectedResults')}
                              </p>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/80 p-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/60">
                      <FileText className="mx-auto mb-2 h-10 w-10 text-slate-400" />
                      <p>{t('noMultistepData')}</p>
                    </div>
                  )
                ) : testCase.steps ? (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                    <StepsTextContent value={resolve(testCase.steps)} />
                  </div>
                ) : (
                  <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/80 p-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/60">
                    <FileText className="mx-auto mb-2 h-10 w-10 text-slate-400" />
                    <p>{t('noStepsDefined')}</p>
                  </div>
                )}
              </CardContent>
            </Card>

            {!isMultistepCase && (
              <Card className="border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                    <span className="rounded-lg bg-emerald-100 p-1.5 dark:bg-emerald-900/30">
                      <CheckCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-300" />
                    </span>
                    {t('expectedResults')}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0">
                  {testCase.expected_result ? (
                    <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                      <p className="whitespace-pre-wrap wrap-break-word text-sm leading-7 text-slate-700 dark:text-slate-300">
                        {resolve(testCase.expected_result)}
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/80 p-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/60">
                      <CheckCircle className="mx-auto mb-2 h-10 w-10 text-slate-400" />
                      <p>{t('noExpectedResults')}</p>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

          </div>

          {showSidebar && (
          <aside className="space-y-6">
            <Card className="border-slate-200 shadow-xs dark:border-slate-800">
              <CardHeader>
                <CardTitle className="text-base">{t('properties')}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <PropertyRow label={t('testType')} value={formatStatusLabel(testCase.test_type, t('unknown'))} />
                <PropertyRow
                  label={t('section')}
                  value={section?.path?.length ? (
                    <span className="flex flex-wrap justify-end gap-1">
                      {section.path.map((crumb, index) => (
                        <span key={crumb.id} className="inline-flex items-center gap-1">
                          {index > 0 && <span className="text-slate-400">/</span>}
                          {effectiveProjectId ? (
                            <Link
                              to={`/projects/${effectiveProjectId}/sections/${crumb.id}`}
                              className="text-blue-600 hover:underline dark:text-blue-400"
                            >
                              {crumb.name}
                            </Link>
                          ) : (
                            <span>{crumb.name}</span>
                          )}
                        </span>
                      ))}
                    </span>
                  ) : t('noSection')}
                />
                <PropertyRow label={t('testSuite')} value={testSuite?.name ? decodeStoredText(testSuite.name) : `${t('suite')} ${testCase.test_suite_id}`} />
                {hasReference && (
                  <PropertyRow
                    label={t('reference')}
                    value={renderReferenceValue(testCase.reference as string)}
                  />
                )}
                <PropertyRow label={t('createdBy')} value={testCase.creator?.full_name || testCase.creator?.username || t('unknown')} />
                <PropertyRow label={t('created')} value={formatDateTime(testCase.created_at)} />
                <PropertyRow label={t('updated')} value={formatDateTime(testCase.updated_at)} />
              </CardContent>
            </Card>

            <Card className="border-slate-200 shadow-xs dark:border-slate-800">
              <CardHeader>
                <div className="flex items-center justify-between gap-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <FileText className="h-4 w-4 text-violet-600" />
                    {t('linkedRequirements')}
                  </CardTitle>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-500">{t('showLinkedRequirements')}</span>
                    <Switch
                      checked={showLinkedRequirements}
                      onCheckedChange={setShowLinkedRequirements}
                      aria-label={t('showLinkedRequirements')}
                    />
                  </div>
                </div>
              </CardHeader>
              {showLinkedRequirements && (
                <CardContent>
                  {linkedRequirementsLoading ? (
                    <div className="space-y-2">
                      <div className="h-16 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
                      <div className="h-16 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
                    </div>
                  ) : linkedRequirements.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-500 dark:border-slate-700">
                      {t('noLinkedRequirementsForTestCase')}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {linkedRequirements.map((requirement) => {
                        const requirementPath = getLinkedRequirementPath(requirement);
                        return (
                          <div key={requirement.id} className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                            <div className="mb-2 flex flex-wrap items-center gap-2">
                              <Badge variant="outline">{requirement.requirement_id}</Badge>
                              <Badge>{requirement.priority}</Badge>
                              <Badge variant="secondary">{requirement.status}</Badge>
                            </div>
                            <h3 className="wrap-break-word text-sm font-semibold text-slate-950 dark:text-white">
                              {requirementPath ? (
                                <Link to={requirementPath} className="text-blue-600 hover:underline dark:text-blue-400">
                                  {requirement.title}
                                </Link>
                              ) : requirement.title}
                            </h3>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              )}
            </Card>

            {tags.length > 0 && (
              <Card className="border-slate-200 shadow-xs dark:border-slate-800">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Tag className="h-4 w-4 text-slate-500" />
                    {t('tags')}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap gap-2">
                    {tags.map((tag) => <TagBadge key={tag.id} tag={tag} />)}
                  </div>
                </CardContent>
              </Card>
            )}

            {hasCustomFieldRows && (
              <Card className="border-slate-200 shadow-xs dark:border-slate-800">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Tag className="h-4 w-4 text-blue-600" />
                    {t('customFields')}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {customFieldsLoading ? (
                    <p className="text-sm text-slate-500">{t('loadingCustomFields')}</p>
                  ) : customFieldsError ? (
                    <div className="space-y-3">
                      <p className="text-sm text-destructive" role="alert">{t('failedToLoadCustomFields')}</p>
                      {customFieldRows.length > 0 && (
                        <div className="space-y-3">
                          {customFieldRows.map((row) => (
                            <CustomFieldValueRow
                              key={`${row.fieldDefinitionId}-${row.valueId || 'definition'}`}
                              row={row}
                              notSetLabel={t('notSet')}
                              trueLabel={t('true')}
                              falseLabel={t('false')}
                              requiredLabel={t('requiredBadge')}
                              invalidLabel={t('customFieldInvalidValue')}
                              formatDateValue={formatDateTime}
                              fallbackNameLabel={t('customFieldFallbackName', { id: row.fieldDefinitionId })}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {customFieldRows.map((row) => (
                        <CustomFieldValueRow
                          key={`${row.fieldDefinitionId}-${row.valueId || 'definition'}`}
                          row={row}
                          notSetLabel={t('notSet')}
                          trueLabel={t('true')}
                          falseLabel={t('false')}
                          requiredLabel={t('requiredBadge')}
                          invalidLabel={t('customFieldInvalidValue')}
                          formatDateValue={formatDateTime}
                          fallbackNameLabel={t('customFieldFallbackName', { id: row.fieldDefinitionId })}
                        />
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            <Card className="border-slate-200 shadow-xs dark:border-slate-800">
              <CardHeader>
                <div className="flex items-center justify-between gap-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Play className="h-4 w-4 text-blue-600" />
                    {t('executionCoverage')}
                  </CardTitle>
                  {testRunHistory.length > 0 && (
                    <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={openExecutionHistoryPage}>
                      {t('viewAll')}
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {executionHistoryStatus === 'ready' && <div className="grid grid-cols-3 gap-2 text-center">
                  <MiniStat label={t('totalRuns')} value={uniqueRunCount.toString()} />
                  <MiniStat label={t('totalExecutions')} value={testRunHistory.length.toString()} />
                  <MiniStat label={t('uniqueExecutors')} value={uniqueExecutors.toString()} />
                </div>}
                {executionHistoryStatus === 'loading' ? (
                  <p role="status" className="text-sm text-slate-500">{t('loading')}</p>
                ) : executionHistoryStatus === 'error' ? (
                  <p role="alert" className="text-sm text-destructive">{t('failedToLoadExecutionHistory')}</p>
                ) : testRunHistory.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-sm text-slate-500 dark:border-slate-700">
                    {t('noExecutionHistory')}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {testRunHistory.slice(0, 6).map((result) => {
                      const resultProjectId = result.project_id || effectiveProjectId;
                      const linkTarget = resultProjectId && result.test_run_project_seq != null && testCase.project_seq != null
                        ? `/projects/${resultProjectId}/test-runs/${result.test_run_project_seq}/test-cases/${testCase.project_seq}`
                        : null;
                      const rowClassName = 'block rounded-2xl border border-slate-200 p-3 transition hover:border-blue-300 hover:bg-blue-50/50 dark:border-slate-800 dark:hover:border-blue-800 dark:hover:bg-blue-950/20';
                      const rowContents = (
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                              {result.test_run_name || `${t('testRun')} #${result.test_run_id ?? '?'}`}
                            </p>
                            <p className="mt-1 text-xs text-slate-500">
                              {result.executed_by_full_name || result.executed_by || t('unknown')} • {formatDateTime(result.executed_at || result.created_at)}
                            </p>
                          </div>
                          <Badge className={getStatusBadgeClass(result.status)}>{formatStatusLabel(result.status, t('unknown'))}</Badge>
                        </div>
                      );
                      return linkTarget ? (
                        <Link key={result.id} to={linkTarget} className={rowClassName}>
                          {rowContents}
                        </Link>
                      ) : (
                        <div key={result.id} className={rowClassName.replace('hover:border-blue-300 hover:bg-blue-50/50 dark:hover:border-blue-800 dark:hover:bg-blue-950/20', '')}>
                          {rowContents}
                        </div>
                      );
                    })}
                    {testRunHistory.length > 6 && (
                      <Button variant="outline" size="sm" className="w-full" onClick={openExecutionHistoryPage}>
                        +{testRunHistory.length - 6} {t('moreExecutions')}
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

              {casePath && canViewRevisions && (revisionsLoading || revisionsFailed || revisions.length > 0) && (
              <Card id="revision-history" className="border-slate-200 shadow-xs dark:border-slate-800">
                <CardHeader className="flex flex-row items-center justify-between gap-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <History className="h-4 w-4 text-amber-600" />
                    {t('revisionHistory')}
                  </CardTitle>
                  {!revisionsLoading && revisions.length > 0 && (
                    <Button variant="ghost" size="sm" className="h-8 px-2" onClick={openRevisionsPage}>
                      <Eye className="h-4 w-4" />
                    </Button>
                  )}
                </CardHeader>
                <CardContent>
                  {revisionsLoading ? (
                    <p className="text-sm text-slate-500">{t('loadingRevisionHistory')}</p>
                  ) : revisionsFailed ? (
                    <p role="alert" className="text-sm">
                      {t('versionsLoadFailed')} <Button variant="link" onClick={openRevisionsPage}>{t('revisionHistory')}</Button>
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {revisions.slice(0, 5).map((revision) => (
                        <Link
                          key={revision.id}
                          to={`${casePath}/revisions?revision=${revision.revision_number}`}
                          className="block rounded-xl border border-slate-200 p-3 text-sm transition hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <span className="font-medium">{t('revision')} {revision.revision_number}</span>
                            <span className="text-xs text-slate-500">{formatDateTime(revision.created_at)}</span>
                          </div>
                          {revision.change_reason && <p className="mt-1 text-xs text-slate-500">{revision.change_reason}</p>}
                        </Link>
                      ))}
                    </div>
                  )}
                  {!revisionsLoading && revisions.length > 5 && (
                    <Button variant="outline" size="sm" className="mt-3 w-full" onClick={openRevisionsPage}>
                      +{revisions.length - 5} {t('moreRevisions')}
                    </Button>
                  )}
                </CardContent>
              </Card>
            )}
          </aside>
          )}
        </div>
      </div>

      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <AlertDialogContent isRTL={isRTL}>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" />
              {t('deleteTestCaseConfirmTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('deleteTestCaseConfirmDesc', { title: testCase.title })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => { event.preventDefault(); void confirmDelete(); }}
              disabled={isDeleting}
              className="bg-red-600 hover:bg-red-700"
            >
              {isDeleting ? t('deleting') : t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white p-5 dark:bg-slate-900">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">{value}</p>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950">
      <p className="text-lg font-semibold text-slate-950 dark:text-white">{value}</p>
      <p className="mt-1 text-[11px] text-slate-500">{label}</p>
    </div>
  );
}

function CustomFieldValueRow({
  row,
  notSetLabel,
  trueLabel,
  falseLabel,
  requiredLabel,
  invalidLabel,
  formatDateValue,
  fallbackNameLabel,
}: {
  row: CustomFieldDisplayRow;
  notSetLabel: string;
  trueLabel: string;
  falseLabel: string;
  requiredLabel: string;
  invalidLabel?: string;
  formatDateValue?: (value: string) => string;
  fallbackNameLabel?: string;
}) {
  const fieldType = row.field?.field_type;
  const displayName = row.field?.name || fallbackNameLabel || `Field #${row.fieldDefinitionId}`;
  const hasValue = row.value.trim().length > 0;

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/60">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="wrap-break-word text-sm font-semibold text-slate-900 dark:text-white">{displayName}</p>
          {row.field?.description && (
            <p className="mt-1 wrap-break-word text-xs leading-5 text-slate-500 dark:text-slate-400">{row.field.description}</p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-1">
          {fieldType && <Badge variant="outline" className="rounded-full text-[10px]">{formatStatusLabel(fieldType)}</Badge>}
          {row.field?.is_required && <Badge className="rounded-full bg-amber-100 text-[10px] text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">{requiredLabel}</Badge>}
        </div>
      </div>
      <CustomFieldValueDisplay field={row.field} value={row.value} notSetLabel={notSetLabel} trueLabel={trueLabel} falseLabel={falseLabel} hasValue={hasValue} invalidLabel={invalidLabel} formatDateValue={formatDateValue} />
    </div>
  );
}

function CustomFieldValueDisplay({
  field,
  value,
  notSetLabel,
  trueLabel,
  falseLabel,
  hasValue,
  invalidLabel,
  formatDateValue,
}: {
  field: CustomFieldDefinition | null;
  value: string;
  notSetLabel: string;
  trueLabel: string;
  falseLabel: string;
  hasValue: boolean;
  invalidLabel?: string;
  formatDateValue?: (value: string) => string;
}) {
  if (!hasValue) {
    return <p className="text-sm text-slate-500">{notSetLabel}</p>;
  }

  if (field?.field_type === 'boolean') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) {
      return <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">{trueLabel}</Badge>;
    }
    if (['false', '0', 'no', 'off'].includes(normalized)) {
      return <Badge className="bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">{falseLabel}</Badge>;
    }
    return <p className="wrap-break-word text-sm text-destructive">{value}{invalidLabel ? <span className="ms-2 text-xs">({invalidLabel})</span> : null}</p>;
  }

  if (field?.field_type === 'multiselect') {
    const selectedValues = Array.from(new Set(value.split(',').map((item) => item.trim()).filter(Boolean)));
    const knownOptions = parseCustomFieldOptions(field.options);
    return (
      <div className="flex flex-wrap gap-2">
        {selectedValues.map((item) => (
          <Badge key={item} variant="secondary" className={knownOptions.length > 0 && !knownOptions.includes(item) ? 'border-destructive text-destructive' : undefined}>
            {item}
          </Badge>
        ))}
      </div>
    );
  }

  if (field?.field_type === 'select') {
    const knownOptions = parseCustomFieldOptions(field.options);
    const isKnown = knownOptions.length === 0 || knownOptions.includes(value);
    return (
      <span className="inline-flex items-center gap-2">
        <Badge variant="secondary" className={isKnown ? undefined : 'border-destructive text-destructive'}>{value}</Badge>
        {!isKnown && invalidLabel && <span className="text-xs text-destructive">({invalidLabel})</span>}
      </span>
    );
  }

  if (field?.field_type === 'date' && formatDateValue) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">{formatDateValue(value)}</p>;
    }
  }

  return <p className="whitespace-pre-wrap wrap-break-word text-sm leading-6 text-slate-700 dark:text-slate-300">{value}</p>;
}

// AI-applied Gherkin is stored as a fenced code block so the markdown step
// editor preserves its line breaks. Detect that here so the detail view renders
// it as a clean monospace block instead of leaking the ``` fence markers.
const STEPS_CODE_FENCE_RE = /^```[ \t]*([\w-]*)[ \t]*\r?\n([\s\S]*?)\r?\n?```$/;

function parseCodeFence(text: string): { language: string; code: string } | null {
  const match = (text || '').trim().match(STEPS_CODE_FENCE_RE);
  return match ? { language: match[1] || '', code: match[2] } : null;
}

function StepsTextContent({ value }: { value: string }) {
  const fence = parseCodeFence(value);
  if (fence) {
    return (
      <div className="space-y-2">
        {fence.language && (
          <span className="inline-block rounded bg-slate-200 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {fence.language}
          </span>
        )}
        <pre className="overflow-x-auto whitespace-pre-wrap wrap-break-word rounded-lg bg-slate-900 p-3 font-mono text-[13px] leading-6 text-slate-100 dark:bg-slate-950">{fence.code}</pre>
      </div>
    );
  }
  return (
    <p className="whitespace-pre-wrap wrap-break-word text-sm leading-7 text-slate-700 dark:text-slate-300">{value}</p>
  );
}

function PropertyRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800">
      <span className="text-slate-500">{label}</span>
      <span className="max-w-[210px] text-end font-medium text-slate-900 dark:text-white">{value}</span>
    </div>
  );
}

function getPriorityBadge(priority: string) {
  const variants: Record<string, string> = {
    low: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    medium: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300',
    high: 'bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-300',
    critical: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300',
  };
  return variants[priority] || variants.medium;
}

function getStatusBadge(status: string | undefined | null) {
  const normalized = typeof status === 'string' ? status.toLowerCase() : '';
  const variants: Record<string, string> = {
    active: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
    ready: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
    approved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
    inactive: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    draft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    under_review: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300',
    obsolete: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300',
    archived: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300',
  };
  return variants[normalized] || variants.inactive;
}

function getStatusBadgeClass(status: string | undefined | null) {
  const normalized = typeof status === 'string' ? status.toLowerCase() : '';
  const variants: Record<string, string> = {
    pass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
    passed: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
    fail: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300',
    failed: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300',
    skip: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    skipped: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    block: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
    blocked: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
    pending: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    not_started: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  };
  return variants[normalized] || variants.pending;
}
