import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { bulkAPI, getApiErrorMessage } from '@/lib/api';

const UNCHANGED = '__unchanged__';
const CLEAR_ASSIGNEE = '__clear__';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ids: number[];
  statusOptions: Array<{ value: string; label: string }>;
  severityOptions: Array<{ value: string; label: string }>;
  priorityOptions: Array<{ value: string; label: string }>;
  userOptions: Array<{ value: string; label: string }>;
  onApplied: (result: { updated: number; skipped_ids: number[] }) => void;
}

export function BulkEditDefectsDialog({
  open,
  onOpenChange,
  ids,
  statusOptions,
  severityOptions,
  priorityOptions,
  userOptions,
  onApplied,
}: Props) {
  const { t, isRTL } = useTranslation();
  const { toast } = useToast();

  const [status, setStatus] = useState(UNCHANGED);
  const [severity, setSeverity] = useState(UNCHANGED);
  const [priority, setPriority] = useState(UNCHANGED);
  const [assignee, setAssignee] = useState(UNCHANGED);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Snapshot the target ids when the dialog opens: the live selection can be
  // pruned by a background refetch while the dialog is up, which would
  // otherwise silently change what gets edited.
  const [targetIds, setTargetIds] = useState<number[]>([]);

  useEffect(() => {
    if (open) setTargetIds([...ids]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) {
      setStatus(UNCHANGED);
      setSeverity(UNCHANGED);
      setPriority(UNCHANGED);
      setAssignee(UNCHANGED);
    }
  }, [open]);

  const handleApply = async () => {
    if (isSubmitting || targetIds.length === 0) return;
    if (status === 'closed') {
      toast({
        title: t('error'),
        description: t('bulkCloseNeedsResolution'),
        variant: 'destructive',
      });
      return;
    }
    const payload: Parameters<typeof bulkAPI.defects>[0] = { ids: targetIds };
    if (status !== UNCHANGED) payload.status = status;
    if (severity !== UNCHANGED) payload.severity = severity;
    if (priority !== UNCHANGED) payload.priority = priority;
    if (assignee === CLEAR_ASSIGNEE) {
      payload.clear_assignee = true;
    } else if (assignee !== UNCHANGED) {
      const id = Number(assignee);
      if (Number.isInteger(id) && id > 0) {
        payload.assigned_to = id;
      } else {
        // A member row without a usable id must not silently drop the
        // assignee change and then claim nothing was selected.
        toast({ title: t('error'), description: t('bulkEditFailed'), variant: 'destructive' });
        return;
      }
    }

    if (Object.keys(payload).length <= 1) {
      toast({
        title: t('error'),
        description: t('bulkNoFieldsSelected'),
        variant: 'destructive',
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await bulkAPI.defects(payload);
      onApplied(result);
      const skippedCount = result.skipped_ids?.length ?? 0;
      toast({
        title: t('success'),
        description: t('bulkEditApplied', { count: String(result.updated) })
          + (skippedCount > 0 ? ` · ${t('bulkSkippedCount', { count: String(skippedCount) })}` : ''),
      });
      onOpenChange(false);
    } catch (err) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('bulkEditFailed')),
        variant: 'destructive',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Ctrl/Cmd+Enter submits; a bare Enter would fire while picking a value in a
  // Select and apply the edit before the user is done choosing.
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!isSubmitting) void handleApply();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && isSubmitting) return; onOpenChange(next); }}>
      <DialogContent isRTL={isRTL} onKeyDown={handleKeyDown}>
        <DialogHeader>
          <DialogTitle>{t('bulkEditTitle', { count: String(targetIds.length) })}</DialogTitle>
          <DialogDescription>{t('bulkEditDescription')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <Label htmlFor="bulk-defect-status">{t('status')}</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger id="bulk-defect-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCHANGED}>{t('bulkUnchanged')}</SelectItem>
                {statusOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="bulk-defect-severity">{t('severity')}</Label>
            <Select value={severity} onValueChange={setSeverity}>
              <SelectTrigger id="bulk-defect-severity"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCHANGED}>{t('bulkUnchanged')}</SelectItem>
                {severityOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="bulk-defect-priority">{t('priority')}</Label>
            <Select value={priority} onValueChange={setPriority}>
              <SelectTrigger id="bulk-defect-priority"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCHANGED}>{t('bulkUnchanged')}</SelectItem>
                {priorityOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="bulk-defect-assignee">{t('assignedTo')}</Label>
            <Select value={assignee} onValueChange={setAssignee}>
              <SelectTrigger id="bulk-defect-assignee"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCHANGED}>{t('bulkUnchanged')}</SelectItem>
                <SelectItem value={CLEAR_ASSIGNEE}>{t('bulkClearAssignee')}</SelectItem>
                {userOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>{t('cancel')}</Button>
          <Button onClick={handleApply} disabled={isSubmitting || targetIds.length === 0}>
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin me-2" /> : null}
            {t('applyToSelected', { count: String(targetIds.length) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
