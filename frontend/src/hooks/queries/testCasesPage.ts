import { useQuery } from '@tanstack/react-query';
import { testCasesAPI } from '@/lib/api';
import { decodeStoredText } from '@/utils/testSuites';
import type { TestCase } from '@/types';

const displayCases = (cases: TestCase[]) => cases.map(item => ({
  ...item,
  title: decodeStoredText(item.title),
  reference: item.reference && decodeStoredText(item.reference),
}));

export const testCasesPageKeys = {
  project: (projectId: number | null) => ['testCasesPage', 'list', projectId] as const,
};

// Scope, filters and sorting all operate on the same project catalogue.
export function useProjectTestCases(
  projectId: number | null,
) {
  return useQuery({
    queryKey: testCasesPageKeys.project(projectId),
    queryFn: ({ signal }) => testCasesAPI.getAllPages(projectId!, {
      maxPages: Infinity,
      signal,
    }),
    select: displayCases,
    enabled: projectId != null,
  });
}
