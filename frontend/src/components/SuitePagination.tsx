import { Button } from '@/components/ui/button';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from '@/hooks/useTranslation';

export function SuitePagination({ page, size, total, onChange }: {
  page: number; size: number; total: number; onChange: (page: number) => void;
}) {
  const { t } = useTranslation();
  const pages = Math.ceil(total / size);
  if (pages <= 1) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span role="status">{t('showingRange', {
        start: (page - 1) * size + 1, end: Math.min(page * size, total), total,
      })}</span>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" aria-label={t('previousPage')} disabled={page === 1} onClick={() => onChange(page - 1)}>
          <ChevronRight className="size-4 ltr:rotate-180" />
        </Button>
        {t('pageOf', { current: page, total: pages })}
        <Button size="sm" variant="outline" aria-label={t('nextPage')} disabled={page === pages} onClick={() => onChange(page + 1)}>
          <ChevronRight className="size-4 rtl:rotate-180" />
        </Button>
      </div>
    </div>
  );
}
