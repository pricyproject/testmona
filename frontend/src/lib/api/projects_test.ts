import { Project, TestSuite, TestCase, TestRun, TestResult, User, TestRunStatistics, CustomFieldDefinition, CustomFieldValue, TestCaseWithCustomFields, JiraIntegration, JiraIssue, Notification, AuditTrail, AuditTrailList, AuditTrailFilters, ActivitySummary, EntityHistory, Requirement, RequirementCreate, RequirementUpdate, RequirementCoverageList, RequirementVersion, RequirementComment, RequirementFolder, Milestone, MilestoneCreate, MilestoneUpdate, MilestoneStats, SharedStep, SharedStepCreate, SharedStepUpdate, TestAssetDebtDetectionResult, TestAssetHealthSummary, TestDebtBulkResolveResult, TestDebtItem, TestDebtAction, TestDebtSeverity, TestDebtType, DocSpace, DocSpaceCreate, DocFolder, Doc, DocListItem, DocCreate, DocUpdate, DocVersion, DocRequirementLink, DocConvertRequest, DocConvertPreview, DocConvertResult, DocConvertEnhanceRequest, DocConvertEnhanceResult, DocShareInfo, DocShareScope, DocShareGrantCreate, DocShareAuditEntry, DocPublicView, DocStats, DocStatsOverview, DocRelatedLink, DocSuggestion, DocFacets, DocListPage, DocFeedback, DocFeedbackSummary, DocFeedbackType, DocDuplicateCandidate, DocMergeResult, DocImpactRequest, DocImpactAnalysis, ReleaseNotesGenerateRequest, ReleaseNotesPreview, ReleaseNote, ReleaseNoteListItem, ReleaseNoteCreate, ReleaseNoteUpdate, ReleaseNoteStatus } from "@/types";
import { api, resolveProjectSeq, seqAPI, getApiErrorMessage } from "./client";
import type { TestCaseSection } from "@/types";

// Projects API
type ProjectStatusFilter = 'active' | 'inactive' | 'archived';

export const projectsAPI = {
  getAll: async (
    skip = 0,
    limit = 100,
    filters: { status?: ProjectStatusFilter; includeArchived?: boolean } = {}
  ) => {
    const params = new URLSearchParams({
      skip: skip.toString(),
      limit: limit.toString(),
    });
    if (filters.status) params.append('status', filters.status);
    if (filters.includeArchived !== undefined) params.append('include_archived', String(filters.includeArchived));

    const response = await api.get(`/projects?${params}`);
    return response.data;
  },
  /**
   * Every project the user can access, paged through until the server runs out.
   * `getAll` is capped server-side, so callers that need a complete list (the
   * project switcher) would otherwise silently lose everything past the cap.
   */
  getAllPaged: async (
    filters: { status?: ProjectStatusFilter; includeArchived?: boolean } = {},
    pageSize = 100,
  ) => {
    const all: any[] = [];
    // Bounded so a server that keeps returning full pages can't spin forever.
    const MAX_PAGES = 100;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = new URLSearchParams({
        skip: (page * pageSize).toString(),
        limit: pageSize.toString(),
      });
      if (filters.status) params.append('status', filters.status);
      if (filters.includeArchived !== undefined) params.append('include_archived', String(filters.includeArchived));
      const response = await api.get(`/projects?${params}`);
      const batch = response.data;
      if (!Array.isArray(batch) || batch.length === 0) break;
      all.push(...batch);
      // Stop on the server-reported total instead of only on a short page:
      // a total that is an exact multiple of pageSize otherwise costs (and
      // used to risk duplicating) one extra round trip.
      const total = Number.parseInt(response.headers?.['x-total-count'] ?? '', 10);
      if (Number.isFinite(total) ? all.length >= total : batch.length < pageSize) break;
      if (page === MAX_PAGES - 1) {
        console.warn(`getAllPaged stopped at ${MAX_PAGES} pages (${all.length} projects); the list may be truncated.`);
      }
    }
    return all;
  },
  getById: async (id: number, signal?: AbortSignal) => {
    const response = await api.get(`/projects/${id}`, { signal });
    return response.data;
  },
  create: async (project: any) => {
    const response = await api.post('/projects', project);
    return response.data;
  },
  update: async (id: number, project: any) => {
    const response = await api.put(`/projects/${id}`, project);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await api.delete(`/projects/${id}`);
    return response.data;
  },
  clone: async (id: number, payload: { name?: string; description?: string; owner_id?: number }) => {
    const response = await api.post(`/projects/${id}/clone`, payload);
    return response.data;
  },
  getFeatures: async (id: number): Promise<{ features: Record<string, boolean>; catalog: string[] }> => {
    const response = await api.get(`/projects/${id}/features`);
    return response.data;
  },
  // The current user's projects joined with their *effective* role in each
  // (owner/assignment/global). Used to gate write controls per project, so a
  // globally read-only user elevated in a project sees the right affordances.
  getMyProjects: async (): Promise<Array<{ project: Project; role: string; assigned_at: string | null }>> => {
    const response = await api.get('/my-projects');
    return response.data;
  },
  updateFeatures: async (id: number, features: Record<string, boolean>) => {
    const response = await api.put(`/projects/${id}/features`, { features });
    return response.data;
  },
};

// Test Suites API
export const testSuitesAPI = {
  getAll: async (projectId?: number, skip = 0, limit = 100, signal?: AbortSignal) => {
    const params = new URLSearchParams({ skip: skip.toString(), limit: limit.toString() });
    if (projectId) params.append('project_id', projectId.toString());
    const response = await api.get<TestSuite[]>(`/test-suites?${params}`, { signal });
    return response.data;
  },
  getById: async (id: number, signal?: AbortSignal) => {
    const response = await api.get<TestSuite>(`/test-suites/${id}`, { signal });
    return response.data;
  },
  getBySeq: async (projectId: number, seq: number) => {
    const id = await resolveProjectSeq(projectId, 'test-suites', seq);
    const response = await api.get(`/test-suites/${id}`);
    return response.data;
  },
  create: async (testSuite: Pick<TestSuite, 'name' | 'project_id'> & Partial<Pick<TestSuite, 'description' | 'status'>> & {
    test_case_ids?: number[];
  }) => {
    const response = await api.post<TestSuite>('/test-suites', testSuite);
    return response.data;
  },
  update: async (id: number, testSuite: any) => {
    const response = await api.put<TestSuite>(`/test-suites/${id}`, testSuite);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await api.delete(`/test-suites/${id}`);
    return response.data;
  },
  // Deep copy (sections, cases, steps, tags) inside the same project.
  clone: async (id: number, name?: string) => {
    const response = await api.post<TestSuite>(`/test-suites/${id}/clone`, name ? { name } : {});
    return response.data;
  },
  createRun: async (id: number, testRun: any) => {
    const response = await api.post(`/test-suites/${id}/test-runs`, testRun);
    return response.data;
  },
};

// Sections API
export const sectionsAPI = {
  getAll: async (testSuiteId?: number, parentSectionId?: number, skip = 0, limit = 100) => {
    const params = new URLSearchParams({ skip: skip.toString(), limit: limit.toString() });
    if (testSuiteId) params.append('test_suite_id', testSuiteId.toString());
    if (parentSectionId) params.append('parent_section_id', parentSectionId.toString());
    const response = await api.get(`/test-case-sections?${params}`);
    return response.data;
  },
  getById: async (id: number) => {
    const response = await api.get(`/test-case-sections/${id}`);
    return response.data;
  },
  create: async (section: any) => {
    const response = await api.post('/test-case-sections', section);
    return response.data;
  },
  update: async (id: number, section: any) => {
    const response = await api.put(`/test-case-sections/${id}`, section);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await api.delete(`/test-case-sections/${id}`);
    return response.data;
  },
  getProjectSectionHierarchy: async (projectId: number, signal?: AbortSignal) => {
    const response = await api.get<{
      project_id: number;
      hierarchy: {
        test_suite: Pick<TestSuite, 'id' | 'project_seq' | 'name' | 'description'>;
        sections: import('@/components/SectionTree').SectionTreeNode[];
      }[];
    }>(`/projects/${projectId}/sections/hierarchy`, { signal });
    return response.data;
  },
  getByProject: async (projectId: number, skip = 0, limit = 500, signal?: AbortSignal): Promise<TestCaseSection[]> => {
    const params = new URLSearchParams({
      project_id: projectId.toString(),
      skip: skip.toString(),
      limit: limit.toString(),
    });
    const response = await api.get(`/sections/?${params}`, { signal });
    return response.data;
  },
  getSectionDetails: async (sectionId: number) => {
    const response = await api.get(`/sections/${sectionId}/details`);
    return response.data;
  },
};

export const testAssetHealthAPI = {
  getSummary: async (projectId: number): Promise<TestAssetHealthSummary> => {
    const response = await api.get(`/projects/${projectId}/test-asset-health/summary`);
    return response.data;
  },
  listDebtItems: async (
    projectId: number,
    filters: { debt_type?: TestDebtType | 'all'; severity?: TestDebtSeverity | 'all'; resolved?: 'active' | 'false_positive' | 'resolved' | 'all'; q?: string; skip?: number; limit?: number } = {},
  ): Promise<{ items: TestDebtItem[]; total: number }> => {
    const params = new URLSearchParams({
      skip: String(filters.skip ?? 0),
      limit: String(filters.limit ?? 25),
      resolved: filters.resolved || 'active',
    });
    if (filters.debt_type && filters.debt_type !== 'all') params.append('debt_type', filters.debt_type);
    if (filters.severity && filters.severity !== 'all') params.append('severity', filters.severity);
    if (filters.q?.trim()) params.append('q', filters.q.trim().slice(0, 200));
    const response = await api.get(`/projects/${projectId}/test-asset-health/debt-items?${params}`);
    const parsed = parseInt(response.headers['x-total-count'] ?? '0', 10);
    return {
      items: Array.isArray(response.data) ? response.data : [],
      total: Number.isFinite(parsed) ? parsed : 0,
    };
  },
  detect: async (projectId: number): Promise<TestAssetDebtDetectionResult> => {
    const response = await api.post(`/projects/${projectId}/test-asset-health/detect`);
    return response.data;
  },
  resolve: async (projectId: number, itemId: number): Promise<TestDebtItem> => {
    const response = await api.post(`/projects/${projectId}/test-asset-health/debt-items/${itemId}/resolve`);
    return response.data;
  },
  resolveBulk: async (projectId: number, itemIds: number[]): Promise<TestDebtBulkResolveResult> => {
    const response = await api.post(`/projects/${projectId}/test-asset-health/debt-items/bulk-resolve`, { item_ids: itemIds });
    return response.data;
  },
  markFalsePositive: async (projectId: number, itemId: number, reason?: string | null): Promise<TestDebtItem> => {
    const response = await api.post(`/projects/${projectId}/test-asset-health/debt-items/${itemId}/false-positive`, { reason: reason ?? null });
    return response.data;
  },
  unmarkFalsePositive: async (projectId: number, itemId: number): Promise<TestDebtItem> => {
    const response = await api.post(`/projects/${projectId}/test-asset-health/debt-items/${itemId}/unmark-false-positive`);
    return response.data;
  },
  reopen: async (projectId: number, itemId: number): Promise<TestDebtItem> => {
    const response = await api.post(`/projects/${projectId}/test-asset-health/debt-items/${itemId}/reopen`);
    return response.data;
  },
  bulkFalsePositive: async (projectId: number, itemIds: number[], reason?: string | null): Promise<TestDebtBulkResolveResult> => {
    const response = await api.post(`/projects/${projectId}/test-asset-health/debt-items/bulk-false-positive`, { item_ids: itemIds, reason: reason ?? null });
    return response.data;
  },
  update: async (
    projectId: number,
    itemId: number,
    payload: Partial<{ severity: TestDebtSeverity; suggested_action: TestDebtAction; details: string | null }>,
  ): Promise<TestDebtItem> => {
    const response = await api.patch(`/projects/${projectId}/test-asset-health/debt-items/${itemId}`, payload);
    return response.data;
  },
  create: async (
    projectId: number,
    payload: { test_case_id: number; debt_type: TestDebtType; severity: TestDebtSeverity; suggested_action: TestDebtAction; details?: string | null },
  ): Promise<TestDebtItem> => {
    const response = await api.post(`/projects/${projectId}/test-asset-health/debt-items`, payload);
    return response.data;
  },
};

// Requirements API
