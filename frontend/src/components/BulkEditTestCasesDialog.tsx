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
import { TagChipInput } from '@/components/TestCases/TagChipInput';

const UNCHANGED = '__unchanged__';

interface PriorityOption {
  value: string;
  label: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ids: number[];
  projectId: number | null;
  priorityOptions: PriorityOption[];
  testTypeOptions?: PriorityOption[];
  /** Show the section field when the project has sections to move into. */
  allowSectionChange?: boolean;
  sectionOptions?: PriorityOption[];
  onApplied: (result: { updated: number; skipped_ids: number[] }) => void;
}

export function BulkEditTestCasesDialog({
  open,
  onOpenChange,
  ids,
  projectId,
  priorityOptions,
  testTypeOptions,
  allowSectionChange = false,
  sectionOptions = [],
  onApplied,
}: Props) {
  const { t, isRTL } = useTranslation();
  const { toast } = useToast();

  const [section, setSection] = useState(UNCHANGED);
  const [priority, setPriority] = useState(UNCHANGED);
  const [status, setStatus] = useState(UNCHANGED);
  const [testType, setTestType] = useState(UNCHANGED);
  const [addTags, setAddTags] = useState<string[]>([]);
  const [removeTags, setRemoveTags] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      // Reset fields when the dialog closes so the next open starts clean.
      setSection(UNCHANGED);
      setPriority(UNCHANGED);
      setStatus(UNCHANGED);
      setTestType(UNCHANGED);
      setAddTags([]);
      setRemoveTags([]);
    }
  }, [open]);

  const types = testTypeOptions ?? [
    { value: 'manual', label: t('manual') },
    { value: 'automated', label: t('automated') },
  ];

  const statusOptions = [
    { value: 'active', label: t('active') },
    { value: 'inactive', label: t('inactive') },
    { value: 'archived', label: t('archived') },
    { value: 'draft', label: t('draft') },
  ];

  const handleApply = async () => {
    if (isSubmitting || ids.length === 0) return;
    const payload: Parameters<typeof bulkAPI.testCases>[0] = { ids };
    if (allowSectionChange && section !== UNCHANGED) {
      const sectionId = Number(section);
      if (!Number.isInteger(sectionId) || sectionId <= 0) {
        toast({
          title: t('error'),
          description: t('bulkEditFailed'),
          variant: 'destructive',
        });
        return;
      }
      payload.section_id = sectionId;
    }
    if (priority !== UNCHANGED) payload.priority = priority;
    if (status !== UNCHANGED) payload.status = status;
    if (testType !== UNCHANGED) payload.test_type = testType;
    if (addTags.length) payload.add_tags = addTags;
    if (removeTags.length) payload.remove_tags = removeTags;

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
      const result = await bulkAPI.testCases(payload);
      onApplied(result);
      toast({
        title: t(result.updated === 0 ? 'error' : result.skipped_ids.length ? 'partialSuccess' : 'success'),
        variant: result.updated === 0 ? 'destructive' : undefined,
        description: t('bulkEditApplied', { count: String(result.updated) })
          + (result.skipped_ids.length > 0 ? ` · ${t('bulkSkippedCount', { count: String(result.skipped_ids.length) })}` : ''),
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

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleApply();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!isSubmitting) onOpenChange(next); }}>
      <DialogContent isRTL={isRTL} onKeyDown={handleKeyDown}>
        <DialogHeader>
          <DialogTitle>{t('bulkEditTitle', { count: String(ids.length) })}</DialogTitle>
          <DialogDescription>{t('bulkEditDescription')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {allowSectionChange && (
            <div className="space-y-2">
              <Label>{t('section')}</Label>
              <Select value={section} onValueChange={setSection}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNCHANGED}>{t('bulkUnchanged')}</SelectItem>
                  {sectionOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-2">
            <Label>{t('priority')}</Label>
            <Select value={priority} onValueChange={setPriority}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCHANGED}>{t('bulkUnchanged')}</SelectItem>
                {priorityOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>{t('status')}</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCHANGED}>{t('bulkUnchanged')}</SelectItem>
                {statusOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>{t('testType')}</Label>
            <Select value={testType} onValueChange={setTestType}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCHANGED}>{t('bulkUnchanged')}</SelectItem>
                {types.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>{t('bulkAddTags')}</Label>
            <TagChipInput projectId={projectId} value={addTags} onChange={setAddTags} placeholder={t('bulkTagsPlaceholder')} />
          </div>

          <div className="space-y-2">
            <Label>{t('bulkRemoveTags')}</Label>
            <TagChipInput projectId={projectId} value={removeTags} onChange={setRemoveTags} placeholder={t('bulkTagsPlaceholder')} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>{t('cancel')}</Button>
          <Button onClick={handleApply} disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            {t('applyToSelected', { count: String(ids.length) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
