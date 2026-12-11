import { useEffect, useLayoutEffect, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useProjectStore, type Project } from '@/stores/projectStore';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FolderOpen, AlertTriangle } from 'lucide-react';
import { useTranslation } from '@/hooks/useTranslation';
import { useAuthStore } from '@/stores/authStore';
import { getApiErrorMessage, projectsAPI } from '@/lib/api';
import { parsePositiveQueryNumber } from '@/lib/urlState';

interface ProjectGuardProps {
  children: ReactNode;
}

export function ProjectGuard({ children }: ProjectGuardProps) {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId: string }>();
  const { t } = useTranslation();
  const userId = useAuthStore((state) => state.user?.id);
  const numericProjectId = parsePositiveQueryNumber(projectId);
  const listedProject = useProjectStore((state) => state.projects.find(({ id }) => id === numericProjectId));
  // Always revalidate against the server: a persisted project entry must not
  // bypass the check (access may have been revoked, or the project deleted,
  // since it was cached). The persisted entry only fills the first paint.
  const lookup = useQuery<Project>({
    queryKey: ['projectRoute', userId, numericProjectId],
    queryFn: ({ signal }) => projectsAPI.getById(numericProjectId!, signal),
    enabled: numericProjectId !== undefined,
    retry: false,
    gcTime: 0,
  });
  const project = lookup.isSuccess ? lookup.data : lookup.isError ? undefined : listedProject;

  useEffect(() => {
    if (!listedProject && lookup.error) console.error('Failed to open project:', lookup.error);
  }, [listedProject, lookup.error]);

  useLayoutEffect(() => {
    const { selectedProject, setSelectedProject } = useProjectStore.getState();
    if (project && selectedProject !== project) setSelectedProject(project);
  }, [project]);

  if (project && !lookup.isError) return <>{children}</>;

  if (numericProjectId !== undefined && !lookup.isError) {
    return (
      <div role="status" className="flex min-h-[40vh] items-center justify-center gap-2 text-muted-foreground">
        <div aria-hidden="true" className="h-8 w-8 animate-spin rounded-full border-b-2 border-blue-600" />
        {t('loadingProjects')}
      </div>
    );
  }

  const projectError = numericProjectId === undefined
    ? t('invalidProjectId')
    : getApiErrorMessage(lookup.error, t('projectGuardProjectUnavailable'));
  return (
    <div className="flex min-h-[40vh] items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardContent className="space-y-4 py-8 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-amber-100">
            <AlertTriangle className="h-8 w-8 text-amber-600" />
          </div>
          <div role="alert">
            <h2 className="mb-2 text-xl font-semibold">{t('projectGuardProjectUnavailableTitle')}</h2>
            <p className="text-muted-foreground">{projectError}</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {numericProjectId !== undefined && (
              <Button variant="outline" onClick={() => void lookup.refetch()} disabled={lookup.isFetching}>
                {t('retry')}
              </Button>
            )}
            <Button onClick={() => navigate('/projects')}>
              <FolderOpen className="me-2 h-4 w-4" />
              {t('goToProjects')}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
