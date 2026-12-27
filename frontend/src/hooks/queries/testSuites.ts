import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { testSuitesAPI, testCasesAPI, sectionsAPI } from '@/lib/api';
import type { TestSuite } from '@/types';
import { suiteForDisplay, suiteText } from '@/utils/testSuites';
import type { SectionTreeNode } from '@/components/SectionTree';
import { testCasesPageKeys } from './testCasesPage';
import { testSuiteDetailKeys } from './testSuiteDetail';
import type { QueryClient } from '@tanstack/react-query';

export const testSuiteKeys = {
  list: (projectId: number | null) => ['testSuites', 'list', projectId] as const,
  selection: (projectId: number | null) => ['testSuites', 'selection', projectId] as const,
};

// The API caps a single page at 500 suites and returns no total, so page through
// until a short page comes back — otherwise a large project silently loses suites.
const SUITE_PAGE_SIZE = 500;

export function useTestSuites(projectId: number | null) {
  return useQuery({
    queryKey: testSuiteKeys.list(projectId),
    queryFn: async ({ signal }) => {
      const all = new Map<number, TestSuite>();
      for (let offset = 0; ; offset += SUITE_PAGE_SIZE) {
        const data = await testSuitesAPI.getAll(
          projectId!,
          offset,
          SUITE_PAGE_SIZE,
          signal,
        );
        const previousSize = all.size;
        data.forEach((suite) => all.set(suite.id, suiteForDisplay(suite)));
        if (data.length < SUITE_PAGE_SIZE) break;
        if (all.size === previousSize) throw new Error('Test suite pagination did not advance');
      }
      return [...all.values()];
    },
    enabled: projectId != null,
  });
}

// Test-case + section data for the "add cases to suite" dialog. Only fetched
// while the dialog is open; flattens the section hierarchy for the picker.
export function useTestSuiteSelectionData(projectId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: testSuiteKeys.selection(projectId),
    queryFn: async ({ signal }) => {
      const [testCasesData, hierarchyData] = await Promise.all([
        testCasesAPI.getAllPages(projectId!, { signal, maxPages: Infinity }),
        sectionsAPI.getProjectSectionHierarchy(projectId!, signal),
      ]);
      const sections = new Map<number, string>();
      const suiteNames = new Map<number, string>();
      const walk = (nodes: SectionTreeNode[], parentPath: string): void => {
        for (const node of nodes) {
          const path = `${parentPath} / ${node.name}`;
          sections.set(node.id, path);
          if (node.subsections?.length) walk(node.subsections, path);
        }
      };
      hierarchyData.hierarchy.forEach(({ sections, test_suite }) => {
        const name = suiteText(test_suite.name);
        suiteNames.set(test_suite.id, name);
        walk(sections, name);
      });
      return {
        testCases: testCasesData,
        sections,
        suiteNames,
      };
    },
    enabled: enabled && projectId != null,
  });
}

export function invalidateSuiteProjectData(queryClient: QueryClient, projectId: number | null) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: testSuiteKeys.list(projectId) }),
    // The creation dialog closes on success. Avoid reloading every project case on its way out.
    queryClient.invalidateQueries({ queryKey: testSuiteKeys.selection(projectId), refetchType: 'none' }),
    queryClient.invalidateQueries({ queryKey: testSuiteDetailKeys.project(projectId) }),
    queryClient.invalidateQueries({ queryKey: testCasesPageKeys.project(projectId) }),
  ]);
}

export function useCreateTestSuite(projectId: number | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: testSuitesAPI.create,
    onSuccess: () => { void invalidateSuiteProjectData(queryClient, projectId); },
  });
}

export function useDeleteTestSuite(projectId: number | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => testSuitesAPI.delete(id),
    onSuccess: (_, id) => {
      queryClient.setQueryData<TestSuite[]>(testSuiteKeys.list(projectId), (suites) =>
        suites?.filter((suite) => suite.id !== id));
      void invalidateSuiteProjectData(queryClient, projectId);
    },
  });
}

// Server-side deep copy (section tree, cases, steps, tags) inside the same project.
export function useCloneTestSuite(projectId: number | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: number; name?: string }) => testSuitesAPI.clone(id, name),
    onSuccess: () => { void invalidateSuiteProjectData(queryClient, projectId); },
  });
}
