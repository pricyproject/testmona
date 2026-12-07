import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, BellRing, Loader2, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { getApiErrorMessage, watchAPI } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { WatchEntityType } from '@/types';

interface Props {
  entityType: WatchEntityType;
  entityId: number;
  /** Compact icon-only rendering for tight toolbars. */
  size?: 'sm' | 'icon';
}

/**
 * Watch / unwatch toggle for any watchable entity (doc, requirement, defect, test
 * case, test plan). Watchers are notified when the entity changes; for versioned
 * entities the alert deep-links to the version-history diff, otherwise to the
 * entity itself.
 */
export function WatchButton({ entityType, entityId, size = 'sm' }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const userId = useAuthStore((state) => state.user?.id);
  const queryClient = useQueryClient();
  const queryKey = ['entity-watch', userId, entityType, entityId] as const;
  const watchQuery = useQuery({
    queryKey,
    queryFn: ({ signal }) => watchAPI.get(entityType, entityId, signal),
    enabled: userId != null,
  });
  const updateWatch = useMutation({
    mutationFn: async ({ key, watching }: { key: typeof queryKey; watching: boolean }) => {
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      const [, , type, id] = key;
      return watching ? watchAPI.watch(type, id) : watchAPI.unwatch(type, id);
    },
    onSuccess: (status, { key }) => {
      queryClient.setQueryData(key, status);
      toast({
        title: status.watching ? t('watchEnabledTitle') : t('watchDisabledTitle'),
        description: status.watching ? t('watchEnabledDesc') : t('watchDisabledDesc'),
      });
    },
    onError: (error, { key }) => {
      toast({ title: t('error'), description: getApiErrorMessage(error, t('watchUpdateFailed')), variant: 'destructive' });
      void queryClient.invalidateQueries({ queryKey: key, exact: true });
    },
  });
  if (userId == null) return null;

  const watching = watchQuery.data?.watching;
  const count = watchQuery.data?.watcher_count ?? 0;
  const busy = watchQuery.isFetching || updateWatch.isPending;
  const failed = watchQuery.isError;
  const Icon = busy ? Loader2 : failed ? RotateCw : watching ? BellRing : BellOff;
  const label = t(failed ? 'retry' : watching ? 'watching' : 'watch');

  return (
    <Button
      type="button"
      variant={watching ? 'default' : 'outline'}
      size={size}
      onClick={() => {
        if (busy) return;
        if (failed) void watchQuery.refetch();
        else if (watching !== undefined) updateWatch.mutate({ key: queryKey, watching: !watching });
      }}
      disabled={busy || (!watchQuery.data && !failed)}
      title={t(failed ? 'watchStatusLoadFailed' : watching ? 'watchDisabledDesc' : 'watchEnabledDesc')}
      aria-label={size === 'icon' ? label : undefined}
      aria-pressed={failed ? undefined : watching}
    >
      <Icon className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
      {size === 'sm' && label}
      {size === 'sm' && !failed && count > 0 && (
        <span className="rounded-full bg-black/10 px-1.5 text-xs dark:bg-white/15">{count}</span>
      )}
    </Button>
  );
}
