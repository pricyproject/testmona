import { useQuery } from '@tanstack/react-query';
import { testCasesAPI } from '@/lib/api';

export const testCasesPageKeys = {
  project: (projectId: number | null) => ['testCasesPage', 'list', projectId] as const,
  list: (projectId: number | null, sortField: string, sortDirection: string) =>
    [...testCasesPageKeys.project(projectId), sortField, sortDirection] as const,
};

// Fetch the entire catalogue before applying client-side scope and filters.
export function useProjectTestCases(
  projectId: number | null,
  sortField: string,
  sortDirection: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: testCasesPageKeys.list(projectId, sortField, sortDirection),
    queryFn: ({ signal }) => testCasesAPI.getAllPages(projectId!, {
      sortBy: sortField,
      sortOrder: sortDirection,
      maxPages: Infinity,
      signal,
    }),
    enabled,
  });
}
