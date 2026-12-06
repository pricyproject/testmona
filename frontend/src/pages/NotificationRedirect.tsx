import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { resolveNotificationTarget } from '@/lib/notificationNavigation';
import { useTranslation } from '@/hooks/useTranslation';
import { parsePositiveQueryNumber } from '@/lib/urlState';
import type { Notification } from '@/types';

/**
 * Landing route for notification deep-links sent in emails / Slack (``/n/:id``).
 *
 * Email channels can't run the client-side route resolution the bell uses, so
 * they link here: we fetch the notification, mark it read, resolve its in-app
 * target with the same shared logic, and redirect — falling back to the Work
 * Inbox so a link is never a dead end.
 */
export function NotificationRedirect() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fallback = (messageKey: string) => {
      navigate('/inbox', { replace: true, state: { notificationRedirectError: messageKey } });
    };
    const go = async () => {
      const notificationId = parsePositiveQueryNumber(id);
      if (!notificationId) {
        fallback('notificationRedirectInvalid');
        return;
      }
      try {
        const { data } = await api.get<Notification>(`/notifications/${notificationId}`, { signal });
        try {
          await api.put(`/notifications/${notificationId}`, { is_read: true }, { signal });
          if (!signal.aborted) window.dispatchEvent(new CustomEvent('notifications:refresh'));
        } catch (error) {
          if (!signal.aborted) console.warn('Failed to mark notification as read:', error);
        }
        if (signal.aborted) return;
        const target = await resolveNotificationTarget(data, signal);
        if (signal.aborted) return;
        if (target) navigate(target, { replace: true });
        else fallback('notificationRedirectUnavailable');
      } catch (error) {
        if (signal.aborted) return;
        console.error('Failed to open notification:', error);
        fallback('notificationRedirectUnavailable');
      }
    };
    void go();
    return () => controller.abort();
  }, [id, navigate]);

  return (
    <div className="flex min-h-[40vh] items-center justify-center gap-2 text-muted-foreground">
      <Loader2 className="h-5 w-5 animate-spin" />
      <span>{t('loading')}</span>
    </div>
  );
}
