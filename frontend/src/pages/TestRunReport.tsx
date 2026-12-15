import { useState, useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { 
  ArrowLeft, Download, CheckCircle, XCircle, AlertTriangle,
  Clock, FileText, Ban, RefreshCw, Search
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { customFieldsAPI, projectsAPI, testRunsAPI, testResultsAPI } from '@/lib/api';
import { useResolvedEntityId } from '@/hooks/useResolvedEntityId';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { CustomFieldDefinition, TestResult } from '@/types';
import { formatDurationSeconds } from '@/utils/timeFormat';
import { testCaseScopedKey } from '@/lib/utils';
import type { TranslationKey } from '@/locales/translations';

type ReportCustomFieldValue = {
  id: number;
  name: string;
  value: string;
  rawValue: string | null;
  fieldType: string;
  isRequired: boolean;
  isMissingRequired?: boolean;
};

type NormalizedResultStatus = 'pass' | 'fail' | 'block' | 'skip' | 'not_started';

const normalizeResultStatus = (status?: string): NormalizedResultStatus => {
  const normalizedStatus = (status || '').toLowerCase().replace(/[\s-]+/g, '_');
  const statusMap: Record<string, NormalizedResultStatus> = {
    pass: 'pass',
    passed: 'pass',
    fail: 'fail',
    failed: 'fail',
    block: 'block',
    blocked: 'block',
    skip: 'skip',
    skipped: 'skip',
    pending: 'not_started',
    not_started: 'not_started',
  };

  return statusMap[normalizedStatus] || 'not_started';
};

export function TestRunReport() {
  const { projectId, testRunId } = useParams();
  return <RunReportPage key={`${projectId}/${testRunId}`} />;
}

function RunReportPage() {
  const navigate = useNavigate();
  const { projectId, testRunId } = useParams();
  // The URL carries the per-project sequence; resolve it to the global test-run id.
  const { id: runGlobalId, loading: runIdLoading, error: resolutionError, retry: retryResolution } =
    useResolvedEntityId(projectId, 'test-runs', testRunId);
  const { t, isRTL } = useTranslation();
  const { formatDateTime } = useDateFormat();
  const [testRun, setTestRun] = useState<any>(null);
  const [project, setProject] = useState<any>(null);
  const [testResults, setTestResults] = useState<any[]>([]);
  const [customFields, setCustomFields] = useState<CustomFieldDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [auxLoadFailed, setAuxLoadFailed] = useState(false);
  const [customFieldsLoadFailed, setCustomFieldsLoadFailed] = useState(false);
  const [resultsLoadFailed, setResultsLoadFailed] = useState(false);
  const [reportSearch, setReportSearch] = useState('');
  const [reportStatusFilter, setReportStatusFilter] = useState<string>('all');
  // Captured once so the printed "generated at" stamp does not drift between
  // re-renders while the user is printing.
  const [generatedAt] = useState(() => new Date());

  useEffect(() => {
    setLoading(true);
    if (runIdLoading) return;
    const numericProjectId = Number(projectId);
    if (!Number.isSafeInteger(numericProjectId) || numericProjectId <= 0 || !Number.isFinite(runGlobalId)) {
      setError(t('testRunNotFound'));
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setError(null);
    const load = async () => {
      try {
        const runData = await testRunsAPI.getById(runGlobalId);
        if (controller.signal.aborted) return;
        if (Number(runData.project_id) !== numericProjectId) {
          setError(t('testRunNotFoundInProject'));
          return;
        }
        let auxFailed = false;
        let customFieldsFailed = false;
        let resultsFailed = false;
        const [resultsData, customFieldsData, projectData] = await Promise.all([
          // A results failure degrades to an honest banner + retry instead of
          // hiding an otherwise-loaded run behind the fatal error screen.
          testResultsAPI.getAllPages(runGlobalId, undefined, { signal: controller.signal })
            .catch(() => { resultsFailed = true; return []; }),
          customFieldsAPI.getDefinitions(numericProjectId, 'test_case', controller.signal).catch(() => { customFieldsFailed = true; return []; }),
          projectsAPI.getById(numericProjectId).catch(() => { auxFailed = true; return null; }),
        ]);
        setAuxLoadFailed(auxFailed);
        setCustomFieldsLoadFailed(customFieldsFailed);
        setResultsLoadFailed(resultsFailed);
        if (controller.signal.aborted) return;
        setTestRun(runData);
        setProject(projectData);
        setTestResults(resultsData);
        setCustomFields(customFieldsData);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Failed to load report data:', err);
        setError(t('failedToLoadData'));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [projectId, runGlobalId, runIdLoading, loadAttempt, t]);

  const getExecutorName = (result: TestResult) =>
    result.executor?.full_name || result.executor?.username || result.executor?.email || t('notAvailableShort');

  const getCustomFieldName = (fieldDefinitionId: number) => {
    const field = customFields.find((customField) => customField.id === fieldDefinitionId);
    return field?.name || t('customFieldFallbackName', { id: fieldDefinitionId });
  };

  const formatReportCustomFieldValue = (field: CustomFieldDefinition | undefined, raw: string): string => {
    if (!field) return raw;
    if (field.field_type === 'boolean') {
      const normalized = raw.trim().toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(normalized)) return t('true');
      if (['false', '0', 'no', 'off'].includes(normalized)) return t('false');
      return raw;
    }
    if (field.field_type === 'date') {
      const parsed = new Date(raw);
      return Number.isNaN(parsed.getTime()) ? raw : formatDateTime(raw);
    }
    if (field.field_type === 'multiselect') {
      return Array.from(new Set(raw.split(',').map((item) => item.trim()).filter(Boolean))).join(', ');
    }
    return raw;
  };

  const getResultCustomFields = (result: any): ReportCustomFieldValue[] => {
    const values = result.test_case?.custom_field_values || [];
    const seenFieldIds = new Set<number>();
    const entries: ReportCustomFieldValue[] = values
      .filter((fieldValue: any) => fieldValue.value !== undefined && fieldValue.value !== null && String(fieldValue.value).trim() !== '')
      .flatMap((fieldValue: any) => {
        // Keep only the first stored row per field (duplicates are legacy corruption).
        if (seenFieldIds.has(fieldValue.field_definition_id)) return [];
        seenFieldIds.add(fieldValue.field_definition_id);
        const fieldDef = customFields.find((customField) => customField.id === fieldValue.field_definition_id);
        const raw = String(fieldValue.value);
        return [{
          id: fieldValue.field_definition_id,
          name: getCustomFieldName(fieldValue.field_definition_id),
          value: formatReportCustomFieldValue(fieldDef, raw),
          rawValue: raw,
          fieldType: fieldDef?.field_type || 'text',
          isRequired: fieldDef?.is_required || false,
        }];
      });
    // Surface required fields with no stored value instead of implying
    // "no custom field values" when fields are configured but unset.
    customFields.filter((field) => field.is_required && !seenFieldIds.has(field.id)).forEach((field) => {
      entries.push({
        id: field.id,
        name: field.name,
        value: t('notSet'),
        rawValue: null,
        fieldType: field.field_type,
        isRequired: true,
        isMissingRequired: true,
      });
    });
    return entries;
  };

  const getResultCustomFieldMap = (result: any): Record<string, string | number | boolean | null> => {
    const fields = getResultCustomFields(result);
    const nameCounts = fields.reduce<Record<string, number>>((acc, f) => { acc[f.name] = (acc[f.name] || 0) + 1; return acc; }, {});
    return fields.reduce<Record<string, string | number | boolean | null>>((acc, field) => {
      // Duplicate names would silently overwrite; disambiguate with the id.
      const key = nameCounts[field.name] > 1 ? `${field.name} (${field.id})` : field.name;
      if (field.rawValue === null) {
        acc[key] = null;
      } else if (field.fieldType === 'boolean') {
        acc[key] = ['true', '1', 'yes', 'on'].includes(field.rawValue.trim().toLowerCase());
      } else if (field.fieldType === 'number' && Number.isFinite(Number(field.rawValue))) {
        acc[key] = Number(field.rawValue);
      } else {
        acc[key] = field.rawValue;
      }
      return acc;
    }, {});
  };

  const getStatusLabel = (status?: string) => {
    const statusKeyMap: Record<NormalizedResultStatus, TranslationKey> = {
      pass: 'passed',
      fail: 'failed',
      block: 'blocked',
      skip: 'skipped',
      not_started: 'notStarted',
    };

    return t(statusKeyMap[normalizeResultStatus(status)]);
  };

  const getRunStatusLabel = (status?: string) => {
    const normalizedStatus = (status || '').toLowerCase().replace(/[\s-]+/g, '_');
    const statusKeyMap: Record<string, TranslationKey> = {
      pending: 'testRunStatusPending',
      running: 'testRunStatusRunning',
      in_progress: 'testRunStatusInProgress',
      completed: 'testRunStatusCompleted',
      passed: 'testRunStatusPassed',
      failed: 'testRunStatusFailed',
      skipped: 'testRunStatusSkipped',
      blocked: 'testRunStatusBlocked',
    };

    return statusKeyMap[normalizedStatus] ? t(statusKeyMap[normalizedStatus]) : (status || t('notAvailableShort'));
  };

  const getStatusBadgeVariant = (status?: string): 'default' | 'destructive' | 'secondary' | 'outline' => {
    const normalizedStatus = normalizeResultStatus(status);
    if (normalizedStatus === 'pass') return 'default';
    if (normalizedStatus === 'fail') return 'destructive';
    if (normalizedStatus === 'block') return 'outline';
    if (normalizedStatus === 'skip') return 'outline';
    return 'secondary';
  };

  // Blocked and skipped share the outline variant; tint blocked amber so the
  // two are distinguishable at a glance (print forces both to plain B/W).
  const getStatusBadgeClassName = (status?: string): string =>
    normalizeResultStatus(status) === 'block'
      ? 'border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-300 print:border print:border-gray-400 print:bg-white print:text-black'
      : 'print:border print:border-gray-400 print:bg-white print:text-black';

  const formatPriorityLabel = (priority?: string | null): string => {
    const key = String(priority || '').toLowerCase();
    return ['low', 'medium', 'high', 'critical', 'urgent'].includes(key)
      ? t(key)
      : (priority || t('notAvailableShort'));
  };

  const statusCounts = testResults.reduce<Record<NormalizedResultStatus, number>>((acc, result) => {
    const status = normalizeResultStatus(result.status);
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, { pass: 0, fail: 0, block: 0, skip: 0, not_started: 0 });

  const totalTests = testResults.length;
  const passedTests = statusCounts.pass;
  const failedTests = statusCounts.fail;
  const blockedTests = statusCounts.block;
  const skippedTests = statusCounts.skip;
  const notStartedTests = statusCounts.not_started;
  const executedTests = passedTests + failedTests + blockedTests + skippedTests;
  const passRate = executedTests > 0 ? Math.round((passedTests / executedTests) * 100) : 0;

  // Triage breakdown for blocked tests: why couldn't they run?
  const blockerReasonLabelKey: Record<string, string> = {
    environment: 'blockerReasonEnvironment',
    test_data: 'blockerReasonTestData',
    dependency: 'blockerReasonDependency',
    access: 'blockerReasonAccess',
    awaiting_fix: 'blockerReasonAwaitingFix',
    other: 'blockerReasonOther',
  };
  const blockerReasonEntries = Object.entries(
    testResults.reduce<Record<string, number>>((acc, result) => {
      if (normalizeResultStatus(result.status) !== 'block') return acc;
      const reason = result.blocker_reason || 'unspecified';
      acc[reason] = (acc[reason] || 0) + 1;
      return acc;
    }, {}),
  ).sort((a, b) => b[1] - a[1]);

  // Only count results that were actually executed when computing
  // total/average execution time, so a stale execution_time on a not_started
  // row doesn't inflate the numerator while the denominator excludes it.
  const executedResults = testResults.filter(
    (result) => result.execution_time != null && normalizeResultStatus(result.status) !== 'not_started',
  );
  const totalExecutionSeconds = executedResults.reduce(
    (total, result) => total + (Number(result.execution_time) || 0),
    0,
  );
  const executedResultsCount = executedResults.length;
  const averageExecutionSeconds = executedResultsCount > 0 ? Math.round(totalExecutionSeconds / executedResultsCount) : 0;

  // The report table was previously all-or-nothing: every result rendered,
  // with no way to find the failures in a large run. Summary cards and the
  // JSON export intentionally keep using the full, unfiltered set.
  const filteredResults = testResults.filter((result) => {
    if (reportStatusFilter !== 'all' && normalizeResultStatus(result.status) !== reportStatusFilter) return false;
    const query = reportSearch.trim().toLowerCase();
    if (!query) return true;
    const searchableFields = [
      result.test_case?.title,
      testRun ? testCaseScopedKey(result.test_case ?? { id: result.test_case_id }, testRun.project_id) : '',
      result.test_case?.section?.name,
      result.comments,
      result.actual_result,
      result.blocker_reason,
      getExecutorName(result),
      getStatusLabel(result.status),
    ];
    return searchableFields.some((field) => String(field || '').toLowerCase().includes(query));
  });

  const handleDownloadJSON = () => {
    if (!testRun) return;

    // Wall-clock duration from when the run actually started (fallback to
    // created_at) until completion. ``null`` while the run is still in
    // progress — downstream tools shouldn't see a mixed number/string field.
    const startedAtRaw = testRun.started_at || testRun.created_at;
    const startTime = startedAtRaw ? new Date(startedAtRaw).getTime() : NaN;
    const endTime = testRun.completed_at ? new Date(testRun.completed_at).getTime() : NaN;
    const wallClockSeconds = Number.isFinite(startTime) && Number.isFinite(endTime)
      ? Math.max(0, Math.round((endTime - startTime) / 1000))
      : null;

    const report = {
      testRunName: testRun.name,
      testRunId: testRun.id,
      projectId: project?.id ?? (projectId ? Number(projectId) : null),
      projectName: project?.name ?? null,
      status: testRun.status ?? null,
      createdAt: testRun.created_at ?? null,
      startedAt: testRun.started_at ?? null,
      completedAt: testRun.completed_at ?? null,
      generatedAt: new Date().toISOString(),
      summary: {
        totalTests,
        passedTests,
        failedTests,
        blockedTests,
        skippedTests,
        notStartedTests,
        passRate,
        totalExecutionTimeSeconds: totalExecutionSeconds,
        averageExecutionTimeSeconds: averageExecutionSeconds,
        wallClockSeconds,
      },
      results: testResults.map(result => ({
        testCaseId: result.test_case_id,
        // Human short key (P<project>-TC-007) alongside the global id, so
        // downstream tools can correlate with automation tokens/logs.
        testCaseKey: testCaseScopedKey(
          result.test_case ?? { id: result.test_case_id },
          testRun.project_id ?? (projectId ? Number(projectId) : null),
        ),
        testCaseTitle: result.test_case?.title ?? null,
        sectionId: result.test_case?.section_id ?? null,
        sectionName: result.test_case?.section?.name ?? null,
        priority: result.test_case?.priority ?? null,
        // Stable enum so downstream tooling can branch on status regardless
        // of the viewer's UI locale.
        status: normalizeResultStatus(result.status),
        statusLabel: getStatusLabel(result.status),
        executedById: result.executed_by ?? null,
        executedByName: result.executor ? getExecutorName(result) : null,
        executionStartedAt: result.execution_started_at ?? null,
        executedAt: result.executed_at ?? null,
        executionTimeSeconds: result.execution_time ?? null,
        customFields: getResultCustomFieldMap(result),
        blockerReason: result.blocker_reason ?? null,
        logs: result.logs ?? null,
        retestNeeded: Boolean(result.retest_needed),
        executionState: result.execution_state ?? null,
        defectLinks: (result.defect_links ?? []).map((link: any) => ({
          id: link.id,
          defectId: link.defect?.defect_id ?? link.defect_id,
          title: link.defect?.title ?? null,
          status: link.defect?.status ?? null,
          linkType: link.link_type ?? null,
        })),
        comments: result.comments ?? null,
        // Failure/stack details live here, not in comments (CI imports put a
        // generic "Imported from CI (failure)" in comments) — omitting this
        // made JSON reports unable to say why anything failed.
        actualResult: result.actual_result ?? null,
      })),
    };

    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `test-run-${testRun.project_seq ?? testRun.id}-report.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadPDF = () => {
    window.print();
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-muted-foreground">{t('loadingReport')}</div>
      </div>
    );
  }

  if (error || !testRun) {
    return (
      <div className="space-y-3 py-12 text-center" role="alert">
        <p>{error || t('testRunNotFound')}</p>
        <div className="flex justify-center gap-2">
          <Button variant="outline" onClick={() => navigate(`/projects/${projectId}/test-runs/${testRunId}`)}>
            {t('backToTestRun')}
          </Button>
          <Button onClick={() => resolutionError ? retryResolution() : setLoadAttempt((attempt) => attempt + 1)}>
            {t('retry')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 bg-slate-50 p-6 dark:bg-slate-950 print:bg-white print:p-0 print:text-black" dir={isRTL ? 'rtl' : 'ltr'}>
      {/* Header */}
      <div className="flex items-center justify-between print:hidden">
        <div className="flex items-center gap-4">
          <Button 
            variant="outline" 
            size="sm"
            onClick={() => navigate(`/projects/${projectId}/test-runs/${testRunId}`)}
          >
            <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
            {t('backToTestRun')}
          </Button>
          <div>
            <h1 className="text-2xl font-bold">{t('testRunReport')}</h1>
            <p className="text-sm text-muted-foreground">{testRun?.name}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setLoadAttempt((attempt) => attempt + 1)} title={t('refresh')}>
            <RefreshCw className="h-4 w-4 me-2" />
            {t('refresh')}
          </Button>
          <Button variant="outline" size="sm" onClick={handleDownloadJSON}>
            <Download className="h-4 w-4 me-2" />
            {t('downloadJsonReport')}
          </Button>
          <Button variant="outline" size="sm" onClick={handleDownloadPDF}>
            <FileText className="h-4 w-4 me-2" />
            {t('printPdf')}
          </Button>
        </div>
      </div>

      {/* Report Header - Print Visible */}
      <div className="hidden print:block print:border-b print:border-gray-300 print:pb-4">
        <div className="print:flex print:items-start print:justify-between print:gap-8">
          <div>
            <h1 className="text-3xl font-bold mb-2">{t('testRunReport')}</h1>
            <p className="text-lg text-gray-700">{testRun?.name}</p>
          </div>
          <div className="text-sm text-muted-foreground print:min-w-56">
            <p>{t('generatedAt')}: {formatDateTime(generatedAt)}</p>
            <p>{t('projectNameLabel')}: {project?.name || t('notAvailableShort')}</p>
            <p>{t('projectIdLabel')}: {project?.id || projectId || t('notAvailableShort')}</p>
            <p>{t('runId')}: {testRun?.id || t('notAvailableShort')}</p>
            <p>{t('statusLabel')}: {testRun?.status ? getRunStatusLabel(testRun.status) : t('notAvailableShort')}</p>
          </div>
        </div>
      </div>

{auxLoadFailed && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 print:hidden">
          {t('failedToLoadData')}
        </div>
      )}
      {customFieldsLoadFailed && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 print:hidden">
          {t('failedToLoadCustomFields')}
        </div>
      )}
      {resultsLoadFailed && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 print:hidden">
          <span>{t('failedToLoadData')}</span>
          <Button type="button" variant="outline" size="sm" className="h-7 px-2" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>{t('retry')}</Button>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-6 gap-4 print:grid-cols-3 print:gap-2">
        <Card className="print:break-inside-avoid print:rounded print:border-gray-300 print:shadow-none">
          <CardHeader className="pb-2 print:p-3 print:pb-1">
            <CardTitle className="text-sm font-medium text-muted-foreground print:text-xs print:text-gray-700">{t('totalTests')}</CardTitle>
          </CardHeader>
          <CardContent className="print:p-3 print:pt-0">
            <div className="text-2xl font-bold print:text-xl">{totalTests}</div>
          </CardContent>
        </Card>

        <Card className="print:break-inside-avoid print:rounded print:border-gray-300 print:shadow-none">
          <CardHeader className="pb-2 print:p-3 print:pb-1">
            <CardTitle className="text-sm font-medium text-muted-foreground print:text-xs print:text-gray-700">{t('passRate')}</CardTitle>
          </CardHeader>
          <CardContent className="print:p-3 print:pt-0">
            <div className="text-2xl font-bold text-green-600 print:text-xl print:text-black">{executedTests > 0 ? `${passRate}%` : t('notAvailableShort')}</div>
          </CardContent>
        </Card>

        <Card className="print:break-inside-avoid print:rounded print:border-gray-300 print:shadow-none">
          <CardHeader className="pb-2 print:p-3 print:pb-1">
            <CardTitle className="text-sm font-medium text-muted-foreground print:text-xs print:text-gray-700">{t('passed')}</CardTitle>
          </CardHeader>
          <CardContent className="print:p-3 print:pt-0">
            <div className="flex items-center gap-2">
              <CheckCircle className="h-5 w-5 text-green-600 print:hidden" />
              <div className="text-2xl font-bold print:text-xl">{passedTests}</div>
            </div>
          </CardContent>
        </Card>

        <Card className="print:break-inside-avoid print:rounded print:border-gray-300 print:shadow-none">
          <CardHeader className="pb-2 print:p-3 print:pb-1">
            <CardTitle className="text-sm font-medium text-muted-foreground print:text-xs print:text-gray-700">{t('failed')}</CardTitle>
          </CardHeader>
          <CardContent className="print:p-3 print:pt-0">
            <div className="flex items-center gap-2">
              <XCircle className="h-5 w-5 text-red-600 print:hidden" />
              <div className="text-2xl font-bold print:text-xl">{failedTests}</div>
            </div>
          </CardContent>
        </Card>

        <Card className="print:break-inside-avoid print:rounded print:border-gray-300 print:shadow-none">
          <CardHeader className="pb-2 print:p-3 print:pb-1">
            <CardTitle className="text-sm font-medium text-muted-foreground print:text-xs print:text-gray-700">{t('totalExecutionTime')}</CardTitle>
          </CardHeader>
          <CardContent className="print:p-3 print:pt-0">
            <div className="text-2xl font-bold print:text-xl">{formatDurationSeconds(totalExecutionSeconds, t)}</div>
          </CardContent>
        </Card>

        <Card className="print:break-inside-avoid print:rounded print:border-gray-300 print:shadow-none">
          <CardHeader className="pb-2 print:p-3 print:pb-1">
            <CardTitle className="text-sm font-medium text-muted-foreground print:text-xs print:text-gray-700">{t('averageCaseTime')}</CardTitle>
          </CardHeader>
          <CardContent className="print:p-3 print:pt-0">
            <div className="text-2xl font-bold print:text-xl">{executedResultsCount > 0 ? formatDurationSeconds(averageExecutionSeconds, t) : t('notAvailableShort')}</div>
          </CardContent>
        </Card>
      </div>

      {/* Test Run Details */}
      <Card className="print:break-inside-avoid print:rounded print:border-gray-300 print:shadow-none">
        <CardHeader className="print:p-3 print:pb-2">
          <CardTitle className="text-base">{t('testRunInformation')}</CardTitle>
        </CardHeader>
        <CardContent className="print:p-3 print:pt-0">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <div>
              <p className="text-muted-foreground text-xs">{t('statusLabel')}</p>
              <Badge className="mt-1 print:border print:border-gray-400 print:bg-white print:text-black">{testRun?.status ? getRunStatusLabel(testRun.status) : t('notAvailableShort')}</Badge>
            </div>
            <div>
              <p className="text-muted-foreground text-xs">{t('created')}</p>
              <p className="font-medium">{testRun?.created_at ? formatDateTime(testRun.created_at) : t('notAvailableShort')}</p>
            </div>
            <div>
              <p className="text-muted-foreground text-xs">{t('started')}</p>
              <p className="font-medium">{testRun?.started_at ? formatDateTime(testRun.started_at) : t('notAvailableShort')}</p>
            </div>
            <div>
              <p className="text-muted-foreground text-xs">{t('completedLabel')}</p>
              <p className="font-medium">{testRun?.completed_at ? formatDateTime(testRun.completed_at) : t('inProgress')}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Status Breakdown */}
      <Card className="print:break-inside-avoid print:rounded print:border-gray-300 print:shadow-none">
        <CardHeader className="print:p-3 print:pb-2">
          <CardTitle className="text-base">{t('statusBreakdown')}</CardTitle>
        </CardHeader>
        <CardContent className="print:p-3 print:pt-0">
          <div className="space-y-3 print:space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle className="h-4 w-4 text-green-600 print:hidden" />
                <span className="text-sm">{t('passed')}</span>
              </div>
              <div className="flex items-center gap-3">
                <div className="w-48 bg-gray-200 rounded-full h-2">
                  <div 
                    className="bg-green-600 h-2 rounded-full" 
                    style={{ width: `${totalTests > 0 ? (passedTests / totalTests) * 100 : 0}%` }}
                  />
                </div>
                <span className="text-sm font-medium w-12 text-end">{passedTests}</span>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <XCircle className="h-4 w-4 text-red-600 print:hidden" />
                <span className="text-sm">{t('failed')}</span>
              </div>
              <div className="flex items-center gap-3">
                <div className="w-48 bg-gray-200 rounded-full h-2">
                  <div 
                    className="bg-red-600 h-2 rounded-full" 
                    style={{ width: `${totalTests > 0 ? (failedTests / totalTests) * 100 : 0}%` }}
                  />
                </div>
                <span className="text-sm font-medium w-12 text-end">{failedTests}</span>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-yellow-600 print:hidden" />
                <span className="text-sm">{t('blocked')}</span>
              </div>
              <div className="flex items-center gap-3">
                <div className="w-48 bg-gray-200 rounded-full h-2">
                  <div 
                    className="bg-yellow-600 h-2 rounded-full" 
                    style={{ width: `${totalTests > 0 ? (blockedTests / totalTests) * 100 : 0}%` }}
                  />
                </div>
                <span className="text-sm font-medium w-12 text-end">{blockedTests}</span>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-muted-foreground print:hidden" />
                <span className="text-sm">{t('skipped')}</span>
              </div>
              <div className="flex items-center gap-3">
                <div className="w-48 bg-gray-200 rounded-full h-2">
                  <div 
                    className="bg-gray-600 h-2 rounded-full" 
                    style={{ width: `${totalTests > 0 ? (skippedTests / totalTests) * 100 : 0}%` }}
                  />
                </div>
                <span className="text-sm font-medium w-12 text-end">{skippedTests}</span>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-gray-400 print:hidden" />
                <span className="text-sm">{t('notStarted')}</span>
              </div>
              <div className="flex items-center gap-3">
                <div className="w-48 bg-gray-200 rounded-full h-2">
                  <div 
                    className="bg-gray-400 h-2 rounded-full" 
                    style={{ width: `${totalTests > 0 ? (notStartedTests / totalTests) * 100 : 0}%` }}
                  />
                </div>
                <span className="text-sm font-medium w-12 text-end">{notStartedTests}</span>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Blocker reasons — only meaningful when something was blocked */}
      {blockedTests > 0 && (
        <Card className="print:rounded-none print:border-0 print:shadow-none">
          <CardHeader className="print:p-0 print:pb-2">
            <CardTitle className="text-base">{t('blockerReasonsTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 print:p-0">
            {blockerReasonEntries.map(([reason, count]) => (
              <div key={reason} className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Ban className="h-4 w-4 text-amber-600 print:hidden" />
                  <span className="text-sm">{t(blockerReasonLabelKey[reason] || 'blockerReasonUnspecified')}</span>
                </div>
                <div className="flex items-center gap-3">
                  <div className="w-48 bg-gray-200 rounded-full h-2">
                    <div
                      className="bg-amber-500 h-2 rounded-full"
                      style={{ width: `${blockedTests > 0 ? (count / blockedTests) * 100 : 0}%` }}
                    />
                  </div>
                  <span className="text-sm font-medium w-12 text-end">{count}</span>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Test Results Table */}
      <Card className="print:rounded-none print:border-0 print:shadow-none">
        <CardHeader className="print:p-0 print:pb-2">
          <CardTitle className="text-base">{t('testResultsTitle')}</CardTitle>
          <div className="mt-3 flex flex-col gap-2 print:hidden sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground ${isRTL ? 'right-3' : 'left-3'}`} />
              <Input
                value={reportSearch}
                onChange={(event) => setReportSearch(event.target.value)}
                aria-label={t('searchTestResultsPlaceholder')}
                placeholder={t('searchTestResultsPlaceholder')}
                className={isRTL ? 'pr-9' : 'pl-9'}
              />
            </div>
            <Select value={reportStatusFilter} onValueChange={setReportStatusFilter}>
              <SelectTrigger className="sm:w-44" aria-label={t('statusLabel')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('allStatuses')}</SelectItem>
                <SelectItem value="pass">{t('passed')}</SelectItem>
                <SelectItem value="fail">{t('failed')}</SelectItem>
                <SelectItem value="block">{t('blocked')}</SelectItem>
                <SelectItem value="skip">{t('skipped')}</SelectItem>
                <SelectItem value="not_started">{t('notStarted')}</SelectItem>
              </SelectContent>
            </Select>
            {filteredResults.length !== testResults.length && (
              <span className="text-xs text-muted-foreground">
                {t('filteredResultsCount', { shown: String(filteredResults.length), total: String(testResults.length) })}
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="print:p-0">
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full text-sm print:text-[10px] print:leading-tight">
              <thead className="bg-slate-50 text-xs dark:bg-slate-900 print:bg-gray-100 print:text-[10px] print:table-header-group">
                <tr>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('testCaseLabel')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('statusLabel')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('priority')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('customFields')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('executedBy')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('executionStartedLabel')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('executedAt')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('duration')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('comments')}</th>
                  <th className="px-4 py-2 text-start print:px-2 print:py-1">{t('actualResultLabel')}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filteredResults.length === 0 && (
                  <tr><td colSpan={10} className="px-4 py-8 text-center text-muted-foreground">{resultsLoadFailed ? t('failedToLoadData') : testResults.length === 0 ? t('runHasNoTestCases') : t('noMatchingTestResults')}</td></tr>
                )}
                {filteredResults.map((result) => {
                  const resultCustomFields = getResultCustomFields(result);
                  return (
                  <tr key={result.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 print:break-inside-avoid print:hover:bg-white">
                    <td className="px-4 py-2 print:px-2 print:py-1 print:align-top">
                      <div>
                        {result.test_case?.project_seq != null && projectId && testRunId ? (
                          <Link
                            to={`/projects/${projectId}/test-runs/${testRunId}/test-cases/${result.test_case.project_seq}`}
                            className="font-medium text-blue-700 hover:underline dark:text-blue-400 print:text-black print:no-underline"
                          >
                            {result.test_case?.title || t('unknownTestCase')}
                          </Link>
                        ) : (
                          <p className="font-medium">{result.test_case?.title || t('unknownTestCase')}</p>
                        )}
                        <p className="text-xs text-muted-foreground">{testCaseScopedKey(result.test_case ?? { id: result.test_case_id }, testRun.project_id)}</p>
                      </div>
                    </td>
                    <td className="px-4 py-2 print:px-2 print:py-1 print:align-top">
                      <Badge
                        variant={getStatusBadgeVariant(result.status)}
                        className={`text-xs ${getStatusBadgeClassName(result.status)}`}
                      >
                        {getStatusLabel(result.status)}
                      </Badge>
                    </td>
                    <td className="px-4 py-2 print:px-2 print:py-1 print:align-top">
                      <Badge variant="outline" className="text-xs print:border-gray-400">
                        {formatPriorityLabel(result.test_case?.priority)}
                      </Badge>
                    </td>
                    <td className="px-4 py-2 text-xs print:px-2 print:py-1 print:align-top">
                      {resultCustomFields.length > 0 ? (
                        <div className="space-y-1">
                          {resultCustomFields.map((field) => (
                            <div key={`${result.id}-${field.id}`} className={`rounded px-2 py-1 ${field.isMissingRequired ? 'bg-destructive/10' : 'bg-muted'}`}>
                              <span className="font-medium text-foreground">{field.name}: </span>
                              <span className={field.isMissingRequired ? 'font-medium text-destructive' : 'text-muted-foreground'}>
                                {field.value}{field.isRequired ? ' *' : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-gray-400">{t('noCustomFieldValues')}</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-xs print:px-2 print:py-1 print:align-top">{getExecutorName(result)}</td>
                    <td className="px-4 py-2 text-xs print:px-2 print:py-1 print:align-top">
                      {result.execution_started_at ? formatDateTime(result.execution_started_at) : t('notAvailableShort')}
                    </td>
                    <td className="px-4 py-2 text-xs print:px-2 print:py-1 print:align-top">
                      {result.executed_at ? formatDateTime(result.executed_at) : t('notAvailableShort')}
                    </td>
                    <td className="px-4 py-2 text-xs print:px-2 print:py-1 print:align-top">{formatDurationSeconds(result.execution_time, t)}</td>
                    <td className="px-4 py-2 text-xs print:px-2 print:py-1 print:align-top">{result.comments || '-'}</td>
                    <td className="px-4 py-2 text-xs print:px-2 print:py-1 print:align-top">
                      {result.actual_result ? (
                        <span dir="auto" className="whitespace-pre-wrap break-words">{result.actual_result}</span>
                      ) : '-'}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
