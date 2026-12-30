import { parseCustomFieldOptions } from '@/lib/api';
import type { CustomFieldDefinition } from '@/types';

type Translate = (key: string, params?: Record<string, unknown>) => string;

const MAX_FIELD_LENGTH = 10000;

export function normalizeCustomFieldValue(field: CustomFieldDefinition, raw?: string | null): string {
  const value = raw ?? '';
  switch (field.field_type) {
    case 'boolean': return value.trim().toLowerCase();
    case 'select': return value.trim();
    case 'multiselect': return formatMultiSelectValues(parseMultiSelectValues(value, field));
    default: return value;
  }
}

export function caseFieldPayload(
  fields: CustomFieldDefinition[],
  valueFor: (field: CustomFieldDefinition) => string | null | undefined,
  initial?: Record<number, string>,
): Record<number, string | null> {
  const changes: Record<number, string | null> = {};
  for (const field of fields) {
    const raw = valueFor(field) ?? '';
    if (initial && raw === (initial[field.id] ?? '')) continue;
    const value = normalizeCustomFieldValue(field, raw);
    changes[field.id] = value.trim() ? value : null;
  }
  return changes;
}

export const parseMultiSelectValues = (value: string | undefined | null, field?: CustomFieldDefinition): string[] => {
  if (!value) return [];
  const trimmed = value.trim();
  if (trimmed.startsWith('[')) {
    if (field && parseCustomFieldOptions(field.options).includes(trimmed)) return [trimmed];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map((item) => String(item).trim()).filter(Boolean)));
      }
    } catch {
      // Fall back to comma-separated legacy serialization.
    }
  }
  return Array.from(new Set(trimmed.split(',').map((item) => item.trim()).filter(Boolean)));
};

export const formatMultiSelectValues = (values: string[]): string =>
  Array.from(new Set(values.map((value) => value.trim()).filter(Boolean))).join(', ');

/**
 * Single frontend validator for custom-field values, mirroring the backend
 * rules in `validate_custom_field_value`: trimmed text length, full-match
 * regex, finite numbers with bounds, ISO dates with bounds, select
 * membership, and multiselect option membership + selection counts.
 * Returns '' when valid.
 */
export function getCustomFieldValidationError(
  field: CustomFieldDefinition,
  rawValue: string | undefined | null,
  t: Translate,
): string {
  const value = normalizeCustomFieldValue(field, rawValue);
  const trimmed = value.trim();
  const rules = field.validation_rules || {};
  const name = field.name;
  const length = Array.from(value).length;
  if (length > MAX_FIELD_LENGTH) return t('customFieldValueTooLong', { field: name, max: MAX_FIELD_LENGTH });

  if (field.field_type === 'boolean') {
    if (trimmed === '') {
      return field.is_required ? t('fieldRequired', { field: name }) : '';
    }
    return ['true', 'false'].includes(trimmed.toLowerCase())
      ? ''
      : t('customFieldPatternMismatch', { field: name });
  }

  if (trimmed === '') {
    return field.is_required ? t('fieldRequired', { field: name }) : '';
  }

  const options = parseCustomFieldOptions(field.options);

  if (field.field_type === 'multiselect' || field.field_type === 'select') {
    const selected = field.field_type === 'multiselect' ? parseMultiSelectValues(value, field) : [trimmed];
    if (options.length > 0) {
      const invalid = selected.filter((option) => !options.includes(option));
      if (invalid.length > 0) {
        return t('fieldMustBeOneOf', { field: name, options: options.join(', ') });
      }
    }
    if (typeof rules.min_length === 'number' && selected.length < rules.min_length) {
      return t('customFieldTooFewOptions', { field: name, min: rules.min_length });
    }
    if (typeof rules.max_length === 'number' && selected.length > rules.max_length) {
      return t('customFieldTooManyOptions', { field: name, max: rules.max_length });
    }
    return '';
  }

  if (field.field_type === 'text') {
    const textLength = trimmed === value ? length : Array.from(trimmed).length;
    if (typeof rules.min_length === 'number' && textLength < rules.min_length) {
      return t('customFieldValueTooShort', { field: name, min: rules.min_length });
    }
    if (typeof rules.max_length === 'number' && textLength > rules.max_length) {
      return t('customFieldValueTooLong', { field: name, max: rules.max_length });
    }
    if (typeof rules.regex_pattern === 'string' && rules.regex_pattern) {
      try {
        if (!new RegExp(`^(?:${rules.regex_pattern})$`).test(trimmed)) {
          return t('customFieldPatternMismatch', { field: name });
        }
      } catch {
        return t('customFieldInvalidRegex');
      }
    }
    return '';
  }

  if (field.field_type === 'number') {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
      return t('fieldMustBeValidNumber', { field: name });
    }
    if (rules.integer_only && !Number.isInteger(num)) {
      return t('customFieldMustBeInteger', { field: name });
    }
    if (typeof rules.min_value === 'number' && num < rules.min_value) {
      return t('customFieldValueTooSmall', { field: name, min: rules.min_value });
    }
    if (typeof rules.max_value === 'number' && num > rules.max_value) {
      return t('customFieldValueTooLarge', { field: name, max: rules.max_value });
    }
    return '';
  }

  if (field.field_type === 'date') {
    const dateValue = parseCustomFieldDate(trimmed);
    if (!Number.isFinite(dateValue)) {
      return t('customFieldInvalidDate', { field: name });
    }
    if (typeof rules.min_date === 'string' && rules.min_date) {
      const minTime = parseCustomFieldDate(rules.min_date);
      if (!Number.isNaN(minTime) && dateValue < minTime) {
        return t('customFieldDateTooEarly', { field: name, date: rules.min_date.slice(0, 10) });
      }
    }
    if (typeof rules.max_date === 'string' && rules.max_date) {
      const maxTime = parseCustomFieldDate(rules.max_date);
      if (!Number.isNaN(maxTime) && dateValue > maxTime) {
        return t('customFieldDateTooLate', { field: name, date: rules.max_date.slice(0, 10) });
      }
    }
    const now = Date.now();
    if (rules.future_only && dateValue <= now) {
      return t('customFieldFutureDate', { field: name });
    }
    if (rules.past_only && dateValue >= now) {
      return t('customFieldPastDate', { field: name });
    }
    return '';
  }

  return '';
}

// Date.parse rolls invalid calendar dates into the next month and interprets
// timestamps without an offset in local time. The server treats them as UTC.
export function parseCustomFieldDate(value: string): number {
  const iso = value.trim();
  const day = iso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(iso)
    || day.startsWith('0000')) return NaN;
  const parsedDay = Date.parse(day);
  if (!Number.isFinite(parsedDay) || new Date(parsedDay).toISOString().slice(0, 10) !== day) return NaN;
  if (iso === day) return parsedDay;
  if (Number(iso.slice(11, 13)) >= 24) return NaN;
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`);
}
