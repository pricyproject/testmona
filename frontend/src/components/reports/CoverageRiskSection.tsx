import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Activity, AlertCircle, BarChart3, Download, Loader2, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react';
import { ReportsData } from '@/hooks/useReportsData';
import { formatReportMetric } from './reportsUtils';
import { useLocation } from 'react-router-dom';
import { formatNumber } from '@/utils/datetime';
import { TraceabilityMatrixPanel } from '@/components/reports/TraceabilityMatrixPanel';
import { CollapsibleSection } from '@/components/reports/CollapsibleSection';

export function CoverageRiskSection({ ctx }: { ctx: ReportsData }) {
  const { t, language } = useTranslation();
  const fmtNum = (v: unknown) => formatNumber(Number(v ?? 0), language, { maximumFractionDigits: 2 });
  const { formatDateTime } = useDateFormat();
  const {
    coverageReports, testExecutionStatus, handleGenerateCoverageReport, handleExportReport, errorByTab,
    setTraceabilityFilters, setTraceabilityPage, setSearchQuery,
    granularInsights, granularFilter, setGranularFilter, loadGranularInsights, timeRange, setTimeRange,
  } = ctx;
  const coverageLoading = !!ctx.loadingByTab.coverage;
  const granularLoading = !!ctx.loadingByTab.granular;

  const matrixRef = useRef<HTMLDivElement>(null);
  const latestCoverage = coverageReports[coverageReports.length - 1];
  const { hash } = useLocation();
  const [coverageOpen, setCoverageOpen] = useState(hash !== '#insights');
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [granularOpen, setGranularOpen] = useState(hash === '#insights');
  useEffect(() => {
    if (hash !== '#insights') return;
    setGranularOpen(true);
    setCoverageOpen(false);
    setMatrixOpen(false);
  }, [hash]);

  const coveragePct = Math.max(0, Math.min(100, Number(latestCoverage?.coverage_percentage) || 0));
  // Animate the coverage ring from 0 whenever the coverage value arrives/changes.
  const [ringReady, setRingReady] = useState(false);
  useEffect(() => {
    setRingReady(false);
    const frame = requestAnimationFrame(() => setRingReady(true));
    return () => cancelAnimationFrame(frame);
  }, [coveragePct]);

  const drillIntoPriority = (priority: string) => {
    setTraceabilityFilters({ priority, coverage_status: 'all', test_status: 'all', search: '' });
    setTraceabilityPage(0);
    setSearchQuery('');
    setMatrixOpen(true);
    requestAnimationFrame(() => {
      matrixRef.current?.focus({ preventScroll: true });
      matrixRef.current?.scrollIntoView({ block: 'start' });
    });
  };

  const insights: any[] = granularInsights?.insights || [];
  const priorityCoverage = Object.entries(latestCoverage?.report_data?.by_priority || {});
  const executionStatuses: Record<string, { label: string; color: string }> = {
    passed: { label: t('reports_statusPassed'), color: 'bg-green-500' },
    failed: { label: t('reports_statusFailed'), color: 'bg-red-500' },
    blocked: { label: t('reports_statusBlocked'), color: 'bg-yellow-500' },
    skipped: { label: t('reports_statusSkipped'), color: 'bg-blue-500' },
    not_started: { label: t('reports_statusNotStarted'), color: 'bg-gray-400' },
  };
  const renderStatuses = (percentages: Record<string, number>, total: number) =>
    Object.entries(percentages).map(([status, percentage]) => {
      const { label, color } = executionStatuses[status] ?? { label: status, color: 'bg-gray-400' };
      const count = testExecutionStatus.status?.[status] ?? Math.round(percentage * total / 100);
      return (
        <div key={status} className="space-y-1">
          <div className="flex justify-between gap-2 text-sm">
            <span>{label}</span>
            <span className="font-bold">{fmtNum(percentage)}% ({t('reports_testsCount', { count: fmtNum(count) })})</span>
          </div>
          <div className="h-2 w-full rounded-full bg-gray-100 dark:bg-gray-800">
            <div className={`h-2 rounded-full ${color}`} style={{ width: `${Math.min(100, Math.max(0, percentage))}%` }} />
          </div>
        </div>
      );
    });

  return (
    <div className="space-y-8">
      <div className="flex justify-end">
        <Button variant="outline" onClick={handleExportReport} disabled={coverageLoading || granularLoading || !!ctx.loadingByTab.traceability}>
          <Download className="h-4 w-4 me-2" />
          {t('reportsExportReport')}
        </Button>
      </div>
      <CollapsibleSection
        title={t('reportsTabCoverage')}
        open={coverageOpen}
        onOpenChange={setCoverageOpen}
        subtitle={coverageReports.length > 0 && latestCoverage?.generated_at
          ? t('reports_coverageLastUpdated', { time: formatDateTime(latestCoverage.generated_at) })
          : undefined}
        actions={(
          <Button onClick={() => { setCoverageOpen(true); void handleGenerateCoverageReport(); }} disabled={coverageLoading}>
            <RefreshCw className="h-4 w-4 me-2" />
            {t('reports_generateReport')}
          </Button>
        )}
      >
        {coverageLoading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-8 w-8 animate-spin text-blue-600 me-2" />
            <span className="text-gray-600 dark:text-gray-400">{t('reports_loadingCoverage')}</span>
          </div>
        )}

        {!coverageLoading && (coverageReports.length > 0 || testExecutionStatus) ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {latestCoverage && <Card>
              <CardHeader>
                <CardTitle className="text-lg">{t('reports_overallReqCoverage')}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex flex-col items-center justify-center py-6">
                  <div className="relative w-48 h-48">
                    <svg className="w-full h-full" aria-hidden="true" viewBox="0 0 36 36">
                      <path
                        className="text-gray-200 dark:text-gray-700 stroke-current"
                        strokeWidth="3"
                        fill="none"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                      />
                      <path
                        className="text-blue-600 stroke-current transition-[stroke-dasharray] duration-700 ease-out motion-reduce:transition-none"
                        strokeWidth="3"
                        strokeDasharray={`${ringReady ? coveragePct : 0}, 100`}
                        strokeLinecap="round"
                        fill="none"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                      />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-4xl font-bold">{latestCoverage.total_requirements ? `${fmtNum(coveragePct)}%` : '—'}</span>
                      <span className="text-xs text-gray-500">{t('reports_totalCoverage')}</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-8 mt-8 w-full">
                    <div className="text-center">
                      <p className="text-2xl font-bold text-green-600">{fmtNum(latestCoverage?.covered_requirements || 0)}</p>
                      <p className="text-xs text-gray-500 uppercase font-medium">{t('reports_coveredLabel')}</p>
                    </div>
                    <div className="text-center">
                      <p className="text-2xl font-bold text-red-600">{fmtNum((latestCoverage?.total_requirements || 0) - (latestCoverage?.covered_requirements || 0))}</p>
                      <p className="text-xs text-gray-500 uppercase font-medium">{t('reports_uncoveredLabel')}</p>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>}

            <Card>
              <CardHeader>
                <CardTitle className="text-lg">{t('reports_testExecutionStatus')}</CardTitle>
              </CardHeader>
              <CardContent>
                {testExecutionStatus?.summary?.total_test_cases > 0 ? (
                  <div className="space-y-4 py-4">
                    <div className="grid grid-cols-2 gap-4 mb-4">
                      <div className="text-center p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
                        <p className="text-2xl font-bold text-blue-600">{testExecutionStatus.summary.executed_test_cases}</p>
                        <p className="text-xs text-gray-600">{t('reports_executedTests')}</p>
                      </div>
                      <div className="text-center p-3 bg-gray-50 dark:bg-gray-800 rounded-lg">
                        <p className="text-2xl font-bold text-gray-600">{testExecutionStatus.summary.not_started_test_cases}</p>
                        <p className="text-xs text-gray-600">{t('reports_notStartedLabel')}</p>
                      </div>
                    </div>

                    <div className="text-center p-3 bg-green-50 dark:bg-green-900/20 rounded-lg mb-4">
                      <p className="text-lg font-bold text-green-600">
                        {fmtNum(testExecutionStatus.execution_rate)}%
                      </p>
                      <p className="text-xs text-gray-600">
                        {t('reports_testsExecutedOf', {
                          executed: testExecutionStatus?.summary?.executed_test_cases || 0,
                          total: testExecutionStatus?.summary?.total_test_cases || 0,
                        })}
                      </p>
                    </div>

                    {testExecutionStatus?.summary?.executed_test_cases > 0 && (
                      <div className="space-y-4">
                        <p className="text-sm font-medium text-gray-700 dark:text-gray-300 text-center mb-2">
                          {t('reports_statusOfExecuted', { n: testExecutionStatus.summary.executed_test_cases })}
                        </p>
                        {renderStatuses(testExecutionStatus.status_percentages ?? {}, testExecutionStatus.summary.executed_test_cases)}
                      </div>
                    )}
                    <div className="mt-6 space-y-4 pt-4 border-t dark:border-gray-700">
                      <p className="text-sm font-medium text-gray-700 dark:text-gray-300 text-center mb-2">
                        {t('reports_overallTestStatus', { n: testExecutionStatus.summary.total_test_cases })}
                      </p>
                      {renderStatuses(testExecutionStatus.overall_percentages ?? {}, testExecutionStatus.summary.total_test_cases)}
                    </div>

                    <div className="mt-4 pt-4 border-t dark:border-gray-700 text-xs text-gray-500 text-center">
                      {t('reports_totalTestCases', { n: testExecutionStatus?.summary?.total_test_cases || 0 })}
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-8 text-gray-500">
                    <AlertCircle className="h-8 w-8 mx-auto mb-2 text-gray-400" />
                    <p>{errorByTab.coverage || t('reports_noTestExecutionData')}</p>
                  </div>
                )}
              </CardContent>
            </Card>

            {latestCoverage && <Card className="md:col-span-2">
              <CardHeader>
                <CardTitle className="text-lg">{t('reports_priorityWiseCoverage')}</CardTitle>
              </CardHeader>
              <CardContent>
                {priorityCoverage.length === 0 ? (
                  <p className="py-8 text-center text-gray-500">{t('reports_noReqsAtPriority')}</p>
                ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {priorityCoverage.map(([priority, value]) => {
                    const detail = (value && typeof value === 'object'
                      ? value
                      : { coverage: Number(value) || 0, covered: 0, total: 0 }) as { coverage: number; covered: number; total: number };
                    const clickable = detail.total > 0;
                    return (
                      <div
                        key={priority}
                        className={`p-4 rounded-xl border dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 ${
                          clickable ? 'cursor-pointer hover:border-blue-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:border-blue-500 transition-colors' : ''
                        }`}
                        onClick={clickable ? () => drillIntoPriority(priority) : undefined}
                        role={clickable ? 'button' : undefined}
                        tabIndex={clickable ? 0 : undefined}
                        onKeyDown={(e) => {
                          if (clickable && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            drillIntoPriority(priority);
                          }
                        }}
                        aria-label={clickable ? t('reports_priorityOpenInTraceability', { priority }) : undefined}
                      >
                        <div className="flex justify-between items-center mb-2">
                          <Badge className="capitalize">{t('reports_xPriority', { name: priority })}</Badge>
                          <span className="text-xl font-bold">{detail.total > 0 ? `${Math.round(detail.coverage)}%` : '—'}</span>
                        </div>
                        <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2">
                          <div className="bg-blue-600 h-2 rounded-full" style={{ width: `${detail.total > 0 ? Math.min(100, Math.max(0, detail.coverage)) : 0}%` }}></div>
                        </div>
                        <p className="text-xs text-gray-500 mt-2">
                          {detail.total > 0
                            ? t('reports_reqsCovered', { covered: fmtNum(detail.covered), total: fmtNum(detail.total) })
                            : t('reports_noReqsAtPriority')}
                        </p>
                      </div>
                    );
                  })}
                </div>
                )}
              </CardContent>
            </Card>}
          </div>
        ) : (
          !coverageLoading && <div className="text-center py-8 text-gray-500">{errorByTab.coverage || t('reports_noCoverageReports')}</div>
        )}
      </CollapsibleSection>

      {/* Requirement → Test Case traceability matrix (with open defects) */}
      <div ref={matrixRef} tabIndex={-1} className="scroll-mt-24" aria-label={t('reportsTabTraceability')}>
        <CollapsibleSection
          title={t('reportsTabTraceability')}
          subtitle={t('traceabilityMatrixSubtitle')}
          open={matrixOpen}
          onOpenChange={setMatrixOpen}
        >
          <TraceabilityMatrixPanel ctx={ctx} />
        </CollapsibleSection>
      </div>

      {/* Granular quality / risk insights */}
      <CollapsibleSection
        title={t('reportsTabGranular')}
        subtitle={t('reports_granularSubtitle')}
        open={granularOpen}
        onOpenChange={setGranularOpen}
        actions={(
          <div className="flex items-center gap-2">
            <Select value={timeRange} onValueChange={(v) => { setGranularOpen(true); setTimeRange(v); }} disabled={granularLoading}>
              <SelectTrigger className="w-32" aria-label={t('reports_periodLabel')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="24h">{t('reports_timeLast24h')}</SelectItem>
                <SelectItem value="7d">{t('reports_timeLast7d')}</SelectItem>
                <SelectItem value="30d">{t('reports_timeLast30d')}</SelectItem>
                <SelectItem value="90d">{t('reports_timeLast90d')}</SelectItem>
              </SelectContent>
            </Select>
            <Select value={granularFilter} onValueChange={(v) => { setGranularOpen(true); setGranularFilter(v as 'all' | 'failed' | 'slow'); }} disabled={granularLoading}>
              <SelectTrigger className="w-40" aria-label={t('reportsTabGranular')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('reports_filterAllMetrics')}</SelectItem>
                <SelectItem value="failed">{t('reports_filterFailureRelated')}</SelectItem>
                <SelectItem value="slow">{t('reports_filterExecutionSpeed')}</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" onClick={() => { setGranularOpen(true); void loadGranularInsights(); }} disabled={granularLoading}>
              <RefreshCw className="h-4 w-4 me-2" />
              {t('reports_refresh')}
            </Button>
          </div>
        )}
      >
        {granularLoading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-8 w-8 animate-spin text-blue-600 me-2" />
            <span className="text-gray-600 dark:text-gray-400">{t('reports_loadingGranular')}</span>
          </div>
        )}

        {!granularLoading && insights.length === 0 && (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-12">
              <BarChart3 className="h-12 w-12 text-gray-400 mb-4" />
              <p className="text-gray-600 text-center">{errorByTab.granular || t('reports_noInsights')}</p>
            </CardContent>
          </Card>
        )}

        {!granularLoading && insights.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {insights.map((insight, index) => (
              <Card key={`${insight.category}-${insight.metric}-${index}`}>
                <CardHeader className="pb-2">
                  <Badge variant="outline" className="w-fit text-xs">{insight.category_key ? t(`reports_granularCat${insight.category_key[0].toUpperCase()}${insight.category_key.slice(1)}` as any) : insight.category}</Badge>
                  <CardTitle className="text-sm font-medium text-gray-600 mt-2">{insight.metric_key ? t(({
                    coverage: 'reports_widgetTitleCoverage', passRate: 'reports_widgetTitlePassRate', failureTrends: 'reports_widgetTitleFailureTrends',
                    flakiness: 'reports_widgetTitleFlakiness', cycleTime: 'reports_widgetTitleCycleTime', defectDensity: 'reports_widgetTitleDefectDensity',
                  } as Record<string, string>)[insight.metric_key] || insight.metric) : insight.metric}</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center gap-2">
                    <bdi className="text-2xl font-bold">{insight.value == null ? t('notAvailable')
                      : formatReportMetric(insight.metric_key, fmtNum(parseFloat(insight.value)), t)}</bdi>
                    {insight.trend && (() => {
                      const known = ['up', 'down', 'stable'].includes(insight.trend);
                      const trendLabel = known ? t(`reports_trend_${insight.trend}` as any) : String(insight.trend || '');
                      const TrendIcon = insight.trend === 'up' ? TrendingUp : insight.trend === 'down' ? TrendingDown : Activity;
                      return (
                        <span
                          className="flex items-center text-gray-400"
                          title={trendLabel}
                          aria-label={trendLabel}
                          role="img"
                        >
                          <TrendIcon className="h-4 w-4" aria-hidden />
                        </span>
                      );
                    })()}
                  </div>
                  {typeof insight.change === 'number'
                    ? <p className="text-xs text-gray-500 mt-2">{t('reports_granularVsPrevious', { change: formatReportMetric(insight.metric_key, fmtNum(insight.change), t, true) })}</p>
                    : insight.details && <p className="text-xs text-gray-500 mt-2">{insight.details}</p>}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </CollapsibleSection>
    </div>
  );
}
