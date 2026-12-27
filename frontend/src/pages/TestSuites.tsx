import { CreateSuiteDialog } from '@/components/CreateSuiteDialog';
import { SuitePagination } from '@/components/SuitePagination';
import { useState, useRef, useMemo, useLayoutEffect } from 'react';
import { isAxiosError } from 'axios';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SUITE_NAME_LIMIT, SUITE_STATUSES } from '@/utils/testSuites';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { AlertCircle, AlertTriangle, CalendarDays, CheckCircle2, ChevronRight, Copy, FileText, FolderOpen, Layers3, Loader2, MoreVertical, Plus, Search, TestTube, Trash2 } from 'lucide-react';
import { useTestSuites, useDeleteTestSuite, useCloneTestSuite } from '@/hooks/queries/testSuites';
import { TestSuite } from '@/types';
import { useToast } from '@/hooks/use-toast';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { getApiErrorMessage } from '@/lib/api';

const SUITES_PER_PAGE = 12;
const EMPTY_SUITES: TestSuite[] = [];

export function TestSuites() {
  const { projectId } = useParams<{ projectId?: string }>();
  const parsedProjectId = Number(projectId);
  const currentProjectId = Number.isSafeInteger(parsedProjectId) && parsedProjectId > 0 ? parsedProjectId : null;
  return <ProjectTestSuites key={projectId} currentProjectId={currentProjectId} />;
}

function ProjectTestSuites({ currentProjectId }: { currentProjectId: number | null }) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { t, isRTL } = useTranslation();
  const { formatDate } = useDateFormat();
  const isCurrentPage = useRef(false);
  useLayoutEffect(() => {
    isCurrentPage.current = true;
    return () => { isCurrentPage.current = false; };
  }, []);
  
  // Dialog states
  const [createTrigger, setCreateTrigger] = useState<HTMLButtonElement | null>(null);
  const [suiteSearchQuery, setSuiteSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<TestSuite | null>(null);

  const { canWrite, canDelete } = useProjectPermissions(currentProjectId);

  const testSuitesQuery = useTestSuites(currentProjectId);
  const testSuites = testSuitesQuery.data ?? EMPTY_SUITES;
  const isLoading = currentProjectId != null && testSuitesQuery.isLoading;

  const deleteTestSuite = useDeleteTestSuite(currentProjectId);
  const cloneTestSuite = useCloneTestSuite(currentProjectId);
  const isDeleting = deleteTestSuite.isPending;
  const isDuplicating = cloneTestSuite.isPending;

  const status = isAxiosError(testSuitesQuery.error) ? testSuitesQuery.error.response?.status : undefined;
  const error = currentProjectId == null ? t('noProjectSelected')
    : !testSuitesQuery.isError ? null
    : status === 401 ? t('authenticationRequired')
    : status === 403 ? t('permissionDeniedViewTestSuites')
    : status === 404 ? t('projectNotFound')
    : t('failedToLoadTestSuitesError');
  const showCachedSuites = !!error && !!testSuitesQuery.data && (!status || status >= 500);
  const [suitePage, setSuitePage] = useState(1);
  const resultsRef = useRef<HTMLElement>(null);
  const matchingSuites = useMemo(() => {
    const term = suiteSearchQuery.trim().toLowerCase();
    return term ? testSuites.filter((suite) => suite.name.toLowerCase().includes(term) ||
      suite.description?.toLowerCase().includes(term) || String(suite.project_seq ?? suite.id) === term) : testSuites;
  }, [testSuites, suiteSearchQuery]);
  const statusCounts = useMemo(() => {
    const counts = new Map([['all', matchingSuites.length]]);
    for (const { status } of matchingSuites) counts.set(status, (counts.get(status) ?? 0) + 1);
    return counts;
  }, [matchingSuites]);
  const filteredTestSuites = useMemo(() => statusFilter === 'all' ? matchingSuites :
    matchingSuites.filter((suite) => suite.status === statusFilter), [matchingSuites, statusFilter]);
  const page = Math.max(1, Math.min(suitePage, Math.ceil(filteredTestSuites.length / SUITES_PER_PAGE)));
  const suiteStats = useMemo(() => {
    const activeSuites = testSuites.filter((suite) => suite.status === 'active').length;
    const archivedSuites = testSuites.filter((suite) => suite.status === 'archived').length;
    // Server-supplied count of non-deleted cases per suite.
    const totalCases = testSuites.reduce((sum, suite) => sum + (suite.test_case_count ?? 0), 0);

    return {
      activeSuites,
      archivedSuites,
      totalCases,
    };
  }, [testSuites]);

  const hasActiveSuiteFilters = suiteSearchQuery.trim() !== '' || statusFilter !== 'all';
  const deleteTargetHasCases = (deleteTarget?.test_case_count ?? 0) > 0;
  const deleteTargetHasSections = (deleteTarget?.section_count ?? 0) > 0;

  const confirmDelete = async () => {
    if (!canDelete || !deleteTarget || isDeleting || deleteTargetHasCases || deleteTargetHasSections) return;
    const target = deleteTarget;
    try {
      await deleteTestSuite.mutateAsync(target.id);
      toast({
        title: t('success'),
        description: t('deletedTestSuite', { name: target.name }),
      });
      setDeleteTarget(null);
    } catch (err: unknown) {
      const message = getApiErrorMessage(err, t('failedToDeleteTestSuite'));
      toast({ title: t('error'), description: message, variant: 'destructive' });
      if (isAxiosError(err) && (err.response?.status === 404 || err.response?.status === 409)) {
        setDeleteTarget(null);
        void testSuitesQuery.refetch();
      }
    }
  };

  const handleDuplicateSuite = async (suite: TestSuite) => {
    if (!canWrite || isDuplicating) return;
    try {
      const suffixLength = t('suiteCopy', { name: '' }).length;
      const copy = await cloneTestSuite.mutateAsync({
        id: suite.id,
        name: t('suiteCopy', { name: Array.from(suite.name).slice(0, SUITE_NAME_LIMIT - suffixLength).join('').trimEnd() }),
      });
      toast({
        title: t('success'),
        description: t('testSuiteDuplicatedSuccessfully'),
      });
      if (isCurrentPage.current) navigate(`/projects/${currentProjectId}/test-suites/${copy.project_seq ?? copy.id}`);
    } catch (err: unknown) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToDuplicateTestSuite')),
        variant: 'destructive',
      });
    }
  };

  return (
    <div dir={isRTL ? 'rtl' : 'ltr'} className="relative -m-6 min-h-[calc(100vh-4rem)] overflow-hidden bg-slate-50 p-4 text-slate-950 dark:bg-slate-950 dark:text-slate-50 sm:p-6 lg:p-8">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(circle_at_top_left,rgba(14,165,233,0.22),transparent_34%),radial-gradient(circle_at_top_right,rgba(37,99,235,0.18),transparent_30%)] dark:bg-[radial-gradient(circle_at_top_left,rgba(56,189,248,0.18),transparent_34%),radial-gradient(circle_at_top_right,rgba(59,130,246,0.15),transparent_30%)]" />
      <div className="relative mx-auto max-w-7xl space-y-6">
        <section className="overflow-hidden rounded-4xl border border-slate-200 bg-white/90 shadow-xl shadow-slate-200/70 backdrop-blur-sm dark:border-white/10 dark:bg-linear-to-br dark:from-slate-950 dark:via-blue-950 dark:to-slate-900 dark:shadow-2xl dark:shadow-blue-950/20">
          <div className="relative p-6 sm:p-8">
            <div className="absolute inset-0 bg-[linear-gradient(120deg,rgba(14,165,233,0.10),transparent_30%),radial-gradient(circle_at_85%_20%,rgba(37,99,235,0.12),transparent_24%)] dark:bg-[linear-gradient(120deg,rgba(255,255,255,0.12),transparent_30%),radial-gradient(circle_at_85%_20%,rgba(125,211,252,0.24),transparent_24%)]" />
            <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
              <div className="max-w-3xl space-y-4">
                <Badge className="border-blue-100 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-white/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/15">
                  <TestTube className={`h-3.5 w-3.5 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} />
                  {t('suitesLabel')}
                </Badge>
                <div>
                  <h1 className="text-3xl font-black tracking-tight text-slate-950 dark:text-white sm:text-4xl lg:text-5xl">
                    {t('testSuitesTitle')}
                  </h1>
                  <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600 dark:text-blue-100 sm:text-base">
                    {t('testSuitesDescription')}
                  </p>
                </div>
              </div>

              {canWrite && currentProjectId && (!error || showCachedSuites) && (
                <Button disabled={isDuplicating} onClick={(event) => setCreateTrigger(event.currentTarget)} className="h-11 gap-2 rounded-xl bg-blue-600 font-semibold text-white hover:bg-blue-700">
                  <Plus className="h-4 w-4" />
                  {t('createTestSuite')}
                </Button>
              )}
              {createTrigger && currentProjectId && (
                <CreateSuiteDialog currentProjectId={currentProjectId} trigger={createTrigger} onClose={() => setCreateTrigger(null)} />
              )}
            </div>
          </div>
        </section>

        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { id: 'total-suites', label: t('totalSuites'), value: testSuites.length, icon: Layers3, accent: 'from-blue-500 to-cyan-500' },
            { id: 'active-suites', label: t('active'), value: suiteStats.activeSuites, icon: CheckCircle2, accent: 'from-emerald-500 to-teal-500' },
            { id: 'total-cases', label: t('totalCases'), value: suiteStats.totalCases, icon: FileText, accent: 'from-amber-500 to-orange-500' },
            { id: 'archived-suites', label: t('archived'), value: suiteStats.archivedSuites, icon: FolderOpen, accent: 'from-slate-500 to-slate-700' },
          ].map((stat) => {
            const Icon = stat.icon;

            return (
              <Card key={stat.id} className="overflow-hidden border-white bg-white/90 shadow-xs backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/80">
                <CardContent className="p-3 sm:p-5">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium text-slate-500 dark:text-slate-400">{stat.label}</p>
                      <p className="mt-2 text-2xl font-bold tracking-tight text-slate-950 dark:text-white">{testSuitesQuery.data ? stat.value : '—'}</p>
                    </div>
                    <div className={`hidden rounded-2xl bg-linear-to-br ${stat.accent} p-3 text-white shadow-lg sm:block`}>
                      <Icon className="h-5 w-5" />
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </section>

        <section ref={resultsRef} tabIndex={-1} className="scroll-mt-20 overflow-hidden rounded-2xl border bg-card shadow-xs">
          <div className="border-b border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 sm:p-6">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
              <Tabs value={statusFilter} onValueChange={(value) => { setStatusFilter(value); setSuitePage(1); }}>
                <TabsList aria-label={t('statusLabel')} className="grid h-auto min-h-fit grid-cols-2 sm:grid-cols-4">
                  {['all', ...SUITE_STATUSES].map((value) => (
                    <TabsTrigger key={value} value={value} id={`suite-tab-${value}`} aria-controls="suite-results" className="gap-2 whitespace-normal px-2">
                      {t(value === 'all' ? 'allStatus' : value)}
                      {testSuitesQuery.data && <span className="text-xs tabular-nums">{statusCounts.get(value) ?? 0}</span>}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <div className="relative xl:w-80">
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input type="search" aria-label={t('searchTestSuites')} placeholder={t('searchTestSuites')}
                  className="h-11 rounded-xl ps-10" value={suiteSearchQuery}
                  onChange={(e) => { setSuiteSearchQuery(e.target.value); setSuitePage(1); }} />
              </div>
            </div>
          </div>
          <div role="tabpanel" id="suite-results" aria-labelledby={`suite-tab-${statusFilter}`} tabIndex={0} aria-busy={isLoading}>
            {showCachedSuites && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 bg-destructive/10 p-4 text-sm">
                {error}
                <Button variant="outline" disabled={testSuitesQuery.isFetching} onClick={() => void testSuitesQuery.refetch()}>
                  {t('retry')}
                </Button>
              </div>
            )}
            {isLoading ? (
              <div className="flex min-h-[420px] items-center justify-center p-8">
                <div className="text-center">
                  <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-blue-50 text-blue-600 dark:bg-blue-950/40">
                    <Loader2 className="h-8 w-8 animate-spin" />
                  </div>
                  <h3 className="mt-4 text-base font-bold text-slate-950 dark:text-white">{t('loadingTestSuites')}</h3>
                </div>
              </div>
            ) : error && !showCachedSuites ? (
              <div className="flex min-h-[420px] items-center justify-center p-8">
                <div className="max-w-md text-center">
                  <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-300">
                    <AlertCircle className="h-8 w-8" />
                  </div>
                  <h3 className="mt-4 text-base font-bold text-slate-950 dark:text-white">{t('error')}</h3>
                  <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{error}</p>
                  {currentProjectId != null && (
                    <Button variant="outline" className="mt-4" disabled={testSuitesQuery.isFetching} onClick={() => void testSuitesQuery.refetch()}>
                      {t('retry')}
                    </Button>
                  )}
                </div>
              </div>
            ) : testSuites.length === 0 ? (
              <div className="flex min-h-[420px] items-center justify-center p-8">
                <div className="max-w-md text-center">
                  <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-4xl bg-blue-50 text-blue-600 dark:bg-blue-950/40">
                    <TestTube className="h-10 w-10" />
                  </div>
                  <h3 className="mt-5 text-xl font-black text-slate-950 dark:text-white">{t('noTestSuites')}</h3>
                  {canWrite && <p className="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">
                    {t('createFirstTestSuite')}
                  </p>}
                  {canWrite && (
                    <Button onClick={(event) => setCreateTrigger(event.currentTarget)} className="mt-5 h-auto whitespace-normal rounded-2xl bg-blue-600 text-white hover:bg-blue-700">
                      <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                      {t('createYourFirstTestSuite')}
                    </Button>
                  )}
                </div>
              </div>
            ) : filteredTestSuites.length === 0 ? (
              <div className="flex min-h-[420px] items-center justify-center p-8">
                <div className="max-w-md text-center">
                  <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
                    <Search className="h-8 w-8" />
                  </div>
                  <h3 className="mt-4 text-base font-bold text-slate-950 dark:text-white">{t('noTestSuites')}</h3>
                  <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t('tryAdjustingSearchFilters')}</p>
                  {hasActiveSuiteFilters && (
                    <Button
                      variant="outline"
                      className="mt-5 rounded-2xl"
                      onClick={() => {
                        setSuiteSearchQuery('');
                        setStatusFilter('all');
                        setSuitePage(1);
                      }}
                    >
                      {t('clearFilters')}
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 p-3 sm:p-6 xl:grid-cols-2">
                {filteredTestSuites.slice((page - 1) * SUITES_PER_PAGE, page * SUITES_PER_PAGE).map((suite) => {
                  const suiteCaseCount = suite.test_case_count ?? 0;
                  const url = `/projects/${currentProjectId}/test-suites/${suite.project_seq ?? suite.id}`;

                  return (
                    <Card
                      key={suite.id}
                      className="group overflow-hidden border-slate-200 bg-white shadow-xs transition-all duration-300 hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-xl hover:shadow-blue-950/10 dark:border-slate-800 dark:bg-slate-950/60 dark:hover:border-blue-800"
                    >
                      <CardHeader className="space-y-4 pb-4">
                        <div className="flex flex-col-reverse items-start justify-between gap-3 sm:flex-row">
                          <div className="flex min-w-0 gap-3">
                            <div className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 transition-colors group-hover:bg-blue-600 group-hover:text-white dark:bg-blue-950/50 dark:text-blue-300">
                              <FolderOpen className="h-5 w-5" />
                            </div>
                            <div className="min-w-0">
                              <CardTitle className="text-lg font-bold text-slate-950 dark:text-white">
                                <Link to={url} className="line-clamp-2 wrap-anywhere hover:underline" title={suite.name}>{suite.name}</Link>
                              </CardTitle>
                              {suite.description ? (
                                <CardDescription title={suite.description} className="mt-2 line-clamp-2 wrap-anywhere leading-6">
                                  {suite.description}
                                </CardDescription>
                              ) : (
                                <CardDescription className="mt-2">{t('noDescription')}</CardDescription>
                              )}
                            </div>
                          </div>

                          <div className="flex w-full shrink-0 items-center justify-between gap-2 sm:w-auto">
                            <Badge
                              variant={suite.status === 'active' ? 'default' : 'secondary'}
                              className={suite.status === 'active' ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}
                            >
                              {t(suite.status)}
                            </Badge>
                            <DropdownMenu dir={isRTL ? 'rtl' : 'ltr'}>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="sm" aria-label={`${t('actionsLabel')}: ${suite.name}`} className="h-9 w-9 rounded-xl p-0">
                                  {isDuplicating && cloneTestSuite.variables?.id === suite.id ? <Loader2 className="size-4 animate-spin" /> : <MoreVertical className="size-4" />}
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => navigate(url)}>
                                  <FileText className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                                  {t('viewDetails')}
                                </DropdownMenuItem>
                                {canWrite && (
                                    <DropdownMenuItem
                                      onClick={() => handleDuplicateSuite(suite)}
                                      disabled={isDuplicating}
                                    >
                                      <Copy className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                                      {isDuplicating && cloneTestSuite.variables?.id === suite.id ? t('creating') : t('duplicateSuite')}
                                    </DropdownMenuItem>
                                )}
                                {canDelete && (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                      onClick={() => setDeleteTarget(suite)}
                                      disabled={isDuplicating}
                                      className="text-red-600 dark:text-red-400"
                                    >
                                      <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                                      {t('delete')}
                                    </DropdownMenuItem>
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </div>
                      </CardHeader>

                      <CardContent className="space-y-4">
                        <div className="grid grid-cols-2 gap-3">
                          <div className="rounded-2xl bg-slate-50 p-3 dark:bg-slate-900">
                            <div className="flex items-center text-xs font-medium text-slate-500 dark:text-slate-400">
                              <CalendarDays className={`h-3.5 w-3.5 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} />
                              {t('createdLabel')}
                            </div>
                            <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">
                              {formatDate(suite.created_at)}
                            </p>
                          </div>
                          <div className="rounded-2xl bg-slate-50 p-3 dark:bg-slate-900">
                            <div className="flex items-center text-xs font-medium text-slate-500 dark:text-slate-400">
                              <FileText className={`h-3.5 w-3.5 ${isRTL ? 'ml-1.5' : 'mr-1.5'}`} />
                              {t('testCases')}
                            </div>
                            <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">
                              {suiteCaseCount} {suiteCaseCount === 1 ? t('case') : t('cases')}
                            </p>
                          </div>
                        </div>

                        <Button
                          variant="outline"
                          asChild
                          className="h-11 w-full rounded-2xl border-slate-200 font-semibold hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-800 dark:hover:border-blue-800 dark:hover:bg-blue-950/30 dark:hover:text-blue-300"
                        >
                          <Link to={url} aria-label={`${t('viewDetails')}: ${suite.name}`}>
                            {t('viewDetails')}
                            <ChevronRight className="size-4 rtl:rotate-180" />
                          </Link>
                        </Button>
                      </CardContent>
                    </Card>
                  );
                })}
                {filteredTestSuites.length > SUITES_PER_PAGE && <div className="col-span-full">
                  <SuitePagination page={page} size={SUITES_PER_PAGE} total={filteredTestSuites.length}
                    onChange={(next) => {
                      setSuitePage(next);
                      resultsRef.current?.focus({ preventScroll: true });
                      resultsRef.current?.scrollIntoView({ block: 'start' });
                    }} />
                </div>}
              </div>
            )}
          </div>
        </section>

        <Dialog open={!!deleteTarget} onOpenChange={(open) => { if (!open && !isDeleting) setDeleteTarget(null); }}>
          <DialogContent isRTL={isRTL} className="sm:max-w-[460px]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-red-600 dark:text-red-400">
                <AlertTriangle className="h-5 w-5" />
                {t('delete')}
              </DialogTitle>
              <DialogDescription className="pt-1 wrap-anywhere">
                {(deleteTargetHasCases || deleteTargetHasSections) && <strong className="mb-2 block">{deleteTarget?.name}</strong>}
                {deleteTargetHasCases
                  ? t('deleteSuiteNotEmptyWarning', { count: deleteTarget?.test_case_count ?? 0 })
                  : deleteTargetHasSections
                  ? t('deleteSuiteHasSectionsWarning', { count: deleteTarget?.section_count ?? 0 })
                  : t('areYouSureToDeleteSuite', { name: deleteTarget?.name || '' })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={isDeleting}>
                {t('cancel')}
              </Button>
              {deleteTarget && (deleteTargetHasCases || deleteTargetHasSections) ? (
                <Button asChild>
                  <Link to={`/projects/${currentProjectId}/test-suites/${deleteTarget.project_seq ?? deleteTarget.id}`}>{t('viewDetails')}</Link>
                </Button>
              ) : <Button
                variant="destructive"
                onClick={confirmDelete}
                disabled={!canDelete || isDeleting}
              >
                {isDeleting ? (
                  <>
                    <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />
                    {t('deleting')}
                  </>
                ) : (
                  <>
                    <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                    {t('delete')}
                  </>
                )}
              </Button>}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
