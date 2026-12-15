import { parseCustomFieldOptions } from '@/lib/api';
import type { CustomFieldDefinition } from '@/types';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export const parseMultiSelectValues = (value: string | undefined | null): string[] => {
  if (!value) return [];
  const trimmed = value.trim();
  if (trimmed.startsWith('[')) {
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
  const value = rawValue ?? '';
  const trimmed = value.trim();
  const rules = field.validation_rules || {};
  const name = field.name;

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

  if (field.field_type === 'select' && options.length > 0 && !options.includes(trimmed)) {
    return t('fieldMustBeOneOf', { field: name, options: options.join(', ') });
  }

  if (field.field_type === 'multiselect') {
    const selected = parseMultiSelectValues(value);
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
    if (typeof rules.min_length === 'number' && trimmed.length < rules.min_length) {
      return t('customFieldValueTooShort', { field: name, min: rules.min_length });
    }
    if (typeof rules.max_length === 'number' && trimmed.length > rules.max_length) {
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
    if (!Number.isFinite(num)) {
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
    const dateValue = Date.parse(trimmed);
    if (Number.isNaN(dateValue)) {
      return t('customFieldInvalidDate', { field: name });
    }
    if (typeof rules.min_date === 'string' && rules.min_date) {
      const minTime = Date.parse(rules.min_date.slice(0, 10));
      if (!Number.isNaN(minTime) && dateValue < minTime) {
        return t('customFieldDateTooEarly', { field: name, date: rules.min_date.slice(0, 10) });
      }
    }
    if (typeof rules.max_date === 'string' && rules.max_date) {
      const maxTime = Date.parse(rules.max_date.slice(0, 10));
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
