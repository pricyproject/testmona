import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { diffWordsWithSpace } from 'diff';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { History, RotateCcw, GitCompare, ChevronDown, Plus, Pencil, Clock, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { getApiErrorMessage, requirementsAPI } from '@/lib/api';
import type { Requirement, RequirementVersion } from '@/types';
import { decodeHtmlEntities, htmlToReadableText } from './richText';

interface Props {
  requirementId: number;
  canEdit: boolean;
  onRestored?: (requirement: Requirement) => void;
  /** Open in compare/diff mode (used when arriving from a watch notification). */
  defaultCompare?: boolean;
}

// Bidi-isolate + auto-direct user content so it never renders reversed under
// an RTL interface.
const PLAINTEXT_DIR: CSSProperties = { unicodeBidi: 'plaintext', textAlign: 'start' };

const actionMeta: Record<string, { icon: typeof Plus; tone: string }> = {
  created: { icon: Plus, tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' },
  updated: { icon: Pencil, tone: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' },
  restored: { icon: RotateCcw, tone: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' },
};

export function RequirementVersionHistory({ requirementId, canEdit, onRestored, defaultCompare = false }: Props) {
  const { t, isRTL } = useTranslation();
  const { formatRelative } = useDateFormat();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const queryKey = ['requirement-detail', requirementId, 'versions'];
  const versionsQuery = useQuery({ queryKey, queryFn: () => requirementsAPI.listVersions(requirementId) });
  const versions = versionsQuery.data ?? [];
  const loading = versionsQuery.isLoading;
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [compareMode, setCompareMode] = useState(defaultCompare);
  const [restoreTarget, setRestoreTarget] = useState<RequirementVersion | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => { setCompareMode(defaultCompare); }, [defaultCompare]);

  const handleRestore = async () => {
    if (!restoreTarget || restoring || !canEdit) return;
    try {
      setRestoring(true);
      const updated = await requirementsAPI.restoreVersion(requirementId, restoreTarget.id);
      toast({ title: t('success'), description: t('versionRestored', { n: restoreTarget.version_number }) });
      setRestoreTarget(null);
      onRestored?.(updated);
      void queryClient.invalidateQueries({ queryKey });
    } catch (error) {
      toast({ title: t('error'), description: getApiErrorMessage(error, t('versionRestoreFailed')), variant: 'destructive' });
    } finally {
      setRestoring(false);
    }
  };

  const renderDiff = (from: string, to: string) => {
    const parts = diffWordsWithSpace(from, to);
    return (
      <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed" dir="auto" style={PLAINTEXT_DIR}>
        {parts.map((part, i) => (
          <span
            key={i}
            className={
              part.added
                ? 'rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                : part.removed
                  ? 'rounded bg-rose-100 text-rose-800 line-through dark:bg-rose-900/40 dark:text-rose-200'
                  : ''
            }
          >
            {part.value}
          </span>
        ))}
      </p>
    );
  };

  return (
    <section id="version-history" className="scroll-mt-24 rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900" dir={isRTL ? 'rtl' : 'ltr'}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <History className="h-5 w-5 shrink-0 text-slate-500" />
          <h2 className="truncate text-lg font-semibold">{t('versionHistory')}</h2>
          {!loading && <Badge variant="secondary">{versions.length}</Badge>}
        </div>
        <Button
          type="button"
          size="sm"
          variant={compareMode ? 'default' : 'outline'}
          onClick={() => setCompareMode((v) => !v)}
          aria-pressed={compareMode}
          disabled={versions.length < 2}
          className="w-full shrink-0 sm:w-auto"
        >
          <GitCompare className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
          {t('compareChanges')}
        </Button>
      </div>

      {versionsQuery.isError && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-3 text-sm text-destructive">
          {t('versionsLoadFailed')}
          <Button type="button" variant="outline" size="sm" onClick={() => void versionsQuery.refetch()}>{t('retry')}</Button>
        </div>
      )}
      {loading ? (
        <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
        </div>
      ) : versions.length === 0 ? (
        !versionsQuery.isError && <p className="py-8 text-center text-sm text-muted-foreground">{t('noVersionsYet')}</p>
      ) : (
        <ol className="relative space-y-3">
          <span className="absolute bottom-2 top-2 hidden w-px bg-slate-200 dark:bg-slate-700 sm:block" style={{ insetInlineStart: '11px' }} aria-hidden />
          {versions.map((version, index) => {
            const meta = actionMeta[version.action] || actionMeta.updated;
            const Icon = meta.icon;
            const isExpanded = expandedId === version.id;
            const isLatest = index === 0;
            const prev = compareMode ? versions[index + 1] : undefined;
            const changes = prev ? ([
              ['title', decodeHtmlEntities(prev.title), decodeHtmlEntities(version.title)],
              ['description', htmlToReadableText(prev.description), htmlToReadableText(version.description)],
              ['acceptanceCriteria', htmlToReadableText(prev.acceptance_criteria), htmlToReadableText(version.acceptance_criteria)],
              ['status', prev.status ? t(prev.status) : '', version.status ? t(version.status) : ''],
              ['priority', prev.priority ? t(prev.priority) : '', version.priority ? t(version.priority) : ''],
              ['tags', decodeHtmlEntities(prev.tags ?? ''), decodeHtmlEntities(version.tags ?? '')],
              ['estEffort', String(prev.estimated_effort ?? ''), String(version.estimated_effort ?? '')],
            ] as const).filter(([, from, to]) => from !== to) : [];
            const restoredFrom = version.action === 'restored'
              ? /^Restored from v(\d+)$/i.exec(version.change_note ?? '')
              : null;
            const changeNote = restoredFrom ? t('versionRestoredFrom', { n: restoredFrom[1] }) : version.change_note;
            return (
              <li key={version.id} className="relative sm:ps-8">
                <span className={`absolute top-1.5 hidden h-6 w-6 items-center justify-center rounded-full ring-4 ring-white dark:ring-slate-900 sm:flex ${meta.tone}`} style={{ insetInlineStart: 0 }}>
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-800/40">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : version.id)}
                      aria-expanded={isExpanded}
                      className="-ms-1 flex min-h-8 items-center gap-1.5 rounded-md px-1 py-0.5 text-sm font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    >
                      <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                      v{version.version_number}
                    </button>
                    <Badge className={`${meta.tone} border-0`}>{t(`versionAction_${version.action}` as any)}</Badge>
                    {isLatest && <Badge variant="outline">{t('current')}</Badge>}
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Clock className="h-3 w-3" />
                      {formatRelative(version.created_at)}
                    </span>
                    {version.author && (
                      <span className="text-xs text-muted-foreground">· {version.author.full_name || version.author.username}</span>
                    )}
                    <span className="flex-1" />
                    {canEdit && !isLatest && (
                      <Button type="button" size="sm" variant="ghost" className="h-8 px-2.5" onClick={() => setRestoreTarget(version)}>
                        <RotateCcw className={`h-3.5 w-3.5 ${isRTL ? 'ml-1' : 'mr-1'}`} />
                        {t('restore')}
                      </Button>
                    )}
                  </div>

                  {changeNote && (
                    <p className="mt-1 text-xs italic text-muted-foreground">{changeNote}</p>
                  )}

                  {compareMode && prev && (
                    <div className="mt-2 rounded-md border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900/60">
                      <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        {t('changesFromVersion', { n: prev.version_number })}
                      </p>
                      {changes.length ? changes.map(([label, from, to]) => (
                        <div key={label} className="mt-2">
                          <p className="text-xs font-semibold text-muted-foreground">{t(label)}</p>
                          {renderDiff(from, to)}
                        </div>
                      )) : <p className="text-xs italic text-muted-foreground">{t('noTextChanges')}</p>}
                    </div>
                  )}

                  {isExpanded && (
                    <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 text-sm dark:border-slate-700">
                      <div className="flex flex-wrap gap-2 text-xs">
                        <Badge variant="outline">{t('status')}: {version.status ? t(version.status) : '—'}</Badge>
                        <Badge variant="outline">{t('priority')}: {version.priority ? t(version.priority) : '—'}</Badge>
                        {version.estimated_effort != null && <Badge variant="outline">{t('estEffort')}: {version.estimated_effort}</Badge>}
                        {version.tags && <Badge variant="outline">{decodeHtmlEntities(version.tags)}</Badge>}
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-muted-foreground">{t('title')}</p>
                         <p dir="auto" style={PLAINTEXT_DIR}>{decodeHtmlEntities(version.title)}</p>
                      </div>
                      {version.description && (
                        <div>
                          <p className="text-xs font-semibold text-muted-foreground">{t('description')}</p>
                           <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground" dir="auto" style={PLAINTEXT_DIR}>{htmlToReadableText(version.description)}</p>
                        </div>
                      )}
                      {version.acceptance_criteria && (
                        <div>
                          <p className="text-xs font-semibold text-muted-foreground">{t('acceptanceCriteria')}</p>
                           <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground" dir="auto" style={PLAINTEXT_DIR}>{htmlToReadableText(version.acceptance_criteria)}</p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <AlertDialog open={restoreTarget !== null} onOpenChange={(open) => !open && !restoring && setRestoreTarget(null)}>
        <AlertDialogContent dir={isRTL ? 'rtl' : 'ltr'}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('restoreVersionTitle', { n: restoreTarget?.version_number ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('restoreVersionDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restoring}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); handleRestore(); }} disabled={restoring}>
              {restoring ? <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} /> : <RotateCcw className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />}
              {t('restore')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
