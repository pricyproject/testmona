import { useQuery } from '@tanstack/react-query';
import { customFieldsAPI } from '@/lib/api';
import { isFeatureEnabled } from '@/lib/projectFeatures';
import { useProjectStore } from '@/stores/projectStore';
import type { CustomFieldDefinition } from '@/types';

const EMPTY_FIELDS: CustomFieldDefinition[] = [];

export function useTestCaseCustomFields(projectId: number | null) {
  const features = useProjectStore(state => state.selectedProject?.id === projectId
    ? state.selectedProject.features
    : state.projects.find(project => project.id === projectId)?.features);
  const enabled = !!projectId && isFeatureEnabled(features, 'custom_fields');
  const query = useQuery({
    queryKey: ['testCasesPage', 'customFields', projectId],
    queryFn: ({ signal }) => customFieldsAPI.getDefinitions(projectId!, 'test_case', signal),
    enabled,
    refetchOnMount: 'always',
  });
  return {
    enabled,
    fields: enabled && query.data ? query.data : EMPTY_FIELDS,
    isLoading: enabled && query.isPending,
    isFetching: enabled && (query.isPending || query.isFetching),
    isError: enabled && query.isError,
    refetch: query.refetch,
  };
}
