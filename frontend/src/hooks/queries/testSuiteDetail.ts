import { useQuery } from '@tanstack/react-query';
import { sectionsAPI, testCasesAPI, testSuitesAPI } from '@/lib/api';

export const testSuiteDetailKeys = {
  project: (projectId: number | null) => ['testSuiteDetail', projectId] as const,
  detail: (projectId: number | null, suiteId: number | null) =>
    [...testSuiteDetailKeys.project(projectId), 'detail', suiteId] as const,
  sections: (projectId: number | null, suiteId: number | null) =>
    [...testSuiteDetailKeys.project(projectId), 'sections', suiteId] as const,
};

// Suite + its test cases. The case list pages through the whole suite (a single
// getAll call would silently stop at the API's 500-row page) and a failure here
// surfaces as a query error instead of an empty suite.
export function useTestSuiteDetail(projectId: number | null, suiteId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: testSuiteDetailKeys.detail(projectId, suiteId),
    queryFn: async ({ signal }) => {
      const suite = await testSuitesAPI.getById(suiteId!, signal);
      // A legacy global ID fallback may resolve to a suite in another project.
      if (suite.project_id !== projectId) return null;
      const testCases = await testCasesAPI.getAllPages(projectId, {
        testSuiteId: suite.id, maxPages: Infinity, signal,
      });
      return { suite, testCases };
    },
    enabled,
  });
}

export function useTestSuiteSections(projectId: number | null, suiteId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: testSuiteDetailKeys.sections(projectId, suiteId),
    queryFn: async ({ signal }) => {
      const data = await sectionsAPI.getProjectSectionHierarchy(projectId!, signal);
      const suiteEntry = data.hierarchy.find((entry) => entry.test_suite.id === suiteId);
      return suiteEntry?.sections ?? [];
    },
    enabled,
  });
}
