import { Project, TestSuite, TestCase, TestRun, TestResult, User, TestRunStatistics, CustomFieldDefinition, CustomFieldValue, TestCaseWithCustomFields, JiraIntegration, JiraIssue, Notification, AuditTrail, AuditTrailList, AuditTrailFilters, ActivitySummary, EntityHistory, Requirement, RequirementCreate, RequirementUpdate, RequirementCoverageList, RequirementVersion, RequirementComment, RequirementFolder, Milestone, MilestoneCreate, MilestoneUpdate, MilestoneStats, SharedStep, SharedStepCreate, SharedStepUpdate, DocSpace, DocSpaceCreate, DocFolder, Doc, DocListItem, DocCreate, DocUpdate, DocVersion, DocRequirementLink, DocConvertRequest, DocConvertPreview, DocConvertResult, DocConvertEnhanceRequest, DocConvertEnhanceResult, DocShareInfo, DocShareScope, DocShareGrantCreate, DocShareAuditEntry, DocPublicView, DocStats, DocStatsOverview, DocRelatedLink, DocSuggestion, DocFacets, DocListPage, DocFeedback, DocFeedbackSummary, DocFeedbackType, DocDuplicateCandidate, DocMergeResult, DocImpactRequest, DocImpactAnalysis, ReleaseNotesGenerateRequest, ReleaseNotesPreview, ReleaseNote, ReleaseNoteListItem, ReleaseNoteCreate, ReleaseNoteUpdate, ReleaseNoteStatus } from "@/types";
import { api, resolveProjectSeq, seqAPI, getApiErrorMessage } from "./client";

// Normalized, project-scoped test-case tags.
export const tagsAPI = {
  getAll: async (projectId: number) => {
    const response = await api.get(`/tags?project_id=${projectId}`);
    return response.data;
  },
  create: async (tag: { project_id: number; name: string; color?: string; description?: string }) => {
    const response = await api.post('/tags', tag);
    return response.data;
  },
  update: async (id: number, tag: { name?: string; color?: string; description?: string; is_active?: boolean }) => {
    const response = await api.put(`/tags/${id}`, tag);
    return response.data;
  },
  remove: async (id: number) => {
    const response = await api.delete(`/tags/${id}`);
    return response.data;
  },
  merge: async (id: number, targetId: number) => {
    const response = await api.post(`/tags/${id}/merge`, { target_id: targetId });
    return response.data;
  },
};

export const testCasesAPI = {
  getAll: async (projectId?: number, testSuiteId?: number, sectionId?: number, sortBy = 'id', sortOrder = 'asc', skip = 0, limit = 100, signal?: AbortSignal) => {
    const params = new URLSearchParams({ skip: skip.toString(), limit: limit.toString(), sort_by: sortBy, sort_order: sortOrder });
    if (projectId) params.append('project_id', projectId.toString());
    if (testSuiteId) params.append('test_suite_id', testSuiteId.toString());
    if (sectionId) params.append('section_id', sectionId.toString());
    const response = await api.get<TestCase[]>(`/test-cases?${params}`, { signal });
    return response.data;
  },
  /**
   * Every test case in a project, not just the API's first page. Callers that
   * present a complete catalogue (e.g. picking cases to add to a run) must use
   * this — `getAll` stops at `limit` and would silently hide the rest.
   */
  getAllPages: async (
    projectId: number,
    options: {
      testSuiteId?: number;
      sectionId?: number;
      pageSize?: number;
      maxPages?: number;
      sortBy?: string;
      sortOrder?: string;
      signal?: AbortSignal;
    } = {},
  ) => {
    const pageSize = Math.min(Math.max(options.pageSize ?? 500, 1), 500); // backend caps at 500
    const maxPages = options.maxPages ?? 40; // hard stop so a paging bug can't loop forever
    const all = new Map<number, TestCase>();
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      const page = await testCasesAPI.getAll(
        projectId, options.testSuiteId, options.sectionId, options.sortBy, options.sortOrder,
        pageIndex * pageSize, pageSize, options.signal,
      );
      const previousSize = all.size;
      page.forEach((testCase) => all.set(testCase.id, testCase));
      if (page.length < pageSize) break;
      if (all.size === previousSize) throw new Error('Test case pagination did not advance');
    }
    return Array.from(all.values());
  },
  getById: async (id: number, options: { includeLinkedRequirements?: boolean; signal?: AbortSignal } = {}) => {
    const params = new URLSearchParams();
    if (options.includeLinkedRequirements !== undefined) {
      params.append('include_linked_requirements', String(options.includeLinkedRequirements));
    }
    const query = params.toString();
    const response = await api.get(`/test-cases/${id}${query ? `?${query}` : ''}`, { signal: options.signal });
    return response.data;
  },
  create: async (testCase: any) => {
    const response = await api.post('/test-cases', testCase);
    return response.data;
  },
  update: async (id: number, testCase: any) => {
    const response = await api.put(`/test-cases/${id}`, testCase);
    return response.data;
  },
  reorder: async (projectId: number, testCaseId: number, targetId: number, after: boolean): Promise<void> => {
    await api.post(`/projects/${projectId}/test-cases/reorder`, {
      test_case_id: testCaseId,
      target_id: targetId,
      after,
    });
  },
  delete: async (id: number, expectedSuiteId?: number) => {
    const response = await api.delete(`/test-cases/${id}`, { params: { expected_test_suite_id: expectedSuiteId } });
    return response.data;
  },
  getCount: async (projectId?: number, testSuiteId?: number, sectionId?: number) => {
    const params = new URLSearchParams();
    if (projectId) params.append('project_id', projectId.toString());
    if (testSuiteId) params.append('test_suite_id', testSuiteId.toString());
    if (sectionId) params.append('section_id', sectionId.toString());
    const response = await api.get(`/test-cases/count?${params}`);
    return response.data;
  },
  getSteps: async (id: number) => {
    const response = await api.get(`/test-cases/${id}/steps`);
    return response.data;
  },
  getExecutionHistory: async (id: number, limit: number = 50, signal?: AbortSignal) => {
    const response = await api.get(`/test-cases/${id}/execution-history?limit=${limit}`, { signal });
    return response.data;
  },
  createWithSteps: async (testCaseId: number, steps: any[]) => {
    const stepsWithTestCaseId = steps.map(step => ({
      ...step,
      test_case_id: testCaseId
    }));
    const response = await api.post(`/test-cases/${testCaseId}/steps`, stepsWithTestCaseId);
    return response.data;
  },
  assist: async (
    testCaseId: number,
    payload: {
      action: 'suggest_steps' | 'improve_expected_result' | 'add_negative_cases' | 'convert_to_gherkin' | 'split_broad_case';
      instructions?: string;
    }
  ) => {
    const response = await api.post(`/test-cases/${testCaseId}/ai/assist`, payload);
    return response.data;
  },
  assistDraft: async (payload: any) => {
    const response = await api.post('/test-cases/ai/assist', payload);
    return response.data;
  },
};


// Test Runs API
export interface TestRunFilters {
  search?: string;
  status?: string;
  priority?: string;
  assigned_to?: number;
  test_plan_id?: number;
  milestone_id?: number;
  environment_id?: number;
}

export const testRunsAPI = {
  getAll: async (projectId?: number, skip = 0, limit = 100, filters: TestRunFilters = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams({ skip: skip.toString(), limit: limit.toString() });
    if (projectId) params.append('project_id', projectId.toString());
    if (filters.search?.trim()) params.append('search', filters.search.trim());
    if (filters.status && filters.status !== 'all') params.append('status', filters.status);
    if (filters.priority && filters.priority !== 'all') params.append('priority', filters.priority);
    if (filters.assigned_to) params.append('assigned_to', filters.assigned_to.toString());
    if (filters.test_plan_id) params.append('test_plan_id', filters.test_plan_id.toString());
    if (filters.milestone_id) params.append('milestone_id', filters.milestone_id.toString());
    if (filters.environment_id) params.append('environment_id', filters.environment_id.toString());
    const response = await api.get(`/test-runs?${params}`, { signal });
    return response.data;
  },
  getAllPages: async (projectId: number, filters: TestRunFilters, signal?: AbortSignal): Promise<TestRun[]> => {
    const pageSize = 500;
    const runs = new Map<number, TestRun>();
    for (let skip = 0; ; skip += pageSize) {
      const page: TestRun[] = await testRunsAPI.getAll(projectId, skip, pageSize, filters, signal);
      const previousSize = runs.size;
      page.forEach((run) => runs.set(run.id, run));
      if (page.length < pageSize) return Array.from(runs.values());
      if (runs.size === previousSize) throw new Error('Test run pagination did not advance');
    }
  },
  getById: async (id: number) => {
    const response = await api.get(`/test-runs/${id}`);
    return response.data;
  },
  getBySeq: async (projectId: number, seq: number) => {
    const id = await resolveProjectSeq(projectId, 'test-runs', seq);
    const response = await api.get(`/test-runs/${id}`);
    return response.data;
  },
  create: async (testRun: any) => {
    const response = await api.post('/test-runs', testRun);
    return response.data;
  },
  update: async (id: number, testRun: any) => {
    const response = await api.put(`/test-runs/${id}`, testRun);
    return response.data;
  },
  assign: async (id: number, assignedTo?: number | null) => {
    const response = await api.put(`/test-runs/${id}/assign`, { assigned_to: assignedTo ?? null });
    return response.data;
  },
  delete: async (id: number) => {
    const response = await api.delete(`/test-runs/${id}`);
    return response.data;
  },
  resetTime: async (id: number) => {
    const response = await api.put(`/test-runs/${id}/reset-time`);
    return response.data;
  },
  getDefectCoverage: async (id: number) => {
    const response = await api.get(`/test-runs/${id}/defect-coverage`);
    return response.data;
  },
  getFlakiness: async (id: number) => {
    const response = await api.get(`/test-runs/${id}/flakiness`);
    return response.data;
  },
  getEnvironment: async (id: number) => {
    const response = await api.get(`/test-runs/${id}/environment`);
    return response.data;
  },
  importResults: async (
    id: number,
    file: File,
    options: {
      format?: 'junit' | 'ctrf';
      autoCreate?: boolean;
      /** Roll back and fail (422 with the summary in the error detail) on any unmatched/skipped record. */
      strict?: boolean;
      buildId?: string;
      commitSha?: string;
    } = {},
  ) => {
    const formData = new FormData();
    formData.append('file', file);
    if (options.format) formData.append('format', options.format);
    if (options.autoCreate) formData.append('auto_create', 'true');
    if (options.strict) formData.append('strict', 'true');
    if (options.buildId?.trim()) formData.append('build_id', options.buildId.trim());
    if (options.commitSha?.trim()) formData.append('commit_sha', options.commitSha.trim());
    const response = await api.post(`/test-runs/${id}/import-results`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data;
  },
};

// Environment Matrix Runs API — same case selection executed across N environments
export const matrixRunsAPI = {
  getAll: async (projectId: number, skip = 0, limit = 100, search?: string) => {
    const params = new URLSearchParams({
      project_id: projectId.toString(),
      skip: skip.toString(),
      limit: limit.toString(),
    });
    if (search?.trim()) params.append('search', search.trim());
    const response = await api.get(`/matrix-runs?${params}`);
    return response.data;
  },
  getById: async (id: number) => {
    const response = await api.get(`/matrix-runs/${id}`);
    return response.data;
  },
  getBySeq: async (projectId: number, seq: number) => {
    const id = await resolveProjectSeq(projectId, 'matrix-runs', seq);
    const response = await api.get(`/matrix-runs/${id}`);
    return response.data;
  },
  create: async (matrixRun: {
    project_id: number;
    name: string;
    description?: string;
    environment_ids: number[];
    test_case_ids: number[];
    test_plan_id?: number;
    milestone_id?: number;
    assigned_to?: number;
    priority?: string;
    estimated_duration?: number;
  }) => {
    const response = await api.post('/matrix-runs', matrixRun);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await api.delete(`/matrix-runs/${id}`);
    return response.data;
  },
};

// Test Execution Settings API
export const executionSettingsAPI = {
  get: async (projectId?: number) => {
    const params = new URLSearchParams();
    if (projectId) params.append('project_id', projectId.toString());
    const query = params.toString();
    const response = await api.get(`/test-execution-settings${query ? `?${query}` : ''}`);
    return response.data;
  },
};

// Test Results API
export const testResultsAPI = {
  getAll: async (testRunId?: number, testCaseId?: number, skip = 0, limit = 100, signal?: AbortSignal) => {
    const params = new URLSearchParams({ skip: skip.toString(), limit: limit.toString() });
    if (testRunId) params.append('test_run_id', testRunId.toString());
    if (testCaseId) params.append('test_case_id', testCaseId.toString());
    const response = await api.get(`/test-results?${params}`, { signal });
    return response.data;
  },
  /**
   * Every result for a run (or case), not just the API's first page. A run can
   * hold far more than the 100-row default, and truncating it silently corrupts
   * the run's totals, pass rate and prev/next navigation.
   */
  getAllPages: async (
    testRunId?: number,
    testCaseId?: number,
    options: { pageSize?: number; maxPages?: number; signal?: AbortSignal } = {},
  ) => {
    const pageSize = Math.min(Math.max(options.pageSize ?? 500, 1), 500); // backend caps at 500
    const maxPages = options.maxPages ?? Infinity;
    const all = new Map<number, TestResult>();
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      const page: TestResult[] = await testResultsAPI.getAll(testRunId, testCaseId, pageIndex * pageSize, pageSize, options.signal);
      const previousSize = all.size;
      page.forEach((result) => all.set(result.id, result));
      if (page.length < pageSize) break;
      if (all.size === previousSize) throw new Error('Test result pagination did not advance');
    }
    return Array.from(all.values());
  },
  getById: async (id: number) => {
    const response = await api.get(`/test-results/${id}`);
    return response.data;
  },
  create: async (testResult: any) => {
    const response = await api.post('/test-results', testResult);
    return response.data;
  },
  update: async (id: number, testResult: any) => {
    const response = await api.put(`/test-results/${id}`, testResult);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await api.delete(`/test-results/${id}`);
    return response.data;
  },
  resetTime: async (id: number) => {
    const response = await api.put(`/test-results/${id}/reset-time`);
    return response.data;
  },
  pause: async (id: number) => {
    const response = await api.put(`/test-results/${id}/pause`);
    return response.data;
  },
  resume: async (id: number) => {
    const response = await api.put(`/test-results/${id}/resume`);
    return response.data;
  },
  addTime: async (id: number, hours: number) => {
    const response = await api.put(`/test-results/${id}/add-time`, { hours });
    return response.data;
  },
  // Per-step pass/fail outcomes for a result
  getStepResults: async (id: number) => {
    const response = await api.get(`/test-results/${id}/step-results`);
    return response.data;
  },
  saveStepResults: async (id: number, stepResults: Array<{
    step_number: number;
    step_name: string;
    step_status: string;
    step_duration?: number;
    error_message?: string | null;
  }>) => {
    const response = await api.put(`/test-results/${id}/step-results`, stepResults);
    return response.data;
  },
  // Defect links for a specific execution result
  getDefectLinks: async (id: number) => {
    const response = await api.get(`/test-results/${id}/defect-links`);
    return response.data;
  },
  linkDefect: async (id: number, payload: {
    defect_id?: number;
    link_type?: string;
    new_defect?: any;
    failing_step?: {
      step_id?: number;
      step_number?: number;
      status?: string;
      actual_result?: string;
      notes?: string;
    };
  }) => {
    const response = await api.post(`/test-results/${id}/defect-links`, payload);
    return response.data;
  },
  unlinkDefect: async (id: number, linkId: number) => {
    const response = await api.delete(`/test-results/${id}/defect-links/${linkId}`);
    return response.data;
  },
  updateDefectLinkSnapshot: async (id: number, linkId: number, payload: {
    failing_step?: {
      step_id?: number;
      step_number?: number;
      status?: string;
      actual_result?: string;
      notes?: string;
    };
    clear_failing_step?: boolean;
  }) => {
    const response = await api.put(`/test-results/${id}/defect-links/${linkId}/snapshot`, payload);
    return response.data;
  },
};
