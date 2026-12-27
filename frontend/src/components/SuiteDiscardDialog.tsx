import { useRef } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useTranslation } from '@/hooks/useTranslation';

export function SuiteDiscardDialog({ open, onDecision }: {
  open: boolean; onDecision: (discard: boolean) => void;
}) {
  const { t } = useTranslation();
  const previousFocus = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onDecision(false); }}>
      <DialogContent
        className="sm:max-w-[420px]"
        onOpenAutoFocus={() => {
          previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          if (!previousFocus.current?.isConnected) return;
          event.preventDefault();
          previousFocus.current.focus();
        }}
      >
        <DialogHeader className="pe-5">
          <DialogTitle>{t('unsavedChangesTitle')}</DialogTitle>
          <DialogDescription>{t('unsavedChangesModalMessage')}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onDecision(false)}>{t('keepEditingModal')}</Button>
          <Button variant="destructive" onClick={() => onDecision(true)}>{t('discardChangesModal')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
