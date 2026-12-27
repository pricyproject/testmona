import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronRight, FileText, Folder, Loader2, RotateCcw, Save, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { CustomFieldDefinition, TestCase } from '@/types';
import { ImportDuplicateMode, ImportMappedTestCaseRow, ImportProgressPhase, ImportTestCasesResult, parseCustomFieldOptions } from '@/lib/api';
import { getCustomFieldValidationError as validateCustomFieldValueShared, parseMultiSelectValues, formatMultiSelectValues } from '@/lib/customFieldValidation';

interface ImportPreviewProps {
  file: File;
  testSuiteId: number;
  sectionId?: number;
  customFields: CustomFieldDefinition[];
  onConfirm: (
    validatedData: ImportMappedTestCaseRow[],
    options: { duplicateMode: ImportDuplicateMode; dryRun: boolean; filename?: string; idempotencyKey?: string; onProgress: (progress: ImportProgressState) => void },
  ) => Promise<ImportTestCasesResult>;
  onCancel: () => void;
  onChooseFile: () => void;
  onPendingChange: (pending: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
  sections?: Array<{ id: string; name: string; parentId?: string; children?: Array<{ id: string; name: string; parentId?: string }> }>;
  existingTestCases?: Pick<TestCase, 'id' | 'title' | 'reference' | 'custom_field_values'>[];
}

interface ParsedRow {
  id: string;
  rowNumber: number;
  originalData: Record<string, string>;
  data: Record<string, string>;
  isEdited: boolean;
}

interface ValidatedRow extends ParsedRow {
  missingRequired: boolean;
  customFieldError: boolean;
  errors: string[];
  warnings: string[];
  isValid: boolean;
}

interface ColumnMapping {
  csvColumn: string;
  targetField: string;
  customFieldId?: number;
  confidence?: number;
}

interface ImportProgressState {
  phase: ImportProgressPhase | 'idle' | 'parsing';
  currentChunk?: number;
  totalChunks?: number;
  processedRows?: number;
  totalRows?: number;
  message?: string;
}

interface DuplicateInfo {
  isDuplicate: boolean;
  existingId?: number;
  duplicateInImport: boolean;
  effectiveAction: ImportDuplicateMode;
  suggestedTitle?: string;
}

interface CsvParseResult {
  headers: string[];
  rows: Record<string, string>[];
  errors: string[];
  warnings: string[];
}

type IssueFilter = 'all' | 'invalid' | 'duplicates' | 'warnings' | 'missing_required' | 'custom_field_errors';
type BulkEditableField = 'priority' | 'section_id' | 'created_at';

const IGNORE_FIELD = '__ignore__';
const CREATED_AT_COLUMN = 'created_at';
const MAX_PREVIEW_ROWS = 5000;
const PREVIEW_PAGE_SIZE = 10;
const READONLY_EXPORT_COLUMNS = new Set(['id', 'test_suite_id', 'updated_at']);
const PRIORITY_VALUES = ['low', 'lowest', 'l', 'minor', 'trivial', 'medium', 'med', 'm', 'normal', 'regular', 'high', 'h', 'major', 'important', 'critical', 'crit', 'c', 'urgent', 'blocker'];
const TEST_TYPE_VALUES = ['manual', 'm', 'automated', 'auto', 'a', 'smoke', 's', 'regression', 'reg', 'r', 'integration', 'int', 'i', 'security', 'sec', 'performance', 'perf', 'p', 'usability', 'ux', 'compatibility', 'compat', 'exploratory', 'expl'];
const COMPACT_STANDARD_FIELDS = new Set(['priority', 'test_type', 'status', 'section_id', 'order_index', 'is_multistep', 'created_at']);
const MAX_MULTISTEP_PREVIEW_STEPS = 200;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

const STANDARD_FIELDS = [
  { key: 'title', labelKey: 'title', required: true, type: 'text' },
  { key: 'description', labelKey: 'description', required: false, type: 'textarea' },
  { key: 'preconditions', labelKey: 'preconditions', required: false, type: 'textarea' },
  { key: 'steps', labelKey: 'testSteps', required: false, type: 'textarea' },
  { key: 'expected_result', labelKey: 'expectedResult', required: false, type: 'textarea' },
  { key: 'test_type', labelKey: 'testType', required: false, type: 'select', options: ['manual', 'automated', 'smoke', 'regression', 'integration', 'security', 'performance', 'usability', 'compatibility', 'exploratory'] },
  { key: 'priority', labelKey: 'priority', required: false, type: 'select', options: ['low', 'medium', 'high', 'critical'] },
  { key: 'status', labelKey: 'status', required: false, type: 'select', options: ['active', 'inactive', 'archived'] },
  { key: 'reference', labelKey: 'reference', required: false, type: 'text' },
  { key: 'external_key', labelKey: 'externalKey', required: false, type: 'text' },
  { key: 'tags', labelKey: 'tags', required: false, type: 'text' },
  { key: 'section_id', labelKey: 'section', required: false, type: 'number' },
  { key: 'order_index', labelKey: 'orderIndex', required: false, type: 'number' },
  { key: 'is_multistep', labelKey: 'fieldIsMultistep', required: false, type: 'boolean' },
  { key: 'multistep_data', labelKey: 'multistepData', required: false, type: 'textarea' },
  { key: 'created_at', labelKey: 'created', required: false, type: 'datetime-local' },
] as const;

type StandardFieldKey = typeof STANDARD_FIELDS[number]['key'];

const FIELD_ALIASES: Record<string, string[]> = {
  title: ['title', 'name', 'testcase', 'test case', 'case title', 'summary'],
  description: ['description', 'desc', 'details'],
  preconditions: ['preconditions', 'precondition', 'pre cond', 'setup', 'prerequisite', 'prerequisites'],
  steps: ['steps', 'step', 'test steps', 'procedure', 'actions', 'action'],
  expected_result: ['expected result', 'expected', 'result', 'outcome'],
  test_type: ['test type', 'type', 'category', 'test_type'],
  priority: ['priority', 'prio', 'severity', 'urgency'],
  status: ['status', 'state'],
  reference: ['reference', 'ref', 'requirement', 'ticket', 'issue'],
  external_key: ['external key', 'external_key', 'external id', 'external_id'],
  tags: ['tags', 'tag', 'labels', 'label'],
  section_id: ['section id', 'section_id', 'folder id'],
  order_index: ['order index', 'order', 'sort order', 'order_index'],
  is_multistep: ['is multistep', 'multi step', 'multistep', 'is_multistep'],
  multistep_data: ['multistep data', 'test case steps', 'test steps json', 'multistep_data'],
  created_at: ['created', 'created at', 'creation time', 'created_at'],
};

const normalizeHeader = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
const normalizeTitle = (value: string) => value.toLowerCase().trim();

const getDefaultCreatedAt = () => {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60 * 1000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 16);
};

const getImportedCopyTitle = (title: string, usedTitles: Set<string>, counters: Map<string, number>, today: string) => {
  const key = normalizeTitle(title);
  let counter = counters.get(key) ?? 1;
  let candidate: string;
  do {
    const suffix = ` (Imported ${today}${counter === 1 ? '' : ` ${counter}`})`;
    candidate = `${title}${suffix}`;
    counter++;
  } while (usedTitles.has(normalizeTitle(candidate)));
  counters.set(key, counter);
  return candidate;
};

const isValidDateTime = (value: string) => {
  if (!value.trim()) {
    return true;
  }
  const date = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(date).toISOString().startsWith(date);
};

const flattenSections = (sections: ImportPreviewProps['sections'] = []) => {
  const flattened: Array<{ id: string; name: string; depth: number }> = [];

  const walk = (items: NonNullable<ImportPreviewProps['sections']>, depth: number) => {
    items.forEach((section) => {
      flattened.push({ id: section.id, name: section.name, depth });
      if (section.children?.length) {
        walk(section.children, depth + 1);
      }
    });
  };

  walk(sections, 0);
  return flattened;
};

const parseCSVText = (text: string, t: (key: any, params?: Record<string, string | number>) => string): CsvParseResult => {
  const source = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        field += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === ',' && !inQuotes) {
      row.push(field.trim());
      field = '';
      continue;
    }

    if ((char === '\n' || char === '\r') && !inQuotes) {
      if (char === '\r' && next === '\n') {
        index += 1;
      }
      row.push(field.trim());
      if (row.some((value) => value.trim() !== '')) {
        records.push(row);
        if (records.length > MAX_PREVIEW_ROWS + 1) {
          row = [];
          field = '';
          break;
        }
      }
      row = [];
      field = '';
      continue;
    }

    field += char;
  }

  if (inQuotes) {
    errors.push(t('importCsvUnclosedQuote'));
  }

  row.push(field.trim());
  if (row.some((value) => value.trim() !== '')) {
    records.push(row);
  }

  if (records.length === 0) {
    return { headers: [], rows: [], errors: [t('importCsvEmptyFile')], warnings };
  }

  if (records.length === 1) errors.push(t('importNoValidRows'));
  const extraValues = records.findIndex((record) => record.length > records[0].length && record.slice(records[0].length).some(Boolean));
  if (extraValues !== -1) errors.push(t('importCsvExtraValues', { row: extraValues + 1 }));
  if (errors.length) return { headers: [], rows: [], errors, warnings };
  const seenHeaders = new Set<string>();
  const headerCounters = new Map<string, number>();
  const headers = records[0].map((header, index) => {
    const fallback = header || `Column ${index + 1}`;
    let name = fallback;
    let count = headerCounters.get(fallback) ?? 1;
    while (seenHeaders.has(name)) name = `${fallback} (${++count})`;
    headerCounters.set(fallback, count);
    seenHeaders.add(name);
    if (name !== fallback) warnings.push(t('importCsvDuplicateColumnRenamed', { column: fallback, renamed: name }));
    return name;
  });

  const rows = records.slice(1, MAX_PREVIEW_ROWS + 1).map((record) => {
    const item: Record<string, string> = Object.create(null);
    headers.forEach((header, index) => {
      item[header] = record[index] ?? '';
    });
    return item;
  });

  if (records.length - 1 > MAX_PREVIEW_ROWS) {
    warnings.push(t('importCsvRowLimit', { count: MAX_PREVIEW_ROWS }));
  }

  return { headers, rows, errors, warnings };
};

const validateMultistepData = (value: string, t: (key: any, params?: Record<string, string | number>) => string): string[] => {
  if (!value.trim()) {
    return [];
  }

  try {
    const steps = JSON.parse(value);
    if (!Array.isArray(steps)) {
      return [t('importMultistepMustBeArray')];
    }
    if (steps.length > MAX_MULTISTEP_PREVIEW_STEPS) {
      return [t('importMultistepTooManySteps', { count: MAX_MULTISTEP_PREVIEW_STEPS })];
    }

    const errors: string[] = [];
    steps.forEach((step, index) => {
      if (!step || typeof step !== 'object' || Array.isArray(step)) {
        errors.push(t('importMultistepStepMustBeObject', { row: index + 1 }));
        return;
      }

      const stepNumber = Number((step as Record<string, unknown>).step_number ?? index + 1);
      if (!Number.isInteger(stepNumber) || stepNumber <= 0) {
        errors.push(t('importMultistepInvalidStepNumber', { row: index + 1 }));
      }
      if (!String((step as Record<string, unknown>).action || '').trim()) {
        errors.push(t('importMultistepActionRequired', { row: index + 1 }));
      }
      if (!String((step as Record<string, unknown>).expected_result || '').trim()) {
        errors.push(t('importMultistepExpectedRequired', { row: index + 1 }));
      }
      const data = (step as Record<string, unknown>).data;
      if (data !== undefined && data !== null && (typeof data !== 'object' || Array.isArray(data))) {
        errors.push(t('importMultistepDataMustBeObject', { row: index + 1 }));
      }
    });
    return errors;
  } catch {
    return [t('importMultistepInvalidJson')];
  }
};

export function ImportPreview({ file, testSuiteId, sectionId, customFields, onConfirm, onCancel, onChooseFile, onPendingChange, onDirtyChange, sections = [], existingTestCases = [] }: ImportPreviewProps) {
  const { t, isRTL } = useTranslation();
  const { toast } = useToast();
  const [step, setStep] = useState<'mapping' | 'preview'>('mapping');
  const [availableColumns, setAvailableColumns] = useState<string[]>([]);
  const [parsedRows, setParsedRows] = useState<ParsedRow[]>([]);
  const [columnMapping, setColumnMapping] = useState<ColumnMapping[]>([]);
  const [selectedSectionId, setSelectedSectionId] = useState<string>(sectionId?.toString() || 'none');
  const [issueFilter, setIssueFilter] = useState<IssueFilter>('all');
  const [editingRow, setEditingRow] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const stepRef = useRef<HTMLDivElement>(null);
  const [bulkEditField, setBulkEditField] = useState<BulkEditableField>('priority');
  const [bulkEditValue, setBulkEditValue] = useState('medium');
  const [showBulkEdit, setShowBulkEdit] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [isParsing, setIsParsing] = useState(true);
  const [duplicateMode, setDuplicateMode] = useState<ImportDuplicateMode>('skip_duplicates');
  const [rowActions, setRowActions] = useState<Record<string, ImportDuplicateMode>>({});
  const [progress, setProgress] = useState<ImportProgressState>({ phase: 'idle' });
  const [lastResult, setLastResult] = useState<ImportTestCasesResult | null>(null);
  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const customFieldsRef = useRef(customFields);
  customFieldsRef.current = customFields;
  const autoMapColumnsRef = useRef<(headers: string[]) => ColumnMapping[]>(() => []);
  const csvReadFailedMessageRef = useRef(t('importCsvReadFailed'));
  const tRef = useRef(t);
  tRef.current = t;
  const retryKey = useRef<{ storageKey: string; key: string; createdAt: number; fingerprint: string } | null>(null);
  const importPending = useRef(false);

  useEffect(() => {
    csvReadFailedMessageRef.current = t('importCsvReadFailed');
  }, [t]);

  const sectionOptions = useMemo(() => flattenSections(sections), [sections]);
  const sectionIdSet = useMemo(() => new Set(sectionOptions.map((section) => section.id)), [sectionOptions]);
  const mappingByColumn = useMemo(() => new Map(columnMapping.map((mapping) => [mapping.csvColumn, mapping])), [columnMapping]);
  const mappingPresetKey = useMemo(() => `test-case-import-mapping:${testSuiteId}:${file.name.split('.').pop()?.toLowerCase() || 'csv'}`, [file.name, testSuiteId]);
  const idempotencyStorageKey = `test-case-import-idempotency:${testSuiteId}:${sectionId ?? ''}:${file.name}:${file.size}:${file.lastModified}`;
  const fieldTypeByColumn = useMemo(() => {
    const next = new Map<string, string>();
    columnMapping.forEach((mapping) => {
      if (!mapping.targetField) {
        next.set(mapping.csvColumn, 'text');
        return;
      }
      if (mapping.targetField === 'custom_field') {
        next.set(mapping.csvColumn, customFields.find((field) => field.id === mapping.customFieldId)?.field_type || 'text');
        return;
      }
      next.set(mapping.csvColumn, STANDARD_FIELDS.find((field) => field.key === mapping.targetField)?.type || 'text');
    });
    return next;
  }, [columnMapping, customFields]);

  const autoMapColumns = useCallback((headers: string[]): ColumnMapping[] => {
    const usedStandardFields = new Set<string>();
    const usedCustomFieldIds = new Set<number>();

    const customNames = (field: CustomFieldDefinition) =>
      [field.name, field.slug || ''].map(normalizeHeader).filter(Boolean);
    const standardAliases = (key: string) => (FIELD_ALIASES[key] || [key]).map(normalizeHeader);

    return headers.map((column) => {
      const normalizedColumn = normalizeHeader(column.replace(/ \(\d+\)$/, ''));
      if (!normalizedColumn || READONLY_EXPORT_COLUMNS.has(normalizedColumn.replace(/ /g, '_'))) {
        return { csvColumn: column, targetField: '' };
      }

      // 1) Exact matches win (custom or standard) so a field named e.g.
      // "Test" cannot hijack the test_type column via substring matching.
      const exactCustom = customFields.find(
        (field) => !usedCustomFieldIds.has(field.id) && customNames(field).includes(normalizedColumn),
      );
      if (exactCustom) {
        usedCustomFieldIds.add(exactCustom.id);
        return { csvColumn: column, targetField: 'custom_field', customFieldId: exactCustom.id, confidence: 95 };
      }
      for (const field of STANDARD_FIELDS) {
        if (usedStandardFields.has(field.key)) continue;
        if (standardAliases(field.key).includes(normalizedColumn)) {
          usedStandardFields.add(field.key);
          return { csvColumn: column, targetField: field.key, confidence: 100 };
        }
      }

      // 2) Partial custom match (unused fields only).
      const partialCustom = customFields.find(
        (field) => !usedCustomFieldIds.has(field.id)
          && customNames(field).some((name) => name.includes(normalizedColumn) || normalizedColumn.includes(name)),
      );
      if (partialCustom) {
        usedCustomFieldIds.add(partialCustom.id);
        return { csvColumn: column, targetField: 'custom_field', customFieldId: partialCustom.id, confidence: 75 };
      }

      // 3) Partial standard match.
      for (const field of STANDARD_FIELDS) {
        if (usedStandardFields.has(field.key)) continue;
        if (standardAliases(field.key).some((alias) => normalizedColumn.includes(alias))) {
          usedStandardFields.add(field.key);
          return { csvColumn: column, targetField: field.key, confidence: 75 };
        }
      }

      return { csvColumn: column, targetField: '' };
    });
  }, [customFields]);

  autoMapColumnsRef.current = autoMapColumns;

  useEffect(() => {
    let cancelled = false;
    let parseTimer: ReturnType<typeof setTimeout> | undefined;
    const reader = new FileReader();
    setIsParsing(true);
    setAvailableColumns([]);
    setParsedRows([]);
    setColumnMapping([]);
    setProgress({ phase: 'parsing', message: tRef.current('importPhaseParsing') });
    setLastResult(null);
    setRowActions({});
    setIssueFilter('all');
    setPreviewPage(1);

    reader.onload = (event) => {
      const text = String(event.target?.result || '');
      parseTimer = setTimeout(() => {
        if (cancelled) return;
        const result = parseCSVText(text, tRef.current);
        const headers = result.headers;
        setAvailableColumns(headers);
        setParsedRows(result.rows.map((row, index) => {
          return {
            id: `row-${index + 2}`,
            rowNumber: index + 2,
            originalData: row,
            data: row,
            isEdited: false,
          };
        }));
        let nextMapping = autoMapColumnsRef.current(headers);
        try {
          const savedMappings = JSON.parse(localStorage.getItem(mappingPresetKey) || '[]') as ColumnMapping[];
          if (Array.isArray(savedMappings)) {
            nextMapping = nextMapping.map((mapping) => {
              const saved = savedMappings.find((item) => item.csvColumn === mapping.csvColumn);
              if (!saved) return mapping;
              if (saved.targetField === '') return { csvColumn: mapping.csvColumn, targetField: '' };
              const customFieldExists = saved.targetField !== 'custom_field' || customFieldsRef.current.some((field) => field.id === saved.customFieldId);
              const standardFieldExists = saved.targetField === 'custom_field' || STANDARD_FIELDS.some((field) => field.key === saved.targetField);
              return customFieldExists && standardFieldExists ? { ...mapping, ...saved, confidence: undefined } : mapping;
            });
          }
        } catch {
          // Ignore corrupt mapping presets and fall back to smart auto-mapping.
        }
        setColumnMapping(nextMapping);
        setParseErrors(result.errors);
        setParseWarnings(result.warnings);
        setStep('mapping');
        setIsParsing(false);
        setProgress({ phase: 'validating', processedRows: result.rows.length, totalRows: result.rows.length, message: tRef.current('importPhaseValidating') });
      }, 0);
    };
    reader.onerror = () => {
      if (cancelled) return;
      setParseErrors([csvReadFailedMessageRef.current]);
      setParseWarnings([]);
      setAvailableColumns([]);
      setParsedRows([]);
      setColumnMapping([]);
      setIsParsing(false);
    };
    reader.readAsText(file);

    return () => {
      cancelled = true;
      if (parseTimer) clearTimeout(parseTimer);
      if (reader.readyState === FileReader.LOADING) reader.abort();
    };
  }, [file, mappingPresetKey]);

  useEffect(() => {
    if (isParsing || columnMapping.length === 0) {
      return;
    }

    try {
      localStorage.setItem(mappingPresetKey, JSON.stringify(columnMapping.map(({ csvColumn, targetField, customFieldId }) => ({ csvColumn, targetField, customFieldId }))));
    } catch {
      // Mapping presets are a convenience only; import should continue if storage is unavailable.
    }
  }, [columnMapping, isParsing, mappingPresetKey]);

  const titleMapped = useMemo(() => columnMapping.some((mapping) => mapping.targetField === 'title'), [columnMapping]);
  const duplicateMappedFields = useMemo(() => {
    const counts = new Map<string, number>();
    columnMapping.forEach((mapping) => {
      if (!mapping.targetField) {
        return;
      }
      const key = mapping.targetField === 'custom_field' ? `custom_${mapping.customFieldId}` : mapping.targetField;
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return Array.from(counts.entries()).filter(([, count]) => count > 1).map(([field]) => field);
  }, [columnMapping]);
  const hasDuplicateMappedFields = duplicateMappedFields.length > 0;
  const lowConfidenceMappings = useMemo(() => (
    columnMapping.filter((mapping) => mapping.targetField && mapping.confidence !== undefined && mapping.confidence < 90)
  ), [columnMapping]);
  const unmappedRequiredCustomFields = useMemo(() => {
    const mappedIds = new Set(
      columnMapping.filter((mapping) => mapping.targetField === 'custom_field').map((mapping) => mapping.customFieldId),
    );
    return customFields.filter((field) => field.is_required && !field.default_value && !mappedIds.has(field.id));
  }, [columnMapping, customFields]);

  const validateRow = useCallback((row: ParsedRow): ValidatedRow => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const mappedValues = new Map<string, string>();

    columnMapping.forEach((mapping) => {
      if (!mapping.targetField) {
        return;
      }
      const key = mapping.targetField === 'custom_field' ? `custom_${mapping.customFieldId}` : mapping.targetField;
      if (mappedValues.has(key)) {
        return;
      }
      mappedValues.set(key, row.data[mapping.csvColumn]?.trim() || '');
    });

    const title = mappedValues.get('title') || '';
    if (hasDuplicateMappedFields) {
      errors.push(t('importDuplicateMappedFields'));
    }
    if (!title.trim()) {
      errors.push(t('importTitleRequired'));
    } else if (title.trim().length > 255) {
      errors.push(t('importTitleTooLong'));
    }

    const priority = mappedValues.get('priority');
    if (priority && !PRIORITY_VALUES.includes(priority.toLowerCase().trim())) {
      errors.push(t('importInvalidPriority', { value: priority }));
    }

    const testType = mappedValues.get('test_type');
    if (testType && !TEST_TYPE_VALUES.includes(testType.toLowerCase().trim())) {
      errors.push(t('importInvalidTestType', { value: testType }));
    }

    const status = mappedValues.get('status');
    if (status && !['active', 'inactive', 'archived'].includes(status.toLowerCase().trim())) {
      errors.push(t('importInvalidStatus', { value: status }));
    }

    const reference = mappedValues.get('reference');
    if (reference && reference.trim().length > 255) {
      errors.push(t('importReferenceTooLong'));
    }

    const tags = mappedValues.get('tags');
    if (tags && tags.trim().length > 500) {
      errors.push(t('importTagsTooLong'));
    }

    const orderIndex = mappedValues.get('order_index');
    if (orderIndex && (!Number.isSafeInteger(Number(orderIndex)) || Number(orderIndex) < 0)) {
      errors.push(t('importInvalidOrderIndex', { value: orderIndex }));
    }

    const rowSectionId = mappedValues.get('section_id');
    if (rowSectionId && (!Number.isInteger(Number(rowSectionId)) || Number(rowSectionId) <= 0)) {
      errors.push(t('importInvalidSectionId', { value: rowSectionId }));
    } else if (rowSectionId && !sectionIdSet.has(String(Number(rowSectionId)))) {
      errors.push(t('importSectionNotInCurrentSuite', { value: rowSectionId }));
    }

    const isMultistep = mappedValues.get('is_multistep');
    if (isMultistep && !['true', 'false', '1', '0', 'yes', 'no'].includes(isMultistep.toLowerCase().trim())) {
      errors.push(t('importInvalidBoolean', { value: isMultistep }));
    }
    const multistepData = mappedValues.get('multistep_data') || '';
    const isMultistepEnabled = isMultistep ? ['true', '1', 'yes'].includes(isMultistep.toLowerCase().trim()) : false;
    if (isMultistepEnabled && multistepData.trim()) {
      errors.push(...validateMultistepData(multistepData, t));
    }

    if ((mappedValues.get('external_key')?.length ?? 0) > 255) {
      errors.push(t('customFieldValueTooLong', { field: t('externalKey'), max: 255 }));
    }
    if (!isValidDateTime(mappedValues.get(CREATED_AT_COLUMN) || '')) {
      errors.push(t('customFieldInvalidDate', { field: t('created') }));
    }
    let missingRequired = !title;
    const standardErrors = errors.length;
    customFields.forEach((field) => {
      const rawValue = mappedValues.get(`custom_${field.id}`) || '';
      // A configured default satisfies a required field (backend applies it).
      const value = rawValue.trim() ? rawValue : (field.default_value ?? '');
      if (field.is_required && !value.trim()) missingRequired = true;

      if (field.field_type === 'boolean') {
        // CSV booleans accept the wider import set; prepareImportRows
        // canonicalizes them to true/false for the API.
        if (field.is_required && !value.trim()) {
          errors.push(t('fieldRequired', { field: field.name }));
        } else if (value.trim() && !['true', 'false', 'yes', 'no', '1', '0', 'on', 'off'].includes(value.trim().toLowerCase())) {
          errors.push(t('importInvalidBoolean', { value: rawValue }));
        }
        return;
      }

      const validationError = validateCustomFieldValueShared(field, value, t);
      if (validationError) {
        errors.push(validationError);
      }
    });

    if (!priority) {
      warnings.push(t('importDefaultPriorityWarning'));
    }
    if (!testType) {
      warnings.push(t('importDefaultTestTypeWarning'));
    }

    return { ...row, errors, warnings, missingRequired, customFieldError: errors.length > standardErrors, isValid: errors.length === 0 };
  }, [columnMapping, customFields, hasDuplicateMappedFields, sectionIdSet, t]);

  // Edits replace only the changed row. Reuse validation until its rules change.
  const validateCached = useMemo(() => {
    const cache = new WeakMap<ParsedRow, ValidatedRow>();
    return (row: ParsedRow) => {
      const cached = cache.get(row);
      if (cached) return cached;
      const validated = validateRow(row);
      cache.set(row, validated);
      return validated;
    };
  }, [validateRow]);
  const validatedRows = useMemo(() => step === 'preview' ? parsedRows.map(validateCached) : [], [step, parsedRows, validateCached]);

  const stats = useMemo(() => {
    const total = parsedRows.length;
    const valid = validatedRows.filter((row) => row.isValid).length;
    const invalid = validatedRows.length - valid;
    const edited = parsedRows.some((row) => row.isEdited);
    return { total, valid, invalid, edited };
  }, [parsedRows, validatedRows]);

  const previewColumns = useMemo(() => (
    availableColumns.filter((column) => Boolean(mappingByColumn.get(column)?.targetField))
  ), [availableColumns, mappingByColumn]);
  const primaryPreviewColumns = useMemo(() => (
    previewColumns.filter((column) => {
      const mapping = mappingByColumn.get(column);
      return mapping?.targetField === 'title' || Boolean(mapping?.targetField && COMPACT_STANDARD_FIELDS.has(mapping.targetField));
    })
  ), [mappingByColumn, previewColumns]);
  const detailPreviewColumns = useMemo(() => (
    previewColumns.filter((column) => !primaryPreviewColumns.includes(column))
  ), [previewColumns, primaryPreviewColumns]);
  const ignoredColumnCount = availableColumns.length - previewColumns.length;
  const titlePreviewColumn = useMemo(() => (
    previewColumns.find((column) => mappingByColumn.get(column)?.targetField === 'title')
  ), [mappingByColumn, previewColumns]);
  const selectedSectionName = useMemo(() => {
    if (selectedSectionId === 'none') {
      return t('noSection');
    }
    return sectionOptions.find((section) => section.id === selectedSectionId)?.name || `${t('section')} ${selectedSectionId}`;
  }, [sectionOptions, selectedSectionId, t]);
  const existingTitleMap = useMemo(() => new Map(existingTestCases.map((item) => [normalizeTitle(item.title), item.id])), [existingTestCases]);
  const duplicateKeys = useMemo(() => {
    const externalFields = new Set(customFields.filter((field) =>
      [field.name, field.slug || ''].some((name) => normalizeHeader(name) === 'external key'),
    ).map(({ id }) => id));
    const references = new Map<string, number>();
    const externalKeys = new Map<string, number>();
    for (const item of existingTestCases) {
      if (item.reference?.trim()) references.set(normalizeTitle(item.reference), item.id);
      for (const field of item.custom_field_values ?? []) {
        if (externalFields.has(field.field_definition_id) && field.value?.trim()) externalKeys.set(normalizeTitle(field.value), item.id);
      }
    }
    return { references, externalKeys };
  }, [customFields, existingTestCases]);
  const duplicateInfoByRow = useMemo(() => {
    const info = new Map<string, DuplicateInfo>();
    const seen = new Set<string>();
    const usedTitles = new Set(existingTitleMap.keys());
    const counters = new Map<string, number>();
    const today = new Date().toISOString().slice(0, 10);
    const reference = columnMapping.find((mapping) => mapping.targetField === 'reference')?.csvColumn;
    const externalKey = columnMapping.find((mapping) => mapping.targetField === 'external_key')?.csvColumn;

    validatedRows.forEach((row) => {
      const title = titlePreviewColumn ? row.data[titlePreviewColumn]?.trim() : '';
      const normalizedTitle = normalizeTitle(title);
      const existingId = (reference ? duplicateKeys.references.get(normalizeTitle(row.data[reference] || '')) : undefined)
        ?? (externalKey ? duplicateKeys.externalKeys.get(normalizeTitle(row.data[externalKey] || '')) : undefined)
        ?? existingTitleMap.get(normalizedTitle);
      const duplicateInImport = Boolean(normalizedTitle && seen.has(normalizedTitle));
      const isDuplicate = Boolean(existingId || duplicateInImport);
      const effectiveAction = (isDuplicate && rowActions[row.id]) || duplicateMode;
      const suggestedTitle = row.isValid && isDuplicate && effectiveAction === 'create_copy'
        ? getImportedCopyTitle(title, usedTitles, counters, today) : undefined;

      info.set(row.id, { isDuplicate, existingId, duplicateInImport, effectiveAction, suggestedTitle });
      if (row.isValid && normalizedTitle) {
        seen.add(normalizedTitle);
        usedTitles.add(normalizedTitle);
      }
      if (suggestedTitle && effectiveAction === 'create_copy') {
        usedTitles.add(normalizeTitle(suggestedTitle));
      }
    });

    return info;
  }, [columnMapping, duplicateKeys, duplicateMode, existingTitleMap, rowActions, titlePreviewColumn, validatedRows]);
  const importSummary = useMemo(() => {
    let duplicates = 0;
    let willImport = 0;

    validatedRows.forEach((row) => {
      const duplicateInfo = duplicateInfoByRow.get(row.id);
      if (duplicateInfo?.isDuplicate) {
        duplicates += 1;
      }
      if (row.isValid && (!duplicateInfo?.isDuplicate || !['skip_duplicates', 'create_only'].includes(duplicateInfo.effectiveAction))) {
        willImport += 1;
      }
    });

    return {
      duplicates,
      invalid: stats.invalid,
      willImport,
    };
  }, [duplicateInfoByRow, stats.invalid, validatedRows]);

  const issueCounts = useMemo(() => ({
    all: validatedRows.length,
    invalid: stats.invalid,
    duplicates: importSummary.duplicates,
    warnings: validatedRows.filter((row) => row.warnings.length > 0).length,
    missing_required: validatedRows.filter((row) => row.missingRequired).length,
    custom_field_errors: validatedRows.filter((row) => row.customFieldError).length,
  }), [stats.invalid, importSummary.duplicates, validatedRows]);

  const filteredRows = useMemo(() => {
    if (issueFilter === 'all') return validatedRows;
    return validatedRows.filter((row) => {
      // Keep the editor mounted while the first keystroke resolves an issue.
      if (row.id === editingRow) return true;
      switch (issueFilter) {
        case 'invalid': return !row.isValid;
        case 'duplicates': return duplicateInfoByRow.get(row.id)?.isDuplicate;
        case 'warnings': return row.warnings.length > 0;
        case 'missing_required': return row.missingRequired;
        case 'custom_field_errors': return row.customFieldError;
      }
    });
  }, [duplicateInfoByRow, editingRow, issueFilter, validatedRows]);

  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PREVIEW_PAGE_SIZE));
  const page = Math.min(pageCount, previewPage);
  const pageRows = filteredRows.slice((page - 1) * PREVIEW_PAGE_SIZE, page * PREVIEW_PAGE_SIZE);
  useEffect(() => {
    if (previewScrollRef.current) previewScrollRef.current.scrollTop = 0;
  }, [issueFilter, page]);

  const canReview = titleMapped && !hasDuplicateMappedFields && stats.total > 0 && !unmappedRequiredCustomFields.length;
  const completed = lastResult && !lastResult.dry_run && lastResult.imported_rows > 0;
  const locked = isImporting || Boolean(completed);
  useEffect(() => {
    onDirtyChange(!completed && (stats.edited || Object.keys(rowActions).length > 0));
  }, [completed, onDirtyChange, rowActions, stats.edited]);
  const changeStep = (next: typeof step) => {
    if (locked || next === step || (next === 'preview' && !canReview)) return;
    setStep(next);
    setIssueFilter('all');
    setPreviewPage(1);
    stepRef.current?.scrollIntoView?.({ block: 'start' });
  };

  useEffect(() => {
    setLastResult(null);
  }, [parsedRows, columnMapping, duplicateMode, rowActions, selectedSectionId]);

  const allValidRowsSkippedAsDuplicates = stats.valid > 0 && importSummary.willImport === 0 && importSummary.duplicates >= stats.valid;

  const updateMapping = (csvColumn: string, value: string) => {
    setRowActions({});
    setColumnMapping((previous) => previous.map((mapping) => {
      const isCurrentColumn = mapping.csvColumn === csvColumn;
      const nextTargetField = value.startsWith('custom_') ? 'custom_field' : value;
      const nextCustomFieldId = value.startsWith('custom_') ? Number(value.replace('custom_', '')) : undefined;

      if (!isCurrentColumn && value !== IGNORE_FIELD) {
        const sameStandardField = mapping.targetField === nextTargetField && nextTargetField !== 'custom_field';
        const sameCustomField = mapping.targetField === 'custom_field' && nextTargetField === 'custom_field' && mapping.customFieldId === nextCustomFieldId;
        if (sameStandardField || sameCustomField) {
          return { ...mapping, targetField: '', customFieldId: undefined, confidence: undefined };
        }
      }

      if (mapping.csvColumn !== csvColumn) {
        return mapping;
      }

      if (value === IGNORE_FIELD) {
        return { ...mapping, targetField: '', customFieldId: undefined, confidence: undefined };
      }

      if (value.startsWith('custom_')) {
        return { ...mapping, targetField: 'custom_field', customFieldId: Number(value.replace('custom_', '')), confidence: undefined };
      }

      return { ...mapping, targetField: value, customFieldId: undefined, confidence: undefined };
    }));
  };

  const updateCellValue = (rowId: string, csvColumn: string, value: string) => {
    const target = mappingByColumn.get(csvColumn)?.targetField;
    if (rowActions[rowId] && (target === 'title' || target === 'reference' || target === 'external_key')) {
      setRowActions((previous) => {
        const next = { ...previous };
        delete next[rowId];
        return next;
      });
    }
    setParsedRows((previous) => previous.map((row) => {
      if (row.id !== rowId) return row;
      const data = { ...row.data, [csvColumn]: value };
      return { ...row, data, isEdited: Object.keys(data).some((key) => data[key] !== row.originalData[key]) };
    }));
  };

  const resetEdits = () => {
    setRowActions({});
    setParsedRows((previous) => previous.map((row) => ({ ...row, data: row.originalData, isEdited: false })));
  };

  const ensureStandardFieldColumn = (fieldKey: StandardFieldKey) => {
    const existingColumn = columnMapping.find((mapping) => mapping.targetField === fieldKey)?.csvColumn;
    if (existingColumn) {
      return existingColumn;
    }

    let column: string = fieldKey;
    let index = 2;
    while (availableColumns.includes(column)) {
      column = `${fieldKey}_${index}`;
      index += 1;
    }

    setAvailableColumns((previous) => [...previous, column]);
    setColumnMapping((previous) => [...previous, { csvColumn: column, targetField: fieldKey }]);
    setParsedRows((previous) => previous.map((row) => ({
      ...row,
      originalData: { ...row.originalData, [column]: '' },
      data: { ...row.data, [column]: '' },
    })));
    return column;
  };

  const applyBulkEdit = (fieldKey: BulkEditableField, value: string, onlyEmpty = false) => {
    const column = ensureStandardFieldColumn(fieldKey);
    setParsedRows((previous) => previous.map((row) => {
      const currentValue = row.data[column] || '';
      if (onlyEmpty && currentValue.trim()) {
        return row;
      }
      return {
        ...row,
        data: { ...row.data, [column]: value },
        isEdited: true,
      };
    }));
  };

  const handleBulkFieldChange = (value: BulkEditableField) => {
    setBulkEditField(value);
    if (value === 'priority') setBulkEditValue('medium');
    if (value === 'created_at') setBulkEditValue(getDefaultCreatedAt());
    if (value === 'section_id') setBulkEditValue(selectedSectionId !== 'none' ? selectedSectionId : '');
  };

  const getMappingValue = (mapping?: ColumnMapping) => {
    if (!mapping?.targetField) {
      return IGNORE_FIELD;
    }
    return mapping.targetField === 'custom_field' ? `custom_${mapping.customFieldId}` : mapping.targetField;
  };

  const getRequiredMappingLabel = (mapping?: ColumnMapping) => {
    if (!mapping?.targetField) {
      return '';
    }
    if (mapping.targetField === 'custom_field') {
      return customFields.find((field) => field.id === mapping.customFieldId)?.is_required ? t('required') : '';
    }
    return STANDARD_FIELDS.find((field) => field.key === mapping.targetField)?.required ? t('required') : '';
  };

  const getCoverageLabel = (column: string, mapping?: ColumnMapping) => {
    const normalizedColumn = normalizeHeader(column.replace(/ \(\d+\)$/, '')).replace(/ /g, '_');
    if (READONLY_EXPORT_COLUMNS.has(normalizedColumn)) {
      return t('fieldCoverageReadOnly');
    }
    if (!mapping?.targetField) {
      return t('fieldCoverageNeedsMapping');
    }
    return mapping.targetField === 'custom_field' || STANDARD_FIELDS.some((field) => field.key === mapping.targetField)
      ? t('fieldCoverageSupported')
      : t('fieldCoverageIgnored');
  };

  const getPreviewFieldLabel = (column: string) => {
    const mapping = mappingByColumn.get(column);
    if (!mapping?.targetField) {
      return column;
    }
    if (mapping.targetField === 'custom_field') {
      return customFields.find((field) => field.id === mapping.customFieldId)?.name || column;
    }
    const standardField = STANDARD_FIELDS.find((field) => field.key === mapping.targetField);
    return standardField ? t(standardField.labelKey as any) : column;
  };

  const getPreviewFieldClass = (column: string) => {
    const mapping = mappingByColumn.get(column);
    const type = fieldTypeByColumn.get(column);
    if (type === 'textarea' || mapping?.targetField === 'multistep_data') {
      return 'md:col-span-2';
    }
    if (mapping?.targetField === 'title') {
      return 'md:col-span-2';
    }
    return '';
  };

  const getPreviewRowTitle = (row: ValidatedRow) => {
    const title = titlePreviewColumn ? row.data[titlePreviewColumn]?.trim() : '';
    return title || `${t('row')} ${row.rowNumber}`;
  };

  const renderPreviewField = (row: ValidatedRow, column: string, compact = false) => {
    const mapping = mappingByColumn.get(column);
    const requiredMappingLabel = getRequiredMappingLabel(mapping);

    return (
      <div key={column} className={`min-w-0 ${compact ? '' : getPreviewFieldClass(column)}`}>
        <div className="mb-1.5 flex min-h-5 items-center justify-between gap-2">
          <Label className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground" title={column}>
            {getPreviewFieldLabel(column)}
          </Label>
          {requiredMappingLabel ? <span className="text-[11px] font-medium text-destructive">{requiredMappingLabel}</span> : null}
        </div>
        {renderEditableCell(row, column)}
      </div>
    );
  };

  const prepareImportRows = (): ImportMappedTestCaseRow[] => validatedRows
    .filter((row) => row.isValid)
    .map((row) => {
      const payload: ImportMappedTestCaseRow = {
        row_number: row.rowNumber,
        title: '',
        test_suite_id: testSuiteId,
        section_id: selectedSectionId !== 'none' ? Number(selectedSectionId) : undefined,
        priority: 'medium',
        test_type: 'manual',
        import_action: duplicateInfoByRow.get(row.id)?.effectiveAction || duplicateMode,
        duplicate_hint: duplicateInfoByRow.get(row.id)?.isDuplicate || false,
        custom_field_values: [],
      };

      columnMapping.forEach((mapping) => {
        if (!mapping.targetField) {
          return;
        }

        const value = row.data[mapping.csvColumn]?.trim() || '';
        if (mapping.targetField === 'custom_field' && mapping.customFieldId) {
          const customField = customFields.find((field) => field.id === mapping.customFieldId);
          let mappedValue = value;
          if (customField?.field_type === 'boolean' && value) {
            const normalized = value.toLowerCase();
            if (['true', 'yes', '1', 'on'].includes(normalized)) mappedValue = 'true';
            else if (['false', 'no', '0', 'off'].includes(normalized)) mappedValue = 'false';
          } else if (customField?.field_type === 'multiselect' && value) {
            mappedValue = formatMultiSelectValues(parseMultiSelectValues(value));
          }
          // Push mapped values even when empty: on update the backend treats
          // a provided-but-empty field as "clear it", while on create it is
          // skipped (or replaced by the field default).
          payload.custom_field_values?.push({ field_definition_id: mapping.customFieldId, value: mappedValue });
          return;
        }

        if (value || mapping.targetField === 'title') {
          const targetPayload = payload as unknown as Record<string, unknown>;
          if (mapping.targetField === 'section_id') {
            if (value) {
              targetPayload.section_id = Number(value);
            }
          } else if (mapping.targetField === 'order_index') {
            targetPayload.order_index = value ? Number(value) : 0;
          } else if (mapping.targetField === 'is_multistep') {
            targetPayload[mapping.targetField] = ['true', '1', 'yes'].includes(value.toLowerCase());
          } else {
            targetPayload[mapping.targetField] = value;
          }
        }
      });

      // The API resolves copies after checking title, reference and external key.
      // Pre-renaming here could append the copy suffix twice.
      return payload;
    });

  const downloadImportReport = (format: 'csv' | 'json') => {
    if (!lastResult) return;
    const rows = lastResult.row_results || [];
    const filename = `test-case-import-report.${format}`;
    const content = format === 'json'
      ? JSON.stringify(rows, null, 2)
      : [
          ['row_number', 'title', 'status', 'created_id', 'updated_id', 'existing_id', 'warning', 'error'].join(','),
          ...rows.map((row) => [
            row.row_number,
            row.title,
            row.status,
            row.created_id || '',
            row.updated_id || '',
            row.existing_id || '',
            row.warning || '',
            row.error || '',
          ].map((value) => {
            const text = String(value).replace(/"/g, '""');
            return `"${/^\s*[=+@-]/.test(text) ? "'" : ''}${text}"`;
          }).join(',')),
        ].join('\n');
    const blob = new Blob([content], { type: format === 'json' ? 'application/json' : 'text/csv' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleConfirm = async (dryRun = false) => {
    if (importPending.current || locked || !canReview) return;
    const importRows = prepareImportRows();
    if (importRows.length === 0) {
      toast({ title: t('importFailed'), description: t('importNoValidRows'), variant: 'destructive' });
      return;
    }
    if (!dryRun && importSummary.willImport === 0) {
      toast({ title: t('importFailed'), description: t('importNoRowsWillBeImported'), variant: 'destructive' });
      return;
    }

    importPending.current = true;
    onPendingChange(true);
    setIsImporting(true);
    setLastResult(null);
    setProgress({ phase: dryRun ? 'validating' : 'uploading', processedRows: 0, totalRows: importRows.length, message: dryRun ? t('importPhaseValidating') : t('importPhaseUploading') });
    try {
      let idempotencyKey: string | undefined;
      if (!dryRun) {
        const now = Date.now();
        // Only replay identical submissions. Keep CSV contents out of browser storage.
        const request = JSON.stringify([duplicateMode, importRows]);
        const fingerprint = globalThis.crypto?.subtle
          ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(request)))).join('.')
          : request;
        let previous = retryKey.current?.storageKey === idempotencyStorageKey ? retryKey.current : null;
        try {
          const stored = globalThis.crypto?.subtle && localStorage.getItem(idempotencyStorageKey);
          if (!previous && stored) previous = JSON.parse(stored);
        } catch {
          // Keep the retry key in memory when browser storage is unavailable.
        }
        idempotencyKey = previous?.key && previous.fingerprint === fingerprint && now - previous.createdAt < IDEMPOTENCY_TTL_MS
          ? previous.key
          : (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${now}-${Math.random().toString(36).slice(2)}`);
        retryKey.current = { storageKey: idempotencyStorageKey, key: idempotencyKey, createdAt: now, fingerprint };
        try {
          if (globalThis.crypto?.subtle) localStorage.setItem(idempotencyStorageKey, JSON.stringify(retryKey.current));
        } catch {
          // The in-memory key still protects retries from this dialog.
        }
      }
      const result = await onConfirm(importRows, {
        duplicateMode,
        dryRun,
        filename: file.name,
        idempotencyKey,
        onProgress: setProgress,
      });
      setLastResult({ ...result, dry_run: dryRun });
      if (!dryRun) {
        retryKey.current = null;
        try {
          localStorage.removeItem(idempotencyStorageKey);
        } catch {
          // Import succeeded; storage cleanup is optional.
        }
      }
      if (result.errors?.length) {
        toast({ title: t('importCompletedWithIssues'), description: result.message, variant: 'destructive' });
      } else if (dryRun) {
        toast({ title: t('validateOnly'), description: result.message });
      } else if (result.warnings?.length || result.skipped_rows > 0) {
        toast({ title: t('importCompletedWithIssues'), description: result.message });
      } else {
        toast({ title: t('importComplete'), description: result.message || t('successfullyImportedTestCases', { count: result.imported_rows }) });
      }
    } catch (error: any) {
      const detail = error?.response?.data?.detail;
      const message = Array.isArray(detail) ? detail.map((item: any) => item.msg).join(', ') : detail || error?.message || t('failedToImportTestCases');
      toast({ title: t('importFailed'), description: message, variant: 'destructive' });
    } finally {
      importPending.current = false;
      onPendingChange(false);
      setIsImporting(false);
    }
  };

  const renderEditableCell = (row: ValidatedRow, column: string) => {
    const type = fieldTypeByColumn.get(column) || 'text';
    const value = row.data[column] || '';
    const mapping = mappingByColumn.get(column);

    if (!mapping?.targetField) {
      return <span className="text-xs text-muted-foreground">{t('importIgnoredColumn')}</span>;
    }

    if (mapping.targetField === 'section_id') {
      const selected = value.trim() ? String(Number(value)) : 'default';
      return (
        <Select value={selected} onValueChange={(next) => updateCellValue(row.id, column, next === 'default' ? '' : next)}>
          <SelectTrigger aria-label={t('section')} className="h-9 bg-background"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="default">{selectedSectionName}</SelectItem>
            {selected !== 'default' && !sectionIdSet.has(selected) && <SelectItem value={selected}>{value}</SelectItem>}
            {sectionOptions.map((section) => <SelectItem key={section.id} value={section.id}>{section.name} · {section.id}</SelectItem>)}
          </SelectContent>
        </Select>
      );
    }

    if (type === 'textarea') {
      return <Textarea aria-label={getPreviewFieldLabel(column)} value={value} onChange={(event) => updateCellValue(row.id, column, event.target.value)} rows={2} className="min-h-[64px] w-full resize-y bg-background text-sm text-foreground" />;
    }

    if (type === 'boolean') {
      const normalized = value.trim().toLowerCase();
      const isTrue = ['true', '1', 'yes', 'on'].includes(normalized);
      const isFalse = ['false', '0', 'no', 'off'].includes(normalized);
      return (
        <div className="flex h-9 items-center gap-2 rounded-md border bg-background px-3">
          <Checkbox aria-label={getPreviewFieldLabel(column)} checked={isTrue || isFalse ? isTrue : 'indeterminate'} onCheckedChange={(checked) => updateCellValue(row.id, column, checked ? 'true' : 'false')} />
          <span className="text-sm text-muted-foreground">{isTrue ? t('yes') : isFalse ? t('no') : t('notSet')}</span>
        </div>
      );
    }

    if (type === 'select' || type === 'multiselect') {
      const standardField = STANDARD_FIELDS.find((field) => field.key === mapping.targetField);
      const customField = mapping.targetField === 'custom_field' ? customFields.find((field) => field.id === mapping.customFieldId) : undefined;
      const options: readonly string[] = (standardField && 'options' in standardField ? standardField.options : undefined) || (customField ? parseCustomFieldOptions(customField.options) : []);

      if (type === 'select' && options.length > 0) {
        const isOrphan = value.trim() !== '' && !options.includes(value.trim());
        return (
          <Select value={value} onValueChange={(nextValue) => updateCellValue(row.id, column, nextValue === '__none__' ? '' : nextValue)}>
            <SelectTrigger aria-label={getPreviewFieldLabel(column)} className="h-9 w-full bg-background text-foreground">
              <SelectValue placeholder={t('selectValue')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">{t('clearValue')}</SelectItem>
              {isOrphan && <SelectItem value={value}>{value}</SelectItem>}
              {options.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
            </SelectContent>
          </Select>
        );
      }

      if (type === 'multiselect' && options.length > 0) {
        const selected = new Set(parseMultiSelectValues(value));
        const orphanTokens = Array.from(selected).filter((token) => !options.includes(token));
        const toggleToken = (token: string) => {
          const next = new Set(selected);
          if (next.has(token)) next.delete(token);
          else next.add(token);
          updateCellValue(row.id, column, formatMultiSelectValues(Array.from(next)));
        };
        return (
          <div role="group" aria-label={customField?.name || column} className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border bg-background p-1.5">
            {orphanTokens.map((token) => (
              <button key={`orphan-${token}`} type="button" aria-pressed={true} onClick={() => toggleToken(token)} className="rounded-full bg-destructive/10 px-2.5 py-1 text-xs text-destructive ring-1 ring-destructive/40">
                {token}
              </button>
            ))}
            {options.map((option) => {
              const active = selected.has(option);
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleToken(option)}
                  className={`rounded-full px-2.5 py-1 text-xs ring-1 transition ${active ? 'bg-primary text-primary-foreground ring-primary' : 'bg-muted text-foreground ring-transparent hover:bg-muted/70'}`}
                >
                  {option}
                </button>
              );
            })}
          </div>
        );
      }
    }

    // Native date/number controls silently hide invalid CSV values and zoned timestamps.
    return <Input aria-label={getPreviewFieldLabel(column)} inputMode={type === 'number' ? 'decimal' : 'text'} value={value} onChange={(event) => updateCellValue(row.id, column, event.target.value)} className="h-9 w-full bg-background text-foreground" />;
  };

  if (isParsing) {
    return (
      <div className="flex min-h-72 items-center justify-center py-10" dir={isRTL ? 'rtl' : 'ltr'}>
        <div className="max-w-sm rounded-xl border bg-card p-8 text-center text-card-foreground">
          <Loader2 className="mx-auto mb-4 h-7 w-7 animate-spin text-primary" />
          <div className="font-medium">{t('importParsingCsv')}</div>
          <div className="mt-1 truncate text-sm text-muted-foreground" title={file.name}>{file.name}</div>
        </div>
      </div>
    );
  }

  if (parseErrors.length > 0) {
    return (
      <div className="space-y-4 py-2" dir={isRTL ? 'rtl' : 'ltr'}>
        <div role="alert" className="flex gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
          <X className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
          <div className="min-w-0 space-y-1.5">
            <h3 className="font-medium text-destructive">{t('importCsvCouldNotBeParsed')}</h3>
            {parseErrors.map((error) => <p key={error} className="break-words text-sm text-destructive/90">{error}</p>)}
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onCancel}>{t('cancel')}</Button>
          <Button onClick={onChooseFile}>{t('selectCSVFile')}</Button>
        </div>
      </div>
    );
  }

  const mappedColumnCount = columnMapping.filter((mapping) => mapping.targetField).length;

  return (
    <div ref={stepRef} className="space-y-4 py-1 [overflow-wrap:anywhere]" dir={isRTL ? 'rtl' : 'ltr'}>
      {/* Slim context bar: file info + step indicator */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
          <FileText className="h-4 w-4 shrink-0 text-primary" />
          <span className="max-w-[220px] truncate font-medium text-foreground" title={file.name}>{file.name}</span>
          <span className="text-muted-foreground/50">·</span>
          <span className="whitespace-nowrap">{(file.size / 1024).toFixed(1)} KB</span>
          <span className="text-muted-foreground/50">·</span>
          <span className="whitespace-nowrap">{stats.total} {t('rows')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1 text-xs font-medium">
          <Button size="sm" variant="ghost" disabled={isImporting} onClick={onChooseFile}>{t('selectCSVFile')}</Button>
          {([
            { id: 'mapping', label: t('importStepMap') },
            { id: 'preview', label: t('importStepReview') },
          ] as const).map((item, index) => {
            const isActive = item.id === step;
            const isDone = item.id === 'mapping' && step === 'preview';
            return (
              <React.Fragment key={item.id}>
                {index > 0 && <ChevronRight className={`h-3.5 w-3.5 text-muted-foreground/40 ${isRTL ? 'rotate-180' : ''}`} />}
                <button type="button" aria-current={isActive ? 'step' : undefined} disabled={locked || (item.id === 'preview' && !canReview)} onClick={() => changeStep(item.id)} className={`flex items-center gap-1.5 rounded-full px-3 py-2 transition-colors enabled:hover:underline disabled:opacity-70 ${isActive ? 'bg-primary text-primary-foreground' : isDone ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}>
                  <span className="flex h-4 w-4 items-center justify-center rounded-full bg-background/25 text-[10px] font-semibold">{isDone ? <Check className="h-3 w-3" /> : index + 1}</span>
                  {item.label}
                </button>
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {(parseWarnings.length > 0 || !titleMapped || hasDuplicateMappedFields) && (
        <div className="space-y-1.5 rounded-lg border border-amber-300/60 bg-amber-50/70 px-3.5 py-2.5 text-sm text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-200">
          {!titleMapped && <div className="flex items-center gap-2"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />{t('importTitleMustBeMapped')}</div>}
          {hasDuplicateMappedFields && <div className="flex items-center gap-2"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />{t('importDuplicateMappedFields')}</div>}
          {parseWarnings.map((warning) => <div key={warning} className="flex items-center gap-2"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />{warning}</div>)}
        </div>
      )}

      {step === 'mapping' ? (
        <div className="space-y-4">
          {/* Target section */}
          <div className="flex flex-col gap-2.5 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5">
              <Folder className="h-4 w-4 shrink-0 text-primary" />
              <div className="min-w-0">
                <div className="text-sm font-medium">{t('targetSection')}</div>
                <div className="text-xs text-muted-foreground">{t('selectSection')}</div>
              </div>
            </div>
            <Select value={selectedSectionId} onValueChange={setSelectedSectionId}>
              <SelectTrigger aria-label={t('targetSection')} className="h-9 bg-background sm:w-72"><SelectValue placeholder={t('selectSection')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t('noSection')}</SelectItem>
                {sectionOptions.map((section) => (
                  <SelectItem key={section.id} value={section.id}>{`${'  '.repeat(section.depth)}${section.name}`}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Column mapping */}
          <div className="overflow-hidden rounded-lg border bg-card">
            <div className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
              <span className="text-sm font-medium">{t('columnMapping')}</span>
              <span className="text-xs text-muted-foreground">{mappedColumnCount} / {availableColumns.length} {t('columnsMapped')}</span>
            </div>
            {availableColumns.length === 0 ? (
              <div className="p-8 text-center text-sm text-muted-foreground">{t('importNoColumnsFound')}</div>
            ) : (
              <div className="divide-y">
                {availableColumns.map((column) => {
                  const mapping = mappingByColumn.get(column);
                  const mapped = Boolean(mapping?.targetField);
                  const requiredMappingLabel = getRequiredMappingLabel(mapping);
                  return (
                    <div key={column} className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:gap-4">
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${mapped ? 'bg-primary' : 'bg-muted-foreground/30 ring-1 ring-border'}`} />
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-foreground" title={column}>{column}</div>
                          <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                            <span>{getCoverageLabel(column, mapping)}</span>
                            {requiredMappingLabel ? <span className="font-medium text-destructive">· {requiredMappingLabel}</span> : null}
                            {mapping?.confidence ? <span className="text-primary">· {t('importAutoMatched', { confidence: mapping.confidence })}</span> : null}
                          </div>
                        </div>
                      </div>
                      <Select value={getMappingValue(mapping)} onValueChange={(value) => updateMapping(column, value)}>
                        <SelectTrigger aria-label={`${t('selectField')}: ${column}`} className="h-9 bg-background sm:w-64"><SelectValue placeholder={t('selectField')} /></SelectTrigger>
                        <SelectContent className="max-h-80">
                          <SelectItem value={IGNORE_FIELD}>{t('ignoreThisColumn')}</SelectItem>
                          {STANDARD_FIELDS.map((field) => <SelectItem key={field.key} value={field.key}>{t(field.labelKey as any)}{field.required ? ` - ${t('importRequiredField')}` : ''}</SelectItem>)}
                          {customFields.length > 0 && <div className="px-2 py-1 text-xs font-semibold uppercase text-muted-foreground">{t('customFields')}</div>}
                          {customFields.map((field) => <SelectItem key={field.id} value={`custom_${field.id}`}>{field.name}{field.is_required ? ` (${t('required')})` : ''}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {unmappedRequiredCustomFields.length > 0 && (
            <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3.5 py-3 text-sm" role="alert">
              <div className="flex items-center gap-2 font-medium text-destructive"><AlertTriangle className="h-3.5 w-3.5" />{t('importUnmappedRequiredCustomFields')}</div>
              <div className="flex flex-wrap gap-1.5">
                {unmappedRequiredCustomFields.map((field) => (
                  <Badge key={field.id} variant="outline" className="bg-background/60">{field.name}</Badge>
                ))}
              </div>
            </div>
          )}

          {lowConfidenceMappings.length > 0 && (
            <div className="space-y-2 rounded-lg border border-amber-300/60 bg-amber-50/70 px-3.5 py-3 text-sm text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-200">
              <div className="flex items-center gap-2 font-medium"><AlertTriangle className="h-3.5 w-3.5" />{t('lowConfidenceMappings')}</div>
              <div className="flex flex-wrap gap-1.5">
                {lowConfidenceMappings.map((mapping) => <Badge key={mapping.csvColumn} variant="outline" className="bg-background/60">{mapping.csvColumn} → {getPreviewFieldLabel(mapping.csvColumn)} ({mapping.confidence}%)</Badge>)}
              </div>
              <p className="text-xs opacity-80">{t('lowConfidenceMappingsHint')}</p>
            </div>
          )}

          <div className="sticky bottom-0 z-10 flex flex-col gap-3 border-t bg-background py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="hidden text-xs text-muted-foreground sm:block">{t('importMapRequiredHint')}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={onCancel}>{t('cancel')}</Button>
              <Button onClick={() => changeStep('preview')} disabled={!canReview}>{t('continueToPreview')}<ChevronRight className="ms-2 h-4 w-4 rtl:rotate-180" /></Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Consolidated summary strip */}
          {!completed && <>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {[
              { label: t('totalRows'), value: stats.total, accent: 'text-foreground' },
              { label: t('validRows'), value: stats.valid, accent: 'text-emerald-600 dark:text-emerald-400' },
              { label: t('importSummaryDuplicates'), value: importSummary.duplicates, accent: importSummary.duplicates > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-foreground' },
              { label: t('invalidRows'), value: importSummary.invalid, accent: importSummary.invalid > 0 ? 'text-destructive' : 'text-foreground' },
              { label: t('importSummaryWillImport'), value: importSummary.willImport, accent: 'text-primary' },
            ].map((item) => (
              <div key={item.label} className="rounded-lg border bg-card px-3 py-2">
                <div className={`text-xl font-semibold tabular-nums ${item.accent}`}>{item.value}</div>
                <div className="text-xs text-muted-foreground">{item.label}</div>
              </div>
            ))}
          </div>

          {allValidRowsSkippedAsDuplicates && (
            <div className="flex gap-2.5 rounded-lg border border-amber-300/60 bg-amber-50/70 px-3.5 py-3 text-sm text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-medium">{t('importNoRowsDueToDuplicatesTitle')}</div>
                <div className="mt-0.5 opacity-85">{t('importNoRowsDueToDuplicatesHint')}</div>
              </div>
            </div>
          )}

          {/* Toolbar: actions + duplicate handling + filters */}
          <fieldset disabled={locked} className="min-w-0 overflow-hidden rounded-lg border bg-card">
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2.5">
              <Button variant="outline" size="sm" onClick={() => changeStep('mapping')}><RotateCcw className="me-1.5 h-3.5 w-3.5" />{t('remapColumns')}</Button>
              <div className="flex min-w-0 items-center gap-2">
                <Label className="hidden whitespace-nowrap text-xs text-muted-foreground sm:inline">{t('duplicateResolutionMode')}</Label>
                <Select value={duplicateMode} onValueChange={(value) => setDuplicateMode(value as ImportDuplicateMode)}>
                  <SelectTrigger aria-label={t('duplicateResolutionMode')} className="h-8 w-40 bg-background sm:w-44"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="create_only">{t('duplicateModeCreateOnly')}</SelectItem>
                    <SelectItem value="skip_duplicates">{t('duplicateModeSkip')}</SelectItem>
                    <SelectItem value="update_existing">{t('duplicateModeUpdate')}</SelectItem>
                    <SelectItem value="create_copy">{t('duplicateModeCopy')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button variant={showBulkEdit ? 'default' : 'outline'} size="sm" onClick={() => setShowBulkEdit((value) => !value)}>{t('bulkEditColumns')}</Button>
              <Button variant="outline" size="sm" onClick={resetEdits} disabled={!stats.edited && !Object.keys(rowActions).length}><RotateCcw className="me-1.5 h-3.5 w-3.5" />{t('resetEdits')}</Button>
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground ms-auto">
                <Folder className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="max-w-[180px] truncate" title={selectedSectionName}>{selectedSectionName}</span>
              </div>
            </div>

            {showBulkEdit && (
              <div className="flex flex-wrap items-end gap-2 border-b bg-muted/20 px-3 py-2.5">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">{t('field')}</Label>
                  <Select value={bulkEditField} onValueChange={(value) => handleBulkFieldChange(value as BulkEditableField)}>
                    <SelectTrigger aria-label={t('field')} className="h-8 w-40 bg-background"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="priority">{t('priority')}</SelectItem>
                      <SelectItem value="section_id">{t('section')}</SelectItem>
                      <SelectItem value="created_at">{t('created')}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">{t('value')}</Label>
                  {bulkEditField === 'priority' ? (
                    <Select value={bulkEditValue} onValueChange={setBulkEditValue}>
                      <SelectTrigger aria-label={t('priority')} className="h-8 w-40 bg-background"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {['low', 'medium', 'high', 'critical'].map((priority) => <SelectItem key={priority} value={priority}>{priority}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  ) : bulkEditField === 'section_id' ? (
                    <Select value={bulkEditValue || 'none'} onValueChange={(value) => setBulkEditValue(value === 'none' ? '' : value)}>
                      <SelectTrigger aria-label={t('section')} className="h-8 w-48 bg-background"><SelectValue placeholder={t('selectSection')} /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">{selectedSectionName}</SelectItem>
                        {sectionOptions.map((section) => <SelectItem key={section.id} value={section.id}>{`${'  '.repeat(section.depth)}${section.name}`}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input aria-label={t('created')} type="datetime-local" value={bulkEditValue} onChange={(event) => setBulkEditValue(event.target.value)} className="h-8 w-52 bg-background" />
                  )}
                </div>
                <Button variant="outline" size="sm" onClick={() => applyBulkEdit(bulkEditField, bulkEditValue)}>{t('applyToAllRows')}</Button>
                {bulkEditField === 'created_at' ? <Button variant="outline" size="sm" onClick={() => applyBulkEdit('created_at', getDefaultCreatedAt(), true)}>{t('setEmptyCreationTimesToNow')}</Button> : null}
                <Button variant="ghost" size="sm" onClick={() => applyBulkEdit('priority', 'medium')}>{t('setAllPriorityMedium')}</Button>
              </div>
            )}

            <div className="flex flex-wrap gap-1.5 px-3 py-2.5">
              {([
                ['all', t('allRows'), issueCounts.all],
                ['invalid', t('invalidRows'), issueCounts.invalid],
                ['duplicates', t('importSummaryDuplicates'), issueCounts.duplicates],
                ['warnings', t('warnings'), issueCounts.warnings],
                ['missing_required', t('missingRequiredFields'), issueCounts.missing_required],
                ['custom_field_errors', t('customFieldErrors'), issueCounts.custom_field_errors],
              ] as Array<[IssueFilter, string, number]>).map(([filter, label, count]) => {
                const active = issueFilter === filter;
                return (
                  <button
                    key={filter}
                    type="button"
                    aria-pressed={active}
                    onClick={() => { setEditingRow(null); setIssueFilter(filter); setPreviewPage(1); }}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-muted-foreground hover:bg-muted'}`}
                  >
                    {label}
                    <span className={`rounded-full px-1.5 text-[10px] ${active ? 'bg-primary-foreground/20' : 'bg-muted'}`}>{count}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
          </>}

          {isImporting && (
            <div role="status" className="flex flex-col gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2.5 text-sm md:flex-row md:items-center md:justify-between">
              <div className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin text-primary" />{progress.message || t(`importPhase${progress.phase.charAt(0).toUpperCase()}${progress.phase.slice(1)}` as any)}</div>
              <div className="flex flex-wrap gap-1.5">
                {progress.totalRows ? <Badge variant="outline">{progress.processedRows || 0} / {progress.totalRows} {t('rows')}</Badge> : null}
                {progress.totalChunks ? <Badge variant="outline">{t('importChunkProgress', { current: progress.currentChunk || 0, total: progress.totalChunks })}</Badge> : null}
              </div>
            </div>
          )}

          {lastResult && (
            <div role="status" className="flex flex-col gap-3 rounded-lg border px-3.5 py-3 text-sm md:flex-row md:items-center md:justify-between">
              <div>
                <div className="font-medium">{lastResult.message}</div>
                {lastResult.errors?.length > 0 && (
                  <ul className="my-2 max-h-40 overflow-auto text-destructive">
                    {lastResult.errors.map((error, index) => <li key={index}>{error}</li>)}
                  </ul>
                )}
                <div className="text-muted-foreground">{t('importResultReportHint')}</div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => downloadImportReport('csv')}>{t('downloadCsvReport')}</Button>
                <Button variant="outline" size="sm" onClick={() => downloadImportReport('json')}>{t('downloadJsonReport')}</Button>
                {completed && <Button size="sm" onClick={onCancel}>{t('done')}</Button>}
              </div>
            </div>
          )}

          {/* Data preview */}
          {!completed && <>
          <div className="overflow-hidden rounded-lg border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2">
              <span className="text-sm font-medium">{t('dataPreview')}</span>
              <span className="text-xs text-muted-foreground">{filteredRows.length} {t('rows')} · {previewColumns.length} {t('columnsMapped')}</span>
              {pageCount > 1 && <div className="flex flex-wrap items-center gap-2 text-xs">
                <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPreviewPage(page - 1)}>{t('previous')}</Button>
                <span aria-live="polite">{t('pageOf', { current: page, total: pageCount })}</span>
                <Button variant="outline" size="sm" disabled={page === pageCount} onClick={() => setPreviewPage(page + 1)}>{t('next')}</Button>
              </div>}
            </div>
            <fieldset disabled={locked} className="min-w-0 p-0">
              <div
                ref={previewScrollRef}
                className="max-h-[52dvh] overflow-y-auto bg-muted/10 p-2 md:p-3"
              >
                {pageRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">{t('importNoRowsMatchFilter')}</div>
                ) : (
                    <div className="space-y-2">
                      {pageRows.map((row) => {
                        const duplicateInfo = duplicateInfoByRow.get(row.id);
                        return (
                          <div
                            key={row.id}
                            onFocus={(event) => {
                              if (issueFilter !== 'all' && event.target.matches('input,textarea')) setEditingRow(row.id);
                            }}
                            onBlur={() => setEditingRow(null)}
                            className={`rounded-xl border bg-card shadow-xs transition-colors ${row.isValid ? 'border-border' : 'border-destructive/40 bg-destructive/5'} ${row.isEdited ? 'ring-1 ring-primary/50' : ''}`}
                          >
                            <div className="flex flex-col gap-2 border-b bg-background/80 px-3 py-2 md:flex-row md:items-center md:justify-between">
                              <div className="flex min-w-0 items-center gap-2.5">
                                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-xs font-semibold text-muted-foreground ring-1 ring-border">
                                  {row.rowNumber}
                                </div>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {row.isValid ? <Badge><Check className="me-1 h-3 w-3" />{t('valid')}</Badge> : <Badge variant="destructive"><X className="me-1 h-3 w-3" />{t('invalid')}</Badge>}
                                    {row.isEdited ? <Badge variant="outline">{t('edited')}</Badge> : null}
                                    {duplicateInfo?.isDuplicate ? <Badge variant="outline">{t('importDuplicateBadge')}</Badge> : null}
                                  </div>
                                  <div className="mt-0.5 truncate text-sm font-medium text-foreground">{getPreviewRowTitle(row)}</div>
                                  {duplicateInfo?.effectiveAction === 'create_copy' && duplicateInfo.suggestedTitle ? <div className="mt-0.5 truncate text-xs text-primary">{t('willRenameTo', { title: duplicateInfo.suggestedTitle })}</div> : null}
                                </div>
                              </div>
                              {(row.errors.length > 0 || row.warnings.length > 0 || duplicateInfo?.isDuplicate) && (
                                <div className="flex min-w-0 flex-wrap gap-1.5 md:max-w-[55%] md:justify-end">
                                  {duplicateInfo?.isDuplicate ? (
                                    <Select value={duplicateInfo.effectiveAction} onValueChange={(value) => setRowActions((previous) => ({ ...previous, [row.id]: value as ImportDuplicateMode }))}>
                                      <SelectTrigger aria-label={`${t('duplicateResolutionMode')}: ${row.rowNumber}`} className="h-8 w-full bg-background sm:w-44"><SelectValue /></SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="create_only">{t('rowActionCreateOnly')}</SelectItem>
                                        <SelectItem value="skip_duplicates">{t('rowActionSkip')}</SelectItem>
                                        <SelectItem value="update_existing">{t('rowActionOverwrite')}</SelectItem>
                                        <SelectItem value="create_copy">{t('rowActionCopy')}</SelectItem>
                                      </SelectContent>
                                    </Select>
                                  ) : null}
                                  {row.errors.map((error) => <Badge key={error} variant="destructive" className="max-w-full whitespace-normal break-words text-start">{error}</Badge>)}
                                  {row.warnings.map((warning) => <Badge key={warning} variant="outline" className="max-w-full whitespace-normal break-words text-start">{warning}</Badge>)}
                                </div>
                              )}
                            </div>
                            <div className="space-y-3 p-3">
                              {primaryPreviewColumns.length > 0 && (
                                <div className="grid gap-x-3 gap-y-2 grid-cols-[repeat(auto-fit,minmax(min(100%,190px),1fr))]">
                                  {primaryPreviewColumns.map((column) => renderPreviewField(row, column, true))}
                                </div>
                              )}
                              {detailPreviewColumns.length > 0 && (
                                <div className="grid gap-x-3 gap-y-2 border-t pt-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                                  {detailPreviewColumns.map((column) => renderPreviewField(row, column))}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                )}
              </div>
            </fieldset>
          </div>

          <div className="bottom-0 z-30 rounded-xl border bg-background px-3 py-2.5 shadow-lg sm:sticky">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <Button variant="ghost" size="sm" onClick={() => changeStep('mapping')} disabled={isImporting}><RotateCcw className="me-1.5 h-3.5 w-3.5" />{t('back')}</Button>
                <span className="text-muted-foreground">
                  {t('importSummaryWillImport')}: <span className="font-semibold text-foreground tabular-nums">{importSummary.willImport}</span>
                  {stats.invalid > 0 ? <span className="ms-1 text-xs">· {t('importInvalidRowsSkipped')}</span> : null}
                </span>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" onClick={onCancel} disabled={isImporting}>{t('cancel')}</Button>
                <Button variant="outline" onClick={() => handleConfirm(true)} disabled={stats.valid === 0 || isImporting}>{t('validateOnly')}</Button>
                <Button onClick={() => handleConfirm(false)} disabled={stats.valid === 0 || importSummary.willImport === 0 || isImporting}>
                  {isImporting ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Save className="me-2 h-4 w-4" />}
                  {isImporting ? t('importing') : t('importValidTestCases', { count: importSummary.willImport })}
                </Button>
              </div>
            </div>
          </div>
          </>}
        </div>
      )}
    </div>
  );
}
