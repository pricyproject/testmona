import { useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useNavigate, useOutletContext, useParams, useSearchParams, useLocation } from 'react-router-dom';
import { useTranslation } from '@/hooks/useTranslation';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { AlertCircle, ArrowUpRight, BarChart3, Loader2, Share2 } from 'lucide-react';
import { ReportsData, useReportsData } from '@/hooks/useReportsData';
import { SectionNav } from '@/components/reports/SectionNav';
import { ShareExportFlow } from '@/components/reports/ShareExportFlow';
import { sectionFromPath } from '@/components/reports/reportsUtils';
import { milestonesAPI, testPlansAPI } from '@/lib/api';

type ScopedReportEntity = {
  type: 'test-plan' | 'milestone';
  id: number;
  name: string;
  href: string;
};

const parsePositiveId = (value: string | null): number | null => {
  const parsed = Number(value);
  return /^[1-9]\d*$/.test(value ?? '') && Number.isSafeInteger(parsed) ? parsed : null;
};

/**
 * Shared shell for the reports area. Owns the single `useReportsData` instance and
 * the chrome common to every section (header actions, scope banner, section nav,
 * error surface, share/export dialog), then renders the active section page through
 * an <Outlet>. Each section is its own route/page and reads the shared data context
 * via `useReportsContext()`, so the shell — and its in-flight data and open dialogs —
 * persists across tab switches while only the section page swaps.
 */
export function ReportsLayout() {
  const { projectId } = useParams<{ projectId: string }>();
  return <ProjectReports key={projectId} projectId={projectId} />;
}

function ProjectReports({ projectId }: { projectId: string | undefined }) {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { t, isRTL } = useTranslation();
  const { toast } = useToast();
  const invalidSectionToastShown = useRef(false);
  const activeSection = sectionFromPath(location.pathname);
  const numericProjectId = parsePositiveId(projectId ?? null);
  const ctx = useReportsData(numericProjectId, activeSection);
  const [shareOpen, setShareOpen] = useState(false);
  const shareTriggerRef = useRef<HTMLButtonElement>(null);
  const [scopedEntity, setScopedEntity] = useState<ScopedReportEntity | null>(null);
  const [scopeInvalid, setScopeInvalid] = useState(false);

  const { error, sectionLoading, handleGenerateAnalytics } = ctx;
  const isLoading = sectionLoading(activeSection);
  const testPlanId = parsePositiveId(searchParams.get('test_plan_id'));
  const milestoneId = parsePositiveId(searchParams.get('milestone_id'));
  const scope = useMemo(() => {
    if (testPlanId) return { type: 'test-plan' as const, id: testPlanId };
    if (milestoneId) return { type: 'milestone' as const, id: milestoneId };
    return null;
  }, [testPlanId, milestoneId]);

  useEffect(() => {
    const state = location.state as { reportsInvalidSection?: boolean } | null;
    if (state?.reportsInvalidSection && !invalidSectionToastShown.current) {
      invalidSectionToastShown.current = true;
      toast({ title: t('reports_invalidSectionToast'), description: t('reports_invalidSectionToastDesc'), variant: 'destructive' });
      navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: null });
    }
  }, [location.state, location.pathname, location.search, location.hash, navigate, toast, t]);

  useEffect(() => {
    let cancelled = false;
    setScopedEntity(null);
    setScopeInvalid(false);
    if (!scope || !numericProjectId) return;

    const loadScope = async () => {
      try {
        const entity = scope.type === 'test-plan'
          ? await testPlansAPI.getById(scope.id)
          : await milestonesAPI.getById(scope.id);
        if (cancelled) return;
        if (entity?.project_id !== numericProjectId) { setScopeInvalid(true); return; }
        const routeId = entity.project_seq ?? entity.id ?? scope.id;
        setScopedEntity({
          type: scope.type,
          id: scope.id,
          name: entity.title || entity.name || `#${scope.id}`,
          href: scope.type === 'test-plan'
            ? `/projects/${numericProjectId}/test-plans/${routeId}`
            : `/projects/${numericProjectId}/milestones/${routeId}`,
        });
      } catch {
        if (!cancelled) { setScopedEntity(null); setScopeInvalid(true); }
      }
    };

    void loadScope();
    return () => {
      cancelled = true;
    };
  }, [numericProjectId, scope]);

  return (
    <div className="space-y-6" dir={isRTL ? 'rtl' : 'ltr'}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold">{t('reportsPageTitle')}</h1>
          <p className="text-gray-600 dark:text-gray-400">{t('reportsPageSubtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button ref={shareTriggerRef} variant="outline" onClick={() => setShareOpen(true)}>
            <Share2 className="h-4 w-4 me-2" />
            {t('reports_shareExportTitle')}
          </Button>
          <Button onClick={handleGenerateAnalytics} disabled={isLoading} aria-busy={isLoading}>
            {isLoading ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <BarChart3 className="h-4 w-4 me-2" />}
            {t('reportsGenerateAnalytics')}
          </Button>
        </div>
      </div>

      {scopedEntity && scopedEntity.type === scope?.type && scopedEntity.id === scope.id && (
        <div className="flex flex-col gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-100 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t('reportsScopedToEntity', { name: scopedEntity.name })}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => navigate(scopedEntity.href)} className="shrink-0 gap-1">
            {t('viewScopedReport', { name: scopedEntity.name })}
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {testPlanId && milestoneId && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{t('reports_scopeBothIgnored')}</span>
        </div>
      )}
      {scopeInvalid && scope && !scopedEntity && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{t('reports_scopeInvalid')}</span>
        </div>
      )}

      {/* Product-level sections instead of exposing every backing report as a tab. */}
      <SectionNav ctx={ctx} />

      {/* Surface load failures instead of leaving the page silently empty */}
      {error && !isLoading && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Active section page renders here and reads `ctx` via useReportsContext(). */}
      <Outlet context={ctx} />

      <ShareExportFlow ctx={ctx} open={shareOpen} onOpenChange={setShareOpen} restoreFocus={() => shareTriggerRef.current?.focus()} />
    </div>
  );
}

// Section pages read the shared reports data context provided by the layout's <Outlet>.
export const useReportsContext = () => useOutletContext<ReportsData>();
