import { SuitePagination } from '@/components/SuitePagination';
import { useState, useRef, useMemo, useLayoutEffect, type KeyboardEvent } from 'react';
import { isAxiosError } from 'axios';
import { useNavigate } from 'react-router-dom';
import { SuiteDiscardDialog } from '@/components/SuiteDiscardDialog';
import { SUITE_DESCRIPTION_LIMIT, SUITE_NAME_LIMIT } from '@/utils/testSuites';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { CheckSquare, ChevronDown, ChevronRight, FileText, FolderOpen, Layers3, Loader2, Search } from 'lucide-react';
import { useTestSuiteSelectionData, useCreateTestSuite } from '@/hooks/queries/testSuites';
import { TestCase } from '@/types';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { getApiErrorMessage } from '@/lib/api';

const UNSECTIONED = 'unsectioned';
const EMPTY_CASES: TestCase[] = [];

export function CreateSuiteDialog({ currentProjectId, trigger, onClose }: {
  currentProjectId: number; trigger: HTMLButtonElement; onClose: () => void;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { t, isRTL } = useTranslation();
  const { canWrite } = useProjectPermissions(currentProjectId);
  const isCurrentPage = useRef(false);
  useLayoutEffect(() => {
    isCurrentPage.current = true;
    return () => { isCurrentPage.current = false; };
  }, []);

  const [suiteName, setSuiteName] = useState('');
  const [suiteDescription, setSuiteDescription] = useState('');
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Selection states
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedTestCases, setSelectedTestCases] = useState<number[]>([]);
  const [collapsedSections, setCollapsedSections] = useState(() => new Set<string>());
  const [selectedOnly, setSelectedOnly] = useState(false);
  // Filter and search states
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  // Kept separate from `error` so a failed create doesn't replace the suite list
  // (which renders `error` as a full-page failure state) while the dialog is open.
  const [createError, setCreateError] = useState<string | null>(null);

  // Pagination for test cases
  const [testCasePage, setTestCasePage] = useState(1);
  const testCasesPerPage = 50;

  const selectionQuery = useTestSuiteSelectionData(currentProjectId, pickerOpen);
  const testCases = selectionQuery.data?.testCases ?? EMPTY_CASES;
  const sections = selectionQuery.data?.sections;
  const suiteNames = selectionQuery.data?.suiteNames;
  const isLoadingTestCases = selectionQuery.isFetching;

  const createTestSuite = useCreateTestSuite(currentProjectId);
  const isCreating = createTestSuite.isPending;
  const hasUnsavedChanges = !!(suiteName.trim() || suiteDescription.trim() || selectedTestCases.length);

  // Helper functions for test case selection
  const toggleSectionExpansion = (sectionId: string) => {
    const newExpanded = new Set(collapsedSections);
    if (newExpanded.has(sectionId)) {
      newExpanded.delete(sectionId);
    } else {
      newExpanded.add(sectionId);
    }
    setCollapsedSections(newExpanded);
  };

  const toggleTestCaseSelection = (testCaseId: number) => {
    setSelectedTestCases((previous) => previous.includes(testCaseId)
      ? previous.filter((id) => id !== testCaseId)
      : [...previous, testCaseId]);
  };

  const selectAllInSection = (sectionTestCases: TestCase[]) => {
    setSelectedTestCases((previous) => [...new Set([...previous, ...sectionTestCases.map((tc) => tc.id)])]);
  };

  const deselectAllInSection = (sectionTestCases: TestCase[]) => {
    const sectionIds = new Set(sectionTestCases.map((tc) => tc.id));
    setSelectedTestCases((previous) => previous.filter((id) => !sectionIds.has(id)));
  };

  const selectAllFiltered = () => {
    selectAllInSection(filteredTestCases);
  };

  const deselectAll = () => {
    setSelectedTestCases([]);
    setSelectedOnly(false);
    setTestCasePage(1);
  };

  const selectedIds = useMemo(() => new Set(selectedTestCases), [selectedTestCases]);
  const reviewIds = selectedOnly ? selectedIds : null;
  const filteredTestCases = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    return testCases.filter((tc) => {
      if (reviewIds && !reviewIds.has(tc.id)) return false;
      if (priorityFilter !== 'all' && tc.priority !== priorityFilter) return false;
      return !term || tc.title.toLowerCase().includes(term) ||
        tc.description?.toLowerCase().includes(term) ||
        tc.reference?.toLowerCase().includes(term) ||
        suiteNames?.get(tc.test_suite_id)?.toLowerCase().includes(term) ||
        (tc.section_id && sections?.get(tc.section_id)?.toLowerCase().includes(term)) ||
        tc.tags?.some((tag) => tag.name.toLowerCase().includes(term));
    });
  }, [testCases, searchQuery, priorityFilter, reviewIds, sections, suiteNames]);
  const customPriorities = useMemo(() => [...new Set(testCases.map((testCase) => testCase.priority))]
    .filter((priority) => priority && !['all', 'low', 'medium', 'high', 'critical'].includes(priority)), [testCases]);

  // Paginate the grouped results, retaining the entire matching group for bulk actions.
  const groups = useMemo(() => {
    const result = new Map<string, { key: string; path: string; cases: TestCase[] }>();
    for (const item of filteredTestCases) {
      const key = `${item.test_suite_id}:${item.section_id ?? UNSECTIONED}`;
      const existing = result.get(key);
      if (existing) existing.cases.push(item);
      else {
        const suite = suiteNames?.get(item.test_suite_id) ?? item.test_suite?.name ?? String(item.test_suite_id);
        const path = (item.section_id && sections?.get(item.section_id)) || [suite, item.section?.name || t('unsectioned')].join(' / ');
        result.set(key, { key, path, cases: [item] });
      }
    }
    return [...result.values()];
  }, [filteredTestCases, sections, suiteNames, t]);
  const visiblePage = Math.max(1, Math.min(testCasePage, Math.ceil(filteredTestCases.length / testCasesPerPage)));
  const visibleGroups = useMemo(() => {
    const start = (visiblePage - 1) * testCasesPerPage;
    const end = start + testCasesPerPage;
    const visible = [];
    let offset = 0;
    for (const group of groups) {
      if (offset >= end) break;
      if (offset + group.cases.length > start) {
        const rows = group.cases.slice(Math.max(0, start - offset), end - offset);
        const count = group.cases.reduce((sum, item) => sum + Number(selectedIds.has(item.id)), 0);
        visible.push({ ...group, rows, count });
      }
      offset += group.cases.length;
    }
    return visible;
  }, [groups, visiblePage, selectedIds]);

  // Creating a suite with selected cases *moves* them out of their current suite, so
  // name the suites they'd be pulled out of instead of doing it silently.
  const selectedCasesSourceSuites = useMemo(() => {
    const names = new Map<number, string>();
    testCases.forEach((tc) => {
      if (!selectedIds.has(tc.id)) return;
      names.set(tc.test_suite_id, suiteNames?.get(tc.test_suite_id) ?? tc.test_suite?.name ?? String(tc.test_suite_id));
    });
    return Array.from(names.values());
  }, [selectedIds, testCases, suiteNames]);
  const selectionUnavailable = selectedIds.size > 0 && (selectionQuery.isError || selectionQuery.isFetching);

  const handleCreateTestSuite = async () => {
    if (!canWrite || isCreating || showUnsavedDialog || selectionUnavailable) return;
    if (!suiteName.trim()) {
      setCreateError(t('pleaseEnterASuiteName'));
      nameInputRef.current?.focus();
      return;
    }

    try {
      setCreateError(null);

      const trimmedName = suiteName.trim();
      const trimmedDescription = suiteDescription.trim();
      const newTestSuite = await createTestSuite.mutateAsync({
        name: trimmedName,
        description: trimmedDescription || undefined,
        project_id: currentProjectId,
        status: 'active',
        test_case_ids: selectedTestCases,
      });

      onClose();
      toast({
        title: t('success'),
        description: t('testSuiteCreatedSuccessfully', { name: trimmedName }),
      });
      const skipped = selectedTestCases.length - (newTestSuite.test_case_count ?? 0);
      if (skipped > 0) {
        toast({ title: t('warning'), description: t('suiteCasesNotMoved', { count: skipped }) });
      }

      if (isCurrentPage.current) {
        navigate(`/projects/${currentProjectId}/test-suites/${newTestSuite.project_seq ?? newTestSuite.id}`);
      }
    } catch (err: unknown) {
      const status = isAxiosError(err) ? err.response?.status : undefined;
      const message = getApiErrorMessage(err,
        status === 403
          ? t('permissionDeniedCreateTestSuites')
          : t('failedToCreateTestSuiteRetryError'));
      setCreateError(message);
      toast({ title: t('error'), description: message, variant: 'destructive' });
    }
  };

  const handleDialogClose = (open: boolean) => {
    if (isCreating || showUnsavedDialog) return;
    if (open) return;
    if (hasUnsavedChanges) setShowUnsavedDialog(true);
    else onClose();
  };

  const handleUnsavedConfirm = (discard: boolean) => {
    setShowUnsavedDialog(false);
    if (discard) onClose();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleCreateTestSuite();
    }
  };

  return (
    <>
      <Dialog open onOpenChange={handleDialogClose}>
        <DialogContent
          isRTL={isRTL}
          className={`flex flex-col overflow-hidden p-0 ${pickerOpen ? 'sm:max-w-[980px]' : 'sm:max-w-xl'}`}
          onKeyDown={handleKeyDown}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.focus({ preventScroll: true });
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            nameInputRef.current?.focus();
          }}
        >
          <div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain bg-slate-50 dark:bg-slate-950">
            <DialogHeader className="border-b bg-card py-4 ps-4 pe-10 text-start">
              <div className="flex items-start gap-3">
                <div className="rounded-2xl bg-blue-600 p-3 text-white shadow-lg shadow-blue-600/20">
                  <FolderOpen className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <DialogTitle className="text-2xl font-bold text-slate-950 dark:text-white">
                    {t('createNewTestSuite')}
                  </DialogTitle>
                  <DialogDescription className="text-sm leading-6 text-slate-600 dark:text-slate-400">
                    {t('createTestSuiteDescription')}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <fieldset disabled={isCreating} className={`grid min-w-0 grid-cols-1 gap-4 p-3 sm:p-5 [&_.tm-card-content]:px-4 [&_.tm-card-header]:p-4 ${pickerOpen ? 'lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.35fr)]' : ''}`}>
              <Card className="border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
                <CardHeader className="pb-4">
                  <CardTitle className="flex items-center text-lg">
                    <Layers3 className={`h-5 w-5 text-blue-600 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                    {t('basicInformation')}
                  </CardTitle>
                  <CardDescription>{t('suiteNameHelper')}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-5">
                  <div className="space-y-2">
                    <Label htmlFor="name" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                      {t('suiteName')} <span className="text-red-500">*</span>
                    </Label>
                    <Input
                      ref={nameInputRef}
                      id="name"
                      value={suiteName}
                      required
                      aria-invalid={!!createError && !suiteName.trim()}
                      onChange={(e) => { setSuiteName(e.target.value); setCreateError(null); }}
                      className="h-11 rounded-xl bg-background text-base aria-invalid:border-destructive"
                      placeholder={t('enterSuiteName')}
                      maxLength={SUITE_NAME_LIMIT}
                      autoComplete="off"
                    />
                    <div className="flex justify-between gap-3 text-xs text-slate-500">
                      <span>{t('enterSuiteName')}</span>
                      <span>{suiteName.length}/{SUITE_NAME_LIMIT}</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="description" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                      {t('suiteDescription')}
                    </Label>
                    <Textarea
                      id="description"
                      value={suiteDescription}
                      onChange={(e) => setSuiteDescription(e.target.value)}
                      placeholder={t('enterSuiteDescription')}
                      rows={4}
                      maxLength={SUITE_DESCRIPTION_LIMIT}
                      className="rounded-xl border-slate-200 bg-white text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                    <div className="flex justify-between gap-3 text-xs text-slate-500">
                      <span>{t('suiteDescriptionHelper')}</span>
                      <span>{suiteDescription.length}/{SUITE_DESCRIPTION_LIMIT}</span>
                    </div>
                  </div>

                  {!pickerOpen && (
                    <Button variant="outline" className="w-full gap-2" onClick={() => setPickerOpen(true)}>
                      <CheckSquare className="size-4" />
                      {t('selectTestCases')}
                    </Button>
                  )}
                </CardContent>
              </Card>

              {pickerOpen && <Card className="min-w-0 border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
                <CardHeader className="pb-4">
                  <div className="flex flex-col gap-3">
                    <div>
                      <CardTitle className="flex items-center text-lg">
                        <FileText className={`h-5 w-5 text-blue-600 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                        {t('selectTestCases')}
                      </CardTitle>
                      <CardDescription>{t('searchTestCases')}</CardDescription>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(selectedTestCases.length > 0 || selectedOnly) && (
                        <Button variant={selectedOnly ? 'default' : 'outline'} size="sm" aria-pressed={selectedOnly}
                          onClick={() => {
                            setSelectedOnly(!selectedOnly);
                            setPriorityFilter('all');
                            setSearchQuery('');
                            setTestCasePage(1);
                            setCollapsedSections(new Set());
                          }}>
                          {t('reviewSuiteCases', { count: selectedTestCases.length })}
                        </Button>
                      )}
                      {selectedTestCases.length > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={deselectAll}
                          className="rounded-xl"
                        >
                          {t('clearAll')}
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={selectAllFiltered}
                        disabled={filteredTestCases.length === 0 || selectedOnly || selectionQuery.isError || isLoadingTestCases}
                        className="rounded-xl"
                      >
                        {t('selectAllCount', { count: filteredTestCases.length })}
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_180px]">
                    <div className="relative">
                      <Search className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 ${isRTL ? 'right-3' : 'left-3'}`} />
                      <Input
                        autoFocus
                        type="search"
                        aria-label={t('searchTestCases')}
                        placeholder={t('searchTestCases')}
                        className={`h-11 rounded-xl border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950 ${isRTL ? 'pr-10' : 'pl-10'}`}
                        value={searchQuery}
                        onChange={(e) => {
                          setSearchQuery(e.target.value);
                          setCollapsedSections(new Set());
                          setTestCasePage(1);
                        }}
                      />
                    </div>
                    <Select dir={isRTL ? 'rtl' : 'ltr'} value={priorityFilter} disabled={isCreating} onValueChange={(v) => { setPriorityFilter(v); setTestCasePage(1); setCollapsedSections(new Set()); }}>
                      <SelectTrigger aria-label={t('priority')} className="h-11 rounded-xl border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950">
                        <SelectValue placeholder={t('priority')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t('allPriority')}</SelectItem>
                        <SelectItem value="low">{t('low')}</SelectItem>
                        <SelectItem value="medium">{t('medium')}</SelectItem>
                        <SelectItem value="high">{t('high')}</SelectItem>
                        <SelectItem value="critical">{t('critical')}</SelectItem>
                        {customPriorities.map((priority) => <SelectItem key={priority} value={priority}>{t(priority)}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800">
                    {isLoadingTestCases ? (
                      <div className="flex min-h-64 items-center justify-center bg-slate-50 dark:bg-slate-950">
                        <div className="text-center">
                          <Loader2 className="mx-auto h-7 w-7 animate-spin text-blue-600" />
                          <p className="mt-3 text-sm font-semibold text-slate-700 dark:text-slate-200">
                            {t('loading')}
                          </p>
                        </div>
                      </div>
                    ) : selectionQuery.isError ? (
                      <div className="space-y-3 p-6 text-center" role="alert">
                        <p>{t('failedToLoadTestCasesForSelectionError')}</p>
                        <Button variant="outline" disabled={selectionQuery.isFetching} onClick={() => void selectionQuery.refetch()}>
                          {t('retry')}
                        </Button>
                      </div>
                    ) : filteredTestCases.length === 0 ? (
                      <div className="flex min-h-64 items-center justify-center bg-slate-50 p-6 text-center dark:bg-slate-950">
                        <div>
                          <FileText className="mx-auto h-10 w-10 text-slate-300 dark:text-slate-700" />
                          <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
                            {t('noTestCasesFound')}
                          </h3>
                          {testCases.length > 0 && <Button variant="link" onClick={() => {
                            setSearchQuery('');
                            setPriorityFilter('all');
                            setSelectedOnly(false);
                            setTestCasePage(1);
                          }}>{t('clearFilters')}</Button>}
                        </div>
                      </div>
                    ) : (
                      <div key={`${visiblePage}:${priorityFilter}:${selectedOnly}:${searchQuery}`} className="max-h-[min(45dvh,360px)] overflow-y-auto bg-card">
                        {visibleGroups.map(({ key, path, cases, rows, count }) => {
                          const expanded = !collapsedSections.has(key);
                          const allSelected = count === cases.length;
                          return (
                            <div key={key} className="divide-y divide-border">
                              <div className="flex items-center gap-3 bg-muted px-3 py-2">
                                <Checkbox
                                  aria-label={`${t(allSelected ? 'deselectAll' : 'selectAll')}: ${path} (${cases.length})`}
                                  checked={allSelected ? true : count > 0 ? 'indeterminate' : false}
                                  onCheckedChange={() => allSelected ? deselectAllInSection(cases) : selectAllInSection(cases)}
                                />
                                <button type="button" className="flex min-w-0 flex-1 items-center gap-2 py-1 text-start text-sm font-semibold"
                                  aria-expanded={expanded} onClick={() => toggleSectionExpansion(key)}>
                                  {expanded ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0 rtl:rotate-180" />}
                                  <span className="min-w-0 flex-1 wrap-anywhere">{path}</span>
                                  <Badge variant="outline" dir="ltr">{count}/{cases.length}</Badge>
                                </button>
                              </div>
                              {expanded && rows.map((testCase) => (
                                <label key={testCase.id} className="flex cursor-pointer items-start gap-3 p-3 hover:bg-muted/60 has-[[data-state=checked]]:bg-blue-500/10">
                                  <Checkbox className="mt-0.5" checked={selectedIds.has(testCase.id)}
                                    onCheckedChange={() => toggleTestCaseSelection(testCase.id)} />
                                  <span className="min-w-0 flex-1 text-sm">
                                    <span className="block font-medium wrap-anywhere">{testCase.title}</span>
                                    <span className="block truncate text-xs text-muted-foreground">
                                      {testCase.reference} {testCase.description}
                                    </span>
                                  </span>
                                  {testCase.priority && <Badge variant="outline" className="max-w-1/3 whitespace-normal wrap-anywhere">{t(testCase.priority)}</Badge>}
                                </label>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {!selectionQuery.isError && !isLoadingTestCases && <SuitePagination page={visiblePage} size={testCasesPerPage}
                    total={filteredTestCases.length} onChange={setTestCasePage} />}
                </CardContent>
              </Card>}
            </fieldset>

            {createError && (
              <div role="alert" className="mx-6 mb-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
                {createError}
              </div>
            )}

            <div className="sticky bottom-0 z-10 border-t bg-card">
              {selectedCasesSourceSuites.length > 0 && (
                <p role="status" className="max-h-[15dvh] overflow-auto bg-amber-50 px-4 py-2 text-sm wrap-anywhere text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                  {t('selectedCasesWillMove', { suites: selectedCasesSourceSuites.join(', ') })}
                </p>
              )}
              <DialogFooter className="flex-row items-center gap-2 p-3">
                <div className="me-auto hidden text-xs text-muted-foreground sm:block">
                  <kbd dir="ltr">Ctrl / ⌘ + Enter</kbd> {t('toSubmit')}
                </div>
                <Button variant="outline" onClick={() => handleDialogClose(false)} disabled={isCreating} className="rounded-xl">
                  {t('cancel')}
                </Button>
                <Button
                  type="submit"
                  onClick={handleCreateTestSuite}
                  disabled={!canWrite || !suiteName.trim() || isCreating || selectionUnavailable}
                  className="h-auto min-h-10 whitespace-normal rounded-xl bg-blue-600 text-white hover:bg-blue-700"
                >
                  {isCreating && <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} />}
                  {isCreating ? t('creating') : t('createTestSuiteButton', { count: selectedTestCases.length })}
                </Button>
              </DialogFooter>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <SuiteDiscardDialog open={showUnsavedDialog} onDecision={handleUnsavedConfirm} />
    </>
  );
}
