import { useQuery } from '@tanstack/react-query';
import { testCasesAPI } from '@/lib/api';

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
    enabled: projectId != null,
  });
}
