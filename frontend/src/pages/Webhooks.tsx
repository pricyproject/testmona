import { Fragment, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  History,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Webhook,
  XCircle,
} from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { webhooksAPI, getApiErrorMessage } from '@/lib/api';

interface WebhookRow {
  id: number;
  project_id: number;
  name: string;
  url: string;
  events: string[];
  is_active: boolean;
  created_at: string;
  updated_at?: string | null;
  last_delivery_status?: string | null;
  last_delivery_at?: string | null;
}

interface DeliveryRow {
  id: number;
  subscription_id: number;
  event: string;
  status: string;
  attempts: number;
  response_status?: number | null;
  response_body?: string | null;
  error?: string | null;
  payload?: unknown;
  delivered_at?: string | null;
  created_at: string;
  updated_at?: string | null;
}

// Private network and privileged port policies depend on server configuration.
const isValidWebhookUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (trimmed.length > 2048 || /[\s\\#]/.test(trimmed) || !/^https?:\/\/[^/?]/i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const authority = trimmed.split('/')[2].split('?')[0];
    return (
      Boolean(parsed.hostname) &&
      !/[@%]|:$/.test(authority) &&
      parsed.port !== '0'
    );
  } catch {
    return false;
  }
};

const STATUS_BADGE: Record<string, { variant: 'default' | 'destructive' | 'secondary' | 'outline'; tone: string }> = {
  success: { variant: 'default', tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' },
  failed: { variant: 'destructive', tone: '' },
  pending: { variant: 'secondary', tone: '' },
};

const EVENT_LABEL_KEYS: Record<string, string> = {
  'test_run.completed': 'webhookEventTestRunCompleted',
  'defect.created': 'webhookEventDefectCreated',
  'defect.updated': 'webhookEventDefectUpdated',
  ping: 'webhookEventPing',
};

const STATUS_LABEL_KEYS: Record<string, string> = {
  success: 'webhookStatusSuccess',
  failed: 'webhookStatusFailed',
  pending: 'webhookStatusPending',
};

interface FormErrors {
  name?: string;
  url?: string;
  events?: string;
}

export function Webhooks() {
  const { projectId } = useParams<{ projectId: string }>();
  return <ProjectWebhooks key={projectId} projectId={projectId} />;
}

function ProjectWebhooks({ projectId }: { projectId?: string }) {
  const navigate = useNavigate();
  const numericProjectId = projectId && /^\d+$/.test(projectId) && Number.isSafeInteger(Number(projectId))
    ? Number(projectId) : null;
  const { t } = useTranslation();
  const { formatDateTime } = useDateFormat();
  const formatWhen = (value?: string | null): string => (value ? formatDateTime(value) || '-' : '-');
  const { toast } = useToast();
  const eventLabel = (event: string): string => (EVENT_LABEL_KEYS[event] ? t(EVENT_LABEL_KEYS[event]) : event);
  const statusLabel = (status: string): string => (STATUS_LABEL_KEYS[status] ? t(STATUS_LABEL_KEYS[status]) : status);
  // Webhook subscriptions are project-admin config: create/edit/delete/ping/
  // redeliver all require manage_projects (not plain write).
  const { canManageProject, isPermissionsLoading } = useProjectPermissions(numericProjectId);

  const [hooks, setHooks] = useState<WebhookRow[]>([]);
  const [supportedEvents, setSupportedEvents] = useState<string[]>([]);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  const deliveriesSeqRef = useRef(0);
  const deliveryDialogSeq = useRef(0);

  const [formOpen, setFormOpen] = useState(false);
  const [editingHook, setEditingHook] = useState<WebhookRow | null>(null);
  const [formName, setFormName] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formEvents, setFormEvents] = useState<string[]>([]);
  const [formActive, setFormActive] = useState(true);
  const [formRotateSecret, setFormRotateSecret] = useState(false);
  const [formErrors, setFormErrors] = useState<FormErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [createdHookId, setCreatedHookId] = useState<number | null>(null);
  const [secretIsRotation, setSecretIsRotation] = useState(false);
  const [secretSaved, setSecretSaved] = useState(false);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<WebhookRow | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [busyToggleId, setBusyToggleId] = useState<number | null>(null);
  const [busyPingId, setBusyPingId] = useState<number | null>(null);

  const [deliveriesFor, setDeliveriesFor] = useState<WebhookRow | null>(null);
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [deliveriesError, setDeliveriesError] = useState<string | null>(null);
  const [deliveriesLimit, setDeliveriesLimit] = useState(50);
  const [isDeliveriesLoading, setIsDeliveriesLoading] = useState(false);
  const [busyDeliveryIds, setBusyDeliveryIds] = useState<Record<number, boolean>>({});
  const [expandedDeliveryId, setExpandedDeliveryId] = useState<number | null>(null);

  const loadEvents = async () => {
    setEventsLoading(true);
    setEventsError(null);
    try {
      const events = await webhooksAPI.supportedEvents();
      setSupportedEvents(Array.isArray(events) ? events : []);
    } catch (eventsErr) {
      setSupportedEvents([]);
      setEventsError(getApiErrorMessage(eventsErr, t('failedToLoadWebhookEvents')));
    } finally {
      setEventsLoading(false);
    }
  };

  const load = async () => {
    if (!numericProjectId) {
      setError(t('invalidProjectId'));
      setIsLoading(false);
      return;
    }
    const seq = ++loadSeqRef.current;
    setIsLoading(true);
    setError(null);
    const [hooksResult] = await Promise.allSettled([
      webhooksAPI.list(numericProjectId),
      loadEvents(),
    ]);
    if (seq !== loadSeqRef.current) return;
    if (hooksResult.status === 'fulfilled') {
      setHooks(Array.isArray(hooksResult.value) ? hooksResult.value : []);
    } else {
      setError(getApiErrorMessage(hooksResult.reason, t('failedToLoadWebhooks')));
    }
    setIsLoading(false);
  };

  useEffect(() => {
    load();
  }, [numericProjectId]);

  const resetForm = () => {
    setEditingHook(null);
    setFormName('');
    setFormUrl('');
    setFormEvents([]);
    setFormActive(true);
    setFormRotateSecret(false);
    setFormErrors({});
    setCreatedSecret(null);
    setCreatedHookId(null);
    setSecretIsRotation(false);
    setSecretSaved(false);
  };

  const openCreate = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEdit = (hook: WebhookRow) => {
    setEditingHook(hook);
    setFormName(hook.name);
    setFormUrl(hook.url);
    setFormEvents([...hook.events]);
    setFormActive(hook.is_active);
    setFormRotateSecret(false);
    setFormErrors({});
    setCreatedSecret(null);
    setCreatedHookId(null);
    setSecretIsRotation(false);
    setSecretSaved(false);
    setFormOpen(true);
  };

  const isFormDirty = (): boolean => {
    if (createdSecret) return false;
    if (editingHook) {
      return (
        formName.trim() !== editingHook.name ||
        formUrl.trim() !== editingHook.url ||
        formActive !== editingHook.is_active ||
        formRotateSecret ||
        formEvents.length !== editingHook.events.length ||
        formEvents.some((e) => !editingHook.events.includes(e))
      );
    }
    return Boolean(formName.trim() || formUrl.trim() || formEvents.length > 0 || !formActive);
  };

  const closeForm = () => {
    setFormOpen(false);
    resetForm();
  };

  const requestCloseForm = () => {
    // Never let the dialog vanish mid-submit or while the one-time secret
    // is on screen — both lose data irreversibly. The explicit Done button
    // is the only way out of the secret screen.
    if (isSubmitting || createdSecret) return;
    if (isFormDirty()) {
      setDiscardConfirmOpen(true);
      return;
    }
    closeForm();
  };

  const toggleEvent = (event: string) => {
    setFormEvents((prev) => (prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event]));
    setFormErrors((prev) => ({ ...prev, events: undefined }));
  };

  const validateForm = (): boolean => {
    const errors: FormErrors = {};
    if (!formName.trim()) errors.name = t('webhookNameRequired');
    else if (formName.trim().length > 120) errors.name = t('webhookFormIncomplete');
    if (!formUrl.trim() || !isValidWebhookUrl(formUrl)) errors.url = t('invalidWebhookUrl');
    if (formEvents.length === 0) errors.events = t('webhookEventsRequired');
    setFormErrors(errors);
    if (errors.name) document.getElementById('webhook-name')?.focus();
    else if (errors.url) document.getElementById('webhook-url')?.focus();
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async () => {
    if (!numericProjectId || isSubmitting) return;
    if (!validateForm()) return;
    setIsSubmitting(true);
    try {
      if (editingHook) {
        const updated = await webhooksAPI.update(numericProjectId, editingHook.id, {
          name: formName.trim(),
          url: formUrl.trim(),
          events: formEvents,
          is_active: formActive,
          rotate_secret: formRotateSecret,
        });
        const { secret: rotatedSecret, ...row } = (updated ?? {}) as WebhookRow & { secret?: string };
        setHooks((prev) => prev.map((h) => (h.id === editingHook.id ? {
          ...h, ...row, last_delivery_status: h.last_delivery_status, last_delivery_at: h.last_delivery_at,
        } : h)));
        if (rotatedSecret) {
          setCreatedSecret(rotatedSecret);
          setCreatedHookId(editingHook.id);
          setSecretIsRotation(true);
          setSecretSaved(false);
        } else {
          toast({ title: t('success') });
          closeForm();
        }
      } else {
        const created = await webhooksAPI.create(numericProjectId, {
          name: formName.trim(),
          url: formUrl.trim(),
          events: formEvents,
          is_active: formActive,
        });
        const { secret, ...row } = created as WebhookRow & { secret?: string };
        setCreatedSecret(secret ?? null);
        setCreatedHookId(row.id);
        setSecretIsRotation(false);
        setSecretSaved(false);
        setHooks((prev) => [row as WebhookRow, ...prev]);
      }
    } catch (err) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t(editingHook ? 'failedToUpdateWebhook' : 'failedToCreateWebhook')),
        variant: 'destructive',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleActive = async (hook: WebhookRow, nextActive: boolean) => {
    if (!numericProjectId || busyToggleId !== null) return;
    setBusyToggleId(hook.id);
    try {
      const updated = await webhooksAPI.update(numericProjectId, hook.id, { is_active: nextActive });
      setHooks((prev) => prev.map((h) => (h.id === hook.id ? { ...h, is_active: updated.is_active } : h)));
    } catch (err) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToUpdateWebhook')),
        variant: 'destructive',
      });
    } finally {
      setBusyToggleId(null);
    }
  };

  const handleDelete = async () => {
    if (!numericProjectId || !deleteTarget) return;
    setIsDeleting(true);
    try {
      await webhooksAPI.remove(numericProjectId, deleteTarget.id);
      setHooks((prev) => prev.filter((h) => h.id !== deleteTarget.id));
      toast({ title: t('success'), description: t('webhookDeleted') });
      setDeleteTarget(null);
    } catch (err) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToDeleteWebhook')),
        variant: 'destructive',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const updateSummary = (latest: DeliveryRow) => {
    setHooks((prev) => prev.map((hook) => hook.id === latest.subscription_id
      ? { ...hook, last_delivery_status: latest.status, last_delivery_at: latest.created_at }
      : hook));
  };

  const handleSendTest = async (hook: WebhookRow) => {
    if (!numericProjectId || !hook.is_active || busyPingId !== null) return;
    setBusyPingId(hook.id);
    try {
      updateSummary(await webhooksAPI.test(numericProjectId, hook.id));
      toast({ title: t('success'), description: t('webhookPingSent') });
    } catch (err) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToSendWebhookPing')),
        variant: 'destructive',
      });
    } finally {
      setBusyPingId(null);
    }
  };

  const fetchDeliveries = async (hook: WebhookRow, limit: number, silent = false) => {
    if (!numericProjectId) return;
    const seq = ++deliveriesSeqRef.current;
    if (!silent) {
      setIsDeliveriesLoading(true);
      setDeliveriesError(null);
    }
    try {
      const rows = await webhooksAPI.deliveries(numericProjectId, hook.id, limit);
      if (seq !== deliveriesSeqRef.current) return;
      setDeliveriesError(null);
      if (rows?.[0]) updateSummary(rows[0]);
      setDeliveries(Array.isArray(rows) ? rows : []);
    } catch (err) {
      if (seq !== deliveriesSeqRef.current) return;
      const message = getApiErrorMessage(err, t('failedToLoadWebhookDeliveries'));
      setDeliveriesError(message);
      if (!silent) {
        toast({ title: t('error'), description: message, variant: 'destructive' });
      }
    } finally {
      if (seq === deliveriesSeqRef.current && !silent) setIsDeliveriesLoading(false);
    }
  };

  const openDeliveries = async (hook: WebhookRow) => {
    if (!numericProjectId) return;
    ++deliveryDialogSeq.current;
    setDeliveriesFor(hook);
    setDeliveries([]);
    setDeliveriesError(null);
    setExpandedDeliveryId(null);
    setDeliveriesLimit(50);
    await fetchDeliveries(hook, 50);
  };

  // Keep a pending delivery's status live while the dialog is open.
  useEffect(() => {
    if (!deliveriesFor || isDeliveriesLoading || deliveriesError || !deliveries.some((d) => d.status === 'pending')) return;
    const timer = setTimeout(() => {
      void fetchDeliveries(deliveriesFor, deliveriesLimit, true);
    }, 3000);
    return () => clearTimeout(timer);
  }, [deliveriesFor, deliveriesLimit, deliveries, isDeliveriesLoading, deliveriesError]);

  useEffect(() => {
    if (!numericProjectId || deliveriesFor || !hooks.some((h) => h.last_delivery_status === 'pending')) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const rows: WebhookRow[] = await webhooksAPI.list(numericProjectId);
        if (!cancelled) setHooks(rows);
      } catch (err) {
        if (!cancelled) setError(getApiErrorMessage(err, t('failedToLoadWebhooks')));
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [hooks, deliveriesFor, numericProjectId]);

  const loadMoreDeliveries = async () => {
    if (!deliveriesFor) return;
    const nextLimit = Math.min(deliveriesLimit + 50, 200);
    setDeliveriesLimit(nextLimit);
    await fetchDeliveries(deliveriesFor, nextLimit);
  };

  const redeliver = async (delivery: DeliveryRow) => {
    if (!numericProjectId || !deliveriesFor || busyDeliveryIds[delivery.id]) return;
    const dialogSeq = deliveryDialogSeq.current;
    setBusyDeliveryIds((prev) => ({ ...prev, [delivery.id]: true }));
    try {
      const updated = await webhooksAPI.redeliver(numericProjectId, deliveriesFor.id, delivery.id);
      if (deliveries[0]?.id === delivery.id) updateSummary(updated);
      if (dialogSeq === deliveryDialogSeq.current) {
        ++deliveriesSeqRef.current;
        setIsDeliveriesLoading(false);
        setDeliveriesError(null);
        setDeliveries((prev) => prev.map((d) => (d.id === delivery.id ? updated : d)));
      }
      toast({ title: t('success'), description: t('webhookDeliveryQueued') });
    } catch (err) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToRedeliverWebhook')),
        variant: 'destructive',
      });
    } finally {
      setBusyDeliveryIds((prev) => ({ ...prev, [delivery.id]: false }));
    }
  };

  const copySecret = async () => {
    if (!createdSecret) return;
    try {
      await navigator.clipboard.writeText(createdSecret);
      setSecretSaved(true);
      toast({ title: t('copied'), description: t('webhookSecretCopied') });
      return;
    } catch {
      // Fallback for non-secure contexts where the Clipboard API is unavailable.
      try {
        const textarea = document.createElement('textarea');
        textarea.value = createdSecret;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        try {
          textarea.select();
          if (!document.execCommand('copy')) throw new Error('copy failed');
        } finally {
          textarea.remove();
        }
        setSecretSaved(true);
        toast({ title: t('copied'), description: t('webhookSecretCopied') });
        return;
      } catch {
        toast({ title: t('error'), description: t('failedToCopy'), variant: 'destructive' });
      }
    }
  };

  const showHttpWarning = formUrl.trim().toLowerCase().startsWith('http://');
  const createdHook = hooks.find((hook) => hook.id === createdHookId);
  const formTitle = createdSecret
    ? secretIsRotation
      ? t('webhookSecretRotated')
      : t('webhookCreated')
    : editingHook
      ? t('webhookEditWebhook')
      : t('createWebhook');
  const formDescription = createdSecret
    ? t('webhookSecretWarning')
    : editingHook
      ? t('webhookEditDescription')
      : t('createWebhookDescription');

  return (
    <div className="p-4 sm:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => navigate(`/projects/${projectId}`)} className="gap-1">
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
            {t('back')}
          </Button>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
              <Webhook className="h-5 w-5" />
              {t('webhooks')}
            </h1>
            <p className="text-sm text-muted-foreground">{t('webhooksSubtitle')}</p>
          </div>
        </div>
        {!isPermissionsLoading && canManageProject && (
          <Button onClick={openCreate} className="gap-2">
            <Plus className="h-4 w-4" />
            {t('createWebhook')}
          </Button>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('configuredWebhooks')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {error ? (
            <div className="p-6 space-y-3">
              <p className="text-sm text-destructive flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {error}
              </p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                <RefreshCw className="h-3.5 w-3.5 me-1.5" />
                {t('retry')}
              </Button>
            </div>
          ) : isLoading ? (
            <div className="p-6 space-y-2" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-10 rounded bg-muted animate-pulse" />
              ))}
            </div>
          ) : hooks.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <p className="text-sm text-muted-foreground">
                {!isPermissionsLoading && !canManageProject ? t('webhookNeedManage') : t('noWebhooksYet')}
              </p>
              {!isPermissionsLoading && canManageProject && (
                <Button size="sm" onClick={openCreate} className="gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  {t('createWebhook')}
                </Button>
              )}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('name')}</TableHead>
                  <TableHead>{t('url')}</TableHead>
                  <TableHead>{t('events')}</TableHead>
                  <TableHead>{t('webhookLastDelivery')}</TableHead>
                  <TableHead>{t('active')}</TableHead>
                  <TableHead className="text-end">{t('actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {hooks.map((hook) => (
                  <TableRow key={hook.id}>
                    <TableCell className="font-medium">{hook.name}</TableCell>
                    <TableCell>
                      <span dir="ltr" className="block text-left text-sm text-muted-foreground truncate max-w-[260px]" title={hook.url}>
                        {hook.url}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {hook.events.map((event) => (
                          <Badge key={event} variant="outline" className="text-xs" title={event}>
                            {eventLabel(event)}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell>
                      {hook.last_delivery_status ? (
                        <div className="space-y-0.5">
                          <Badge
                            variant={(STATUS_BADGE[hook.last_delivery_status] ?? STATUS_BADGE.pending).variant}
                            className={`text-xs ${(STATUS_BADGE[hook.last_delivery_status] ?? STATUS_BADGE.pending).tone}`}
                          >
                            {statusLabel(hook.last_delivery_status)}
                          </Badge>
                          <p className="text-[11px] text-muted-foreground">{formatWhen(hook.last_delivery_at)}</p>
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground">{t('webhookNever')}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={hook.is_active}
                        onCheckedChange={(value) => handleToggleActive(hook, value)}
                        disabled={!canManageProject || isPermissionsLoading || busyToggleId !== null}
                        aria-label={`${t('active')}: ${hook.name}`}
                      />
                    </TableCell>
                    <TableCell className="text-end">
                      <div className="flex justify-end gap-1">
                        {canManageProject && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openEdit(hook)}
                            title={t('webhookEditWebhook')}
                            aria-label={`${t('webhookEditWebhook')}: ${hook.name}`}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleSendTest(hook)}
                          title={t('webhookSendPing')}
                          aria-label={`${t('webhookSendPing')}: ${hook.name}`}
                          disabled={!canManageProject || isPermissionsLoading || !hook.is_active || busyPingId !== null}
                        >
                          {busyPingId === hook.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => openDeliveries(hook)}
                          title={t('webhookViewDeliveries')}
                          aria-label={`${t('webhookViewDeliveries')}: ${hook.name}`}
                        >
                          <History className="h-4 w-4" />
                        </Button>
                        {canManageProject && !isPermissionsLoading && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive hover:text-destructive"
                            onClick={() => setDeleteTarget(hook)}
                            title={t('delete')}
                            aria-label={`${t('delete')}: ${hook.name}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Create / Edit dialog (and post-create secret reveal) */}
      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          if (open) setFormOpen(true);
          else requestCloseForm();
        }}
      >
        <DialogContent
          className="max-w-lg"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && !createdSecret && !isSubmitting) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          onInteractOutside={(e) => {
            if (isSubmitting || createdSecret) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (isSubmitting || createdSecret) e.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>{formTitle}</DialogTitle>
            <DialogDescription>{formDescription}</DialogDescription>
          </DialogHeader>

          {createdSecret ? (
            <div className="space-y-4 py-2">
              <Alert>
                <ShieldCheck className="h-4 w-4" />
                <AlertTitle>{t('webhookSecretTitle')}</AlertTitle>
                <AlertDescription>{t('webhookSecretBody')}</AlertDescription>
              </Alert>
              <div className="rounded-lg border bg-muted p-3">
                <code className="break-all font-mono text-sm select-all">{createdSecret}</code>
              </div>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={secretSaved} onCheckedChange={(v) => setSecretSaved(v === true)} />
                {t('webhookSavedSecret')}
              </label>
              <div className="flex flex-wrap gap-2 justify-end">
                <Button variant="outline" onClick={copySecret} className="gap-2">
                  <Copy className="h-4 w-4" />
                  {t('copy')}
                </Button>
                {createdHook?.is_active && canManageProject && (
                  <Button
                    variant="outline"
                    onClick={() => handleSendTest(createdHook)}
                    disabled={busyPingId !== null}
                    className="gap-2"
                  >
                    {busyPingId === createdHookId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                    {t('webhookSendPing')}
                  </Button>
                )}
                <Button onClick={closeForm} disabled={!secretSaved}>
                  {t('done')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="space-y-4 py-2">
                <div className="space-y-2">
                  <Label htmlFor="webhook-name">{t('name')}</Label>
                  <Input
                    id="webhook-name"
                    value={formName}
                    onChange={(e) => {
                      setFormName(e.target.value);
                      setFormErrors((prev) => ({ ...prev, name: undefined }));
                    }}
                    placeholder={t('webhookNamePlaceholder')}
                    maxLength={120}
                    aria-invalid={Boolean(formErrors.name)}
                    aria-describedby={formErrors.name ? 'webhook-name-error' : undefined}
                    autoFocus
                  />
                  {formErrors.name && (
                    <p id="webhook-name-error" className="text-xs text-destructive">
                      {formErrors.name}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="webhook-url">{t('url')}</Label>
                  <Input
                    id="webhook-url"
                    type="url"
                    dir="ltr"
                    value={formUrl}
                    onChange={(e) => {
                      setFormUrl(e.target.value);
                      setFormErrors((prev) => ({ ...prev, url: undefined }));
                    }}
                    placeholder={t('webhookUrlPlaceholder')}
                    aria-invalid={Boolean(formErrors.url)}
                    aria-describedby={formErrors.url ? 'webhook-url-error' : undefined}
                  />
                  {formErrors.url && (
                    <p id="webhook-url-error" className="text-xs text-destructive">
                      {formErrors.url}
                    </p>
                  )}
                  {!formErrors.url && showHttpWarning && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      {t('webhookHttpWarning')}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="webhook-events-label">{t('events')}</Label>
                    {supportedEvents.length > 0 && (
                      <div className="flex gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-xs"
                          onClick={() => {
                            setFormEvents([...supportedEvents]);
                            setFormErrors((prev) => ({ ...prev, events: undefined }));
                          }}
                        >
                          {t('selectAll')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-xs"
                          onClick={() => setFormEvents([])}
                        >
                          {t('deselectAll')}
                        </Button>
                      </div>
                    )}
                  </div>
                  <div
                    id="webhook-events-label"
                    className="rounded-lg border p-3 space-y-2"
                    aria-invalid={Boolean(formErrors.events)}
                    aria-describedby={formErrors.events ? 'webhook-events-error' : undefined}
                  >
                    {eventsLoading ? (
                      <p className="text-xs text-muted-foreground flex items-center gap-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t('loading')}
                      </p>
                    ) : supportedEvents.length === 0 ? (
                      <div className="space-y-2">
                        <p className={`text-xs ${eventsError ? 'text-destructive' : 'text-muted-foreground'}`}>
                          {eventsError || t('webhookNoEventsAvailable')}
                        </p>
                        {eventsError && (
                          <Button type="button" size="sm" variant="outline" onClick={() => void loadEvents()}>
                            <RefreshCw className="h-3.5 w-3.5 me-1.5" />
                            {t('retry')}
                          </Button>
                        )}
                      </div>
                    ) : (
                      supportedEvents.map((event) => (
                        <label key={event} htmlFor={`webhook-event-${event}`} className="flex items-center gap-2 text-sm cursor-pointer">
                          <Checkbox
                            id={`webhook-event-${event}`}
                            checked={formEvents.includes(event)}
                            onCheckedChange={() => toggleEvent(event)}
                          />
                          <span>{eventLabel(event)}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 text-xs" dir="ltr">
                            {event}
                          </code>
                        </label>
                      ))
                    )}
                  </div>
                  {formErrors.events && (
                    <p id="webhook-events-error" className="text-xs text-destructive">
                      {formErrors.events}
                    </p>
                  )}
                </div>
                {editingHook && (
                  <label className="flex items-center gap-2 rounded-lg border p-3 text-sm cursor-pointer">
                    <Checkbox checked={formRotateSecret} onCheckedChange={(v) => setFormRotateSecret(v === true)} />
                    <span>
                      <span className="font-medium">{t('webhookRotateSecret')}</span>
                      <span className="block text-xs text-muted-foreground">{t('webhookSecretWarning')}</span>
                    </span>
                  </label>
                )}
                <div className="flex items-center justify-between rounded-lg border p-3">
                  <div>
                    <p className="text-sm font-medium">{t('active')}</p>
                    <p className="text-xs text-muted-foreground">{t('webhookActiveHelp')}</p>
                  </div>
                  <Switch checked={formActive} onCheckedChange={setFormActive} aria-label={t('active')} />
                </div>
              </div>
              <DialogFooter className="gap-2">
                <span className="text-[11px] text-muted-foreground me-auto hidden sm:block">{t('webhookCtrlEnterHint')}</span>
                <Button variant="outline" onClick={requestCloseForm} disabled={isSubmitting}>
                  {t('cancel')}
                </Button>
                <Button
                  onClick={handleSubmit}
                  disabled={isSubmitting || Boolean(eventsError) || supportedEvents.length === 0 || eventsLoading}
                >
                  {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin me-2" /> : null}
                  {editingHook ? t('save') : t('createWebhook')}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Discard unsaved changes confirmation */}
      <AlertDialog open={discardConfirmOpen} onOpenChange={(open) => !open && setDiscardConfirmOpen(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('webhookDiscardChangesTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('webhookDiscardChangesDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setDiscardConfirmOpen(false);
                closeForm();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t('discard')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete confirmation */}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && !isDeleting && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteWebhook')}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget ? t('deleteWebhookConfirm', { name: deleteTarget.name }) : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleDelete();
              }}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Deliveries viewer */}
      <Dialog open={Boolean(deliveriesFor)} onOpenChange={(open) => {
        if (open) return;
        ++deliveryDialogSeq.current;
        ++deliveriesSeqRef.current;
        setDeliveriesFor(null);
      }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t('webhookDeliveries')}</DialogTitle>
            <DialogDescription>
              {deliveriesFor?.name}
              {deliveriesFor && (
                <span dir="ltr" className="block text-left text-xs truncate max-w-full mt-0.5">
                  {deliveriesFor.url}
                </span>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="outline"
              disabled={isDeliveriesLoading || !deliveriesFor}
              onClick={() => deliveriesFor && void fetchDeliveries(deliveriesFor, deliveriesLimit)}
              className="gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isDeliveriesLoading ? 'animate-spin' : ''}`} />
              {t('webhookRefresh')}
            </Button>
          </div>
          {isDeliveriesLoading ? (
            <div className="p-6 space-y-2" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-10 rounded bg-muted animate-pulse" />
              ))}
            </div>
          ) : deliveriesError ? (
            <div className="p-6 space-y-3">
              <p className="text-sm text-destructive flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {deliveriesError}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => deliveriesFor && void fetchDeliveries(deliveriesFor, deliveriesLimit)}
              >
                <RefreshCw className="h-3.5 w-3.5 me-1.5" />
                {t('retry')}
              </Button>
            </div>
          ) : deliveries.length === 0 ? (
            <div className="p-6 text-sm text-muted-foreground text-center">{t('noWebhookDeliveriesYet')}</div>
          ) : (
            <>
              <div className="max-h-[60vh] overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('webhookDeliveryStatus')}</TableHead>
                      <TableHead>{t('event')}</TableHead>
                      <TableHead>{t('webhookAttempts')}</TableHead>
                      <TableHead>{t('webhookResponse')}</TableHead>
                      <TableHead>{t('created')}</TableHead>
                      <TableHead className="text-end">{t('actions')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {deliveries.map((delivery) => {
                      const tone = STATUS_BADGE[delivery.status] || STATUS_BADGE.pending;
                      const expanded = expandedDeliveryId === delivery.id;
                      const canRedeliver =
                        canManageProject && !isPermissionsLoading && delivery.status === 'failed' && deliveriesFor?.is_active;
                      return (
                        <Fragment key={delivery.id}>
                          <TableRow>
                            <TableCell>
                              <Badge variant={tone.variant} className={`gap-1 text-xs ${tone.tone}`}>
                                {delivery.status === 'success' && <CheckCircle2 className="h-3 w-3" />}
                                {delivery.status === 'failed' && <XCircle className="h-3 w-3" />}
                                {delivery.status === 'pending' && <Activity className="h-3 w-3 animate-pulse" />}
                                {statusLabel(delivery.status)}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <code className="text-xs" dir="ltr" title={delivery.event}>
                                {eventLabel(delivery.event)}
                              </code>
                            </TableCell>
                            <TableCell className="text-sm">{delivery.attempts}</TableCell>
                            <TableCell className="text-sm">
                              {delivery.response_status != null ? (
                                <span>
                                  HTTP {delivery.response_status}
                                  {delivery.error && <span className="block text-xs text-destructive max-w-[220px] truncate" title={delivery.error}>{delivery.error}</span>}
                                </span>
                              ) : (
                                delivery.error || '-'
                              )}
                            </TableCell>
                            <TableCell className="text-sm text-muted-foreground">{formatWhen(delivery.created_at)}</TableCell>
                            <TableCell className="text-end">
                              <div className="flex justify-end gap-1">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setExpandedDeliveryId(expanded ? null : delivery.id)}
                                  aria-expanded={expanded}
                                  aria-label={t('webhookDeliveryDetails')}
                                  title={t('webhookDeliveryDetails')}
                                >
                                  {t('webhookDeliveryDetails')}
                                </Button>
                                {canRedeliver && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => redeliver(delivery)}
                                    disabled={Boolean(busyDeliveryIds[delivery.id])}
                                  >
                                    {busyDeliveryIds[delivery.id] ? <Loader2 className="h-4 w-4 animate-spin" /> : t('redeliver')}
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                          {expanded && (
                            <TableRow>
                              <TableCell colSpan={6} className="bg-muted/40">
                                <div className="space-y-3 text-sm py-1">
                                  <div>
                                    <p className="font-medium text-xs text-muted-foreground mb-1">{t('webhookPayload')}</p>
                                    <pre dir="ltr" className="text-left text-xs overflow-x-auto whitespace-pre-wrap break-all rounded bg-background border p-2 max-h-48 overflow-y-auto">
                                      {JSON.stringify(delivery.payload ?? {}, null, 2)}
                                    </pre>
                                  </div>
                                  {delivery.response_body && (
                                    <div>
                                      <p className="font-medium text-xs text-muted-foreground mb-1">{t('webhookResponseBody')}</p>
                                      <pre dir="ltr" className="text-left text-xs overflow-x-auto whitespace-pre-wrap break-all rounded bg-background border p-2 max-h-48 overflow-y-auto">
                                        {delivery.response_body}
                                      </pre>
                                    </div>
                                  )}
                                  {delivery.error && (
                                    <p className="text-destructive text-xs break-all">
                                      {delivery.error}
                                    </p>
                                  )}
                                  <p className="text-xs text-muted-foreground">
                                    {t('webhookDeliveredAt')}: {formatWhen(delivery.delivered_at)}
                                  </p>
                                </div>
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              {deliveries.length >= deliveriesLimit && deliveriesLimit < 200 && (
                <div className="pt-3 flex justify-center">
                  <Button size="sm" variant="outline" onClick={loadMoreDeliveries} disabled={isDeliveriesLoading}>
                    {t('loadMore')}
                  </Button>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
