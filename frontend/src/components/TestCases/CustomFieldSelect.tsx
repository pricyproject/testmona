import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslation } from '@/hooks/useTranslation';
import { parseCustomFieldOptions } from '@/lib/api';
import { normalizeCustomFieldValue } from '@/lib/customFieldValidation';
import type { CustomFieldDefinition } from '@/types';

interface Props {
  id: string;
  field: CustomFieldDefinition;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  disabled?: boolean;
  triggerRef?: (element: HTMLButtonElement | null) => void;
}

export function CustomFieldSelect({ id, field, value, onChange, error, disabled, triggerRef }: Props) {
  const { t, isRTL } = useTranslation();
  const current = normalizeCustomFieldValue(field, value);
  const choices = field.field_type === 'boolean'
    ? [{ value: 'true', label: t('yes') }, { value: 'false', label: t('no') }]
    : parseCustomFieldOptions(field.options).map(option => ({ value: option, label: option }));
  // Keep the clear action distinct even if a real option is named "__none__".
  const encode = (option: string) => `value:${option}`;
  return (
    <Select value={current ? encode(current) : ''} disabled={disabled} dir={isRTL ? 'rtl' : 'ltr'}
      onValueChange={next => onChange(next === 'clear' ? '' : next.slice('value:'.length))}>
      <SelectTrigger id={id} ref={triggerRef} aria-required={field.is_required}
        aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}>
        <SelectValue placeholder={field.description || t('notSet')} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="clear">{t('clearValue')}</SelectItem>
        {current && !choices.some(option => option.value === current) && (
          <SelectItem value={encode(current)} disabled>{current} ({t('customFieldInvalidValue')})</SelectItem>
        )}
        {choices.map(option => (
          <SelectItem key={option.value} value={encode(option.value)}>{option.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
