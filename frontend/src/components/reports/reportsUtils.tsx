import {
  CheckCircle, XCircle, AlertCircle, Clock, TrendingUp, TrendingDown, Activity,
} from 'lucide-react';
import { parseServerDate } from '@/utils/datetime';
import type { useTranslation } from '@/hooks/useTranslation';

export function formatReportMetric(
  key: string, value: string, t: ReturnType<typeof useTranslation>['t'], change = false,
): string {
  if (key === 'cycleTime') return t('hoursShort', { count: value });
  if (key === 'defectDensity') return value;
  return change ? t('reports_percentagePoints', { value }) : `${value}%`;
}

// The reports page is organised around three user-task sections rather than one
// tab per backing report. Each section pulls together several analytics queries.
export type SectionKey = 'overview' | 'coverage-risk' | 'activity';

// Each section is reachable at /projects/:projectId/reports/:section. This is the
// source of truth for which URL slugs are valid section routes.
export const SECTION_KEYS: SectionKey[] = ['overview', 'coverage-risk', 'activity'];

export const isSectionKey = (value: string | undefined): value is SectionKey =>
  !!value && (SECTION_KEYS as string[]).includes(value);

// Resolve the active section from a URL pathname. Each section is now its own
// route (/projects/:id/reports/:section) backed by its own page component, so the
// layout derives the active section from the location rather than from a tab state.
// An unknown/missing slug falls back to the default section.
export const sectionFromPath = (pathname: string): SectionKey => {
  const slug = pathname.match(/\/reports\/([^/?#]+)\/?$/i)?.[1]?.toLowerCase();
  return isSectionKey(slug) ? slug : 'overview';
};

// Fine-grained loading keys — one per backing query — so each panel can show its
// own spinner independently of the others in the same section.
export type LoadKey =
  | 'dashboard'
  | 'granular'
  | 'shareable'
  | 'traceability'
  | 'coverage'
  | 'activity'
  | 'test-activity';

export interface DashboardWidgetDef {
  id: string;
  title: string;
  type: string;
  size: string;
  position: { x: number; y: number };
}

// Canonical set of dashboard KPI widgets. Layout (order) is persisted per project
// in localStorage; the widget definitions themselves always come from here so new
// widgets appear automatically even for users with an older saved layout.
// Widget titles are stored as translation keys (resolved via t() at render time)
// so the dashboard works in every locale.
export const DEFAULT_WIDGETS: DashboardWidgetDef[] = [
  { id: 'coverage', title: 'reports_widgetTitleCoverage', type: 'kpi', size: 'large', position: { x: 0, y: 0 } },
  { id: 'passRate', title: 'reports_widgetTitlePassRate', type: 'kpi', size: 'medium', position: { x: 1, y: 0 } },
  { id: 'failureTrends', title: 'reports_widgetTitleFailureTrends', type: 'chart', size: 'medium', position: { x: 0, y: 1 } },
  { id: 'flakiness', title: 'reports_widgetTitleFlakiness', type: 'chart', size: 'medium', position: { x: 1, y: 1 } },
  { id: 'cycleTime', title: 'reports_widgetTitleCycleTime', type: 'kpi', size: 'medium', position: { x: 0, y: 2 } },
  { id: 'defectDensity', title: 'reports_widgetTitleDefectDensity', type: 'kpi', size: 'medium', position: { x: 1, y: 2 } },
];

const widgetLayoutKey = (projectId: number, userId?: number) =>
  `reports.dashboardWidgets.v2.${projectId}${userId == null ? '' : `.${userId}`}`;

export const loadWidgetLayout = (projectId: number, userId?: number): {
  widgets: DashboardWidgetDef[];
  pendingSync: boolean;
} => {
  try {
    // No fallback to the pre-user-scoped key: on a shared browser it leaked
    // one user's layout to the next user of the same project.
    const raw = localStorage.getItem(widgetLayoutKey(projectId, userId));
    const saved = raw ? JSON.parse(raw) : null;
    return {
      widgets: reconcileLayoutIds(Array.isArray(saved) ? saved : saved?.ids),
      pendingSync: saved?.pendingSync === true,
    };
  } catch {
    return { widgets: DEFAULT_WIDGETS, pendingSync: false };
  }
};

export const saveWidgetLayout = (
  projectId: number, userId: number | undefined, widgets: DashboardWidgetDef[], pendingSync: boolean,
): boolean => {
  try {
    localStorage.setItem(widgetLayoutKey(projectId, userId), JSON.stringify({
      ids: widgets.map((widget) => widget.id),
      pendingSync,
    }));
    return true;
  } catch {
    return false;
  }
};

// Sentinel widget_type used to mark the layout-config row in dashboard_widgets.
export const LAYOUT_WIDGET_TYPE = '__layout__';

// Reconcile a saved id list against the current DEFAULT_WIDGETS so the layout
// gracefully handles widgets added or removed in newer builds.
export const reconcileLayoutIds = (savedIds: unknown): DashboardWidgetDef[] => {
  if (!Array.isArray(savedIds)) return DEFAULT_WIDGETS;
  const byId = new Map(DEFAULT_WIDGETS.map((w) => [w.id, w]));
  const ids = new Set(savedIds);
  const ordered = [...ids]
    .map((id) => byId.get(id))
    .filter((w): w is DashboardWidgetDef => Boolean(w));
  const missing = DEFAULT_WIDGETS.filter((w) => !ids.has(w.id));
  return ordered.length ? [...ordered, ...missing] : DEFAULT_WIDGETS;
};

export const normalizeStatus = (status?: string) => {
  const statusMap: Record<string, string> = {
    pass: 'passed',
    fail: 'failed',
    block: 'blocked',
    skip: 'skipped',
  };
  const normalized = (status || '').toLowerCase();
  return statusMap[normalized] || normalized || 'not_started';
};

export const getStatusIcon = (status: string) => {
  switch (normalizeStatus(status)) {
    case 'passed': return <CheckCircle className="h-4 w-4 text-green-600" />;
    case 'failed': return <XCircle className="h-4 w-4 text-red-600" />;
    case 'blocked': return <AlertCircle className="h-4 w-4 text-yellow-600" />;
    case 'skipped': return <Clock className="h-4 w-4 text-blue-600" />;
    default: return <AlertCircle className="h-4 w-4 text-gray-400" />;
  }
};

export const getTrendIcon = (trend: string) => {
  if (trend === 'up') return <TrendingUp className="h-4 w-4 text-green-600" />;
  if (trend === 'down') return <TrendingDown className="h-4 w-4 text-red-600" />;
  return <Activity className="h-4 w-4 text-gray-500" />;
};

const periodLabels: Record<string, string> = {
  '24h': 'reports_timeLast24h',
  '7d': 'reports_timeLast7d',
  '30d': 'reports_timeLast30d',
  '90d': 'reports_timeLast90d',
};

export function reportPeriodLabel(
  content: { time_range?: string; period?: { start?: string; end?: string; label?: string } },
  translate: (key: string) => string,
  formatDate: (value: Date, options?: Intl.DateTimeFormatOptions) => string,
): string {
  const { time_range: range, period } = content;
  const formatRange = (start: Date, end: Date) => {
    const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeZone: 'UTC' };
    const firstDay = formatDate(start, options);
    const lastDay = formatDate(new Date(end.getTime() - 1), options);
    return firstDay === lastDay ? firstDay : `${firstDay} – ${lastDay}`;
  };
  const parseRange = () => {
    const start = parseServerDate(period?.start);
    const end = parseServerDate(period?.end);
    return start && end && end > start ? { start, end } : null;
  };
  if (range === 'custom') {
    const bounds = parseRange();
    if (bounds) return formatRange(bounds.start, bounds.end);
    return period?.label || translate('reports_periodCustom');
  }
  const key = range ? periodLabels[range] : undefined;
  if (key) return translate(key);
  // Unknown/legacy range: show the actual stored bounds instead of confidently
  // claiming "Last 30 days".
  const bounds = parseRange();
  if (bounds) return formatRange(bounds.start, bounds.end);
  return period?.label || translate('reports_periodLast30d');
}
