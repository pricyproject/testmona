import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Save } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { DateField } from '@/components/ui/DateField';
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
import { customFieldsAPI, getApiErrorMessage, parseCustomFieldOptions, type CustomFieldEntityType } from '@/lib/api';
import { getCustomFieldValidationError, parseMultiSelectValues } from '@/lib/customFieldValidation';
import { CustomFieldDefinition } from '@/types';

interface ValueRow {
  id: number;
  field_definition_id: number;
  value: string | null;
}

interface Props {
  projectId: number;
  entityType: CustomFieldEntityType;
  entityId: number;
  /** Disables every input + save when the parent says read-only. */
  readOnly?: boolean;
  canClear?: boolean;
  hideWhenEmpty?: boolean;
  className?: string;
}

const NO_SELECT_VALUE = '__none__';

export function CustomFieldsPanel({ projectId, entityType, entityId, readOnly = false, canClear = true, hideWhenEmpty = false, className }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();

  const [definitions, setDefinitions] = useState<CustomFieldDefinition[]>([]);
  const [values, setValues] = useState<ValueRow[]>([]);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingFieldId, setSavingFieldId] = useState<number | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Latest translator + entity identity via refs, so the load effect does not
  // re-run (and wipe drafts) when only the locale changes, and a save that
  // resolves after an entity switch cannot apply to the wrong entity.
  const tRef = useRef(t);
  tRef.current = t;
  const entityKeyRef = useRef(`${entityType}:${entityId}`);
  useEffect(() => {
    entityKeyRef.current = `${entityType}:${entityId}`;
  }, [entityType, entityId]);

  // Warn on browser navigation/refresh while any draft differs from its
  // saved (or default-seeded) baseline; SPA route changes are left to the
  // host page's own unsaved-changes handling where it has one.
  const hasUnsavedDrafts = definitions.some((field) => {
    const draft = drafts[field.id] ?? '';
    const saved = values.some((row) => row.field_definition_id === field.id)
      ? (values.find((row) => row.field_definition_id === field.id)?.value ?? '')
      : (field.default_value ?? '');
    return draft !== saved;
  });
  useEffect(() => {
    if (!hasUnsavedDrafts) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasUnsavedDrafts]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      setError(null);
      try {
        const [defs, vals] = await Promise.all([
          customFieldsAPI.getDefinitions(projectId, entityType),
          customFieldsAPI.listEntityValues(entityType, entityId),
        ]);
        if (cancelled) return;
        const definitionsList = Array.isArray(defs) ? defs : [];
        const valuesList = Array.isArray(vals) ? vals : [];
        setDefinitions(definitionsList);
        setValues(valuesList);
        // Seed from the definition default, then let stored values win, so a
        // field that has never been filled in still shows its configured default
        // (and saving it persists the value).
        const seed: Record<number, string> = {};
        for (const def of definitionsList) seed[def.id] = def.default_value ?? '';
        for (const v of valuesList) {
          seed[v.field_definition_id] = v.value ?? '';
        }
        setDrafts(seed);
      } catch (err) {
        if (!cancelled) setError(getApiErrorMessage(err, tRef.current('failedToLoadCustomFields')));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, entityType, entityId, loadAttempt]);

  const valuesByFieldId = useMemo(() => {
    const map = new Map<number, ValueRow>();
    for (const v of values) map.set(v.field_definition_id, v);
    return map;
  }, [values]);

  const setDraft = (fieldId: number, next: string) => {
    setDrafts((prev) => ({ ...prev, [fieldId]: next }));
  };

  const handleSave = async (field: CustomFieldDefinition) => {
    if (readOnly || savingFieldId !== null) return;
    const existing = valuesByFieldId.get(field.id);
    const draft = drafts[field.id] ?? '';
    const normalizedDraft = draft.trim();
    const isClearing = normalizedDraft === '';
    if (isClearing && (!existing || field.is_required || !canClear)) return;
    // Never attempt to save a value the shared validator rejects.
    if (!isClearing && getCustomFieldValidationError(field, draft, t)) return;

    const savingEntityKey = `${entityType}:${entityId}`;
    const sendValue = field.field_type === 'text' ? draft : normalizedDraft;
    setSavingFieldId(field.id);
    try {
      if (existing && isClearing) {
        await customFieldsAPI.deleteEntityValue(entityType, entityId, existing.id);
        if (entityKeyRef.current !== savingEntityKey) return;
        setValues((prev) => prev.filter((row) => row.id !== existing.id));
        // Stay empty after an explicit clear; do not resurrect the default
        // as a phantom unsaved change.
        setDrafts((prev) => ({ ...prev, [field.id]: '' }));
        toast({ title: t('success'), description: t('customFieldCleared', { name: field.name }) });
        return;
      }
      if (existing) {
        const updated = await customFieldsAPI.updateEntityValue(entityType, entityId, existing.id, sendValue);
        if (entityKeyRef.current !== savingEntityKey) return;
        setValues((prev) => prev.map((row) => (row.id === existing.id ? { ...row, value: updated.value } : row)));
        setDrafts((prev) => ({ ...prev, [field.id]: updated.value ?? '' }));
      } else {
        const created = await customFieldsAPI.createEntityValue(entityType, entityId, field.id, sendValue);
        if (entityKeyRef.current !== savingEntityKey) return;
        setValues((prev) => [...prev, { id: created.id, field_definition_id: field.id, value: created.value }]);
        setDrafts((prev) => ({ ...prev, [field.id]: created.value ?? '' }));
      }
      toast({ title: t('success'), description: t('customFieldSaved', { name: field.name }) });
    } catch (err) {
      if (entityKeyRef.current !== savingEntityKey) return;
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToSaveCustomField')),
        variant: 'destructive',
      });
    } finally {
      if (entityKeyRef.current === savingEntityKey) setSavingFieldId(null);
    }
  };

  const renderInput = (field: CustomFieldDefinition) => {
    const draft = drafts[field.id] ?? '';
    const disabled = readOnly || savingFieldId === field.id;
    const fieldType = String(field.field_type);
    if (fieldType === 'boolean') {
      const normalized = draft.trim().toLowerCase();
      const checked = normalized === 'true';
      const isUnset = normalized !== 'true' && normalized !== 'false';
      return (
        <div className="flex items-center gap-2">
          <Checkbox
            id={`custom-field-panel-${field.id}`}
            checked={checked}
            disabled={disabled}
            onCheckedChange={(next) => setDraft(field.id, next === true ? 'true' : 'false')}
            aria-label={field.name}
          />
          <span className="text-sm text-muted-foreground">
            {isUnset ? t('notSet') : checked ? t('yes') : t('no')}
          </span>
          {!isUnset && !disabled && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => setDraft(field.id, '')}
            >
              {t('clearValue')}
            </Button>
          )}
        </div>
      );
    }
    if (fieldType === 'select') {
      const options = parseCustomFieldOptions(field.options);
      const draftValue = draft.trim();
      const isOrphan = draftValue !== '' && !options.includes(draftValue);
      return (
        <Select
          value={draftValue || NO_SELECT_VALUE}
          onValueChange={(next) => setDraft(field.id, next === NO_SELECT_VALUE ? '' : next)}
          disabled={disabled}
        >
          <SelectTrigger id={`custom-field-panel-${field.id}`} aria-label={field.name} aria-required={field.is_required || undefined}>
            <SelectValue placeholder={t('selectAValue')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_SELECT_VALUE}>{t('clearValue')}</SelectItem>
            {isOrphan && (
              <SelectItem value={draftValue}>{draftValue}</SelectItem>
            )}
            {options.map((opt) => (
              <SelectItem key={opt} value={opt}>{opt}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    if (fieldType === 'multiselect') {
      const options = parseCustomFieldOptions(field.options);
      const selected = new Set(parseMultiSelectValues(draft));
      const orphanTokens = Array.from(selected).filter((token) => !options.includes(token));
      const toggleToken = (token: string) => {
        const next = new Set(selected);
        if (next.has(token)) next.delete(token);
        else next.add(token);
        setDraft(field.id, Array.from(next).join(', '));
      };
      return (
        <div id={`custom-field-panel-${field.id}`} role="group" aria-label={field.name} className="flex flex-wrap gap-1.5 rounded-md border p-2">
          {options.length === 0 && orphanTokens.length === 0 ? (
            <span className="text-xs text-muted-foreground">{t('noOptionsConfigured')}</span>
          ) : (
            <>
              {orphanTokens.map((token) => (
                <button
                  key={`orphan-${token}`}
                  type="button"
                  disabled={disabled}
                  aria-pressed={true}
                  title={token}
                  onClick={() => toggleToken(token)}
                  className="rounded-full bg-destructive/10 px-2.5 py-1 text-xs text-destructive ring-1 ring-destructive/40 transition disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {token}
                </button>
              ))}
              {options.map((opt) => {
                const active = selected.has(opt);
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    onClick={() => toggleToken(opt)}
                    className={`rounded-full px-2.5 py-1 text-xs ring-1 transition ${
                      active
                        ? 'bg-primary text-primary-foreground ring-primary'
                        : 'bg-muted text-foreground ring-transparent hover:bg-muted/70'
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {opt}
                  </button>
                );
              })}
            </>
          )}
        </div>
      );
    }
    if (fieldType === 'number') {
      const rules = field.validation_rules || {};
      return (
        <Input
          id={`custom-field-panel-${field.id}`}
          type="number"
          step={rules.integer_only ? '1' : 'any'}
          min={typeof rules.min_value === 'number' ? rules.min_value : undefined}
          max={typeof rules.max_value === 'number' ? rules.max_value : undefined}
          aria-label={field.name}
          aria-required={field.is_required || undefined}
          value={draft}
          onChange={(e) => setDraft(field.id, e.target.value)}
          disabled={disabled}
        />
      );
    }
    if (fieldType === 'date') {
      const rules = field.validation_rules || {};
      return (
        <DateField
          id={`custom-field-panel-${field.id}`}
          value={(draft || '').slice(0, 10)}
          onChange={(value) => setDraft(field.id, value)}
          disabled={disabled}
          required={field.is_required}
          min={typeof rules.min_date === 'string' ? rules.min_date.slice(0, 10) : undefined}
          max={typeof rules.max_date === 'string' ? rules.max_date.slice(0, 10) : undefined}
        />
      );
    }
    return (
      <Input
        id={`custom-field-panel-${field.id}`}
        aria-label={field.name}
        aria-required={field.is_required || undefined}
        value={draft}
        onChange={(e) => setDraft(field.id, e.target.value)}
        disabled={disabled}
      />
    );
  };

  if (!isLoading && !error && hideWhenEmpty && definitions.length === 0) {
    return null;
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="text-base">{t('customFields')}</CardTitle>
      </CardHeader>
      <CardContent>
        {error ? (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="flex flex-wrap items-center gap-2">
              {error}
              <Button type="button" size="sm" variant="outline" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>{t('retry')}</Button>
            </AlertDescription>
          </Alert>
        ) : isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('loading')}
          </div>
        ) : definitions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noCustomFieldsForEntity')}</p>
        ) : (
          <div className="space-y-4">
            {definitions.map((field) => {
              const existing = valuesByFieldId.get(field.id);
              const draft = drafts[field.id] ?? '';
              const original = existing?.value ?? '';
              // A never-saved field pre-filled from its default is not dirty
              // until the user actually changes it.
              const isUntouchedDefault = !existing && draft === (field.default_value ?? '');
              const isDirty = draft !== original && !isUntouchedDefault;
              const wantsClear = isDirty && !draft.trim();
              const clearBlocked = wantsClear && (!existing || field.is_required || !canClear);
              const validationError = getCustomFieldValidationError(field, draft, t);
              const inputId = `custom-field-panel-${field.id}`;
              const descriptionId = `custom-field-panel-${field.id}-desc`;
              const errorId = `custom-field-panel-${field.id}-error`;
              return (
                <div key={field.id} className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor={inputId} className="min-w-0 break-words text-sm font-medium">
                      {field.name}
                      {field.is_required && (
                        <>
                          <span className="ms-1 text-red-500" aria-hidden="true">*</span>
                          <span className="sr-only"> ({t('required')})</span>
                        </>
                      )}
                      {isDirty && <span className="ms-1 text-primary" aria-hidden="true">•</span>}
                    </Label>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge variant="outline" className="text-[10px]">
                        {{ text: t('textType'), number: t('numberType'), date: t('dateType'), boolean: t('booleanType'), select: t('selectType'), multiselect: t('multiselectType') }[String(field.field_type)] || String(field.field_type)}
                      </Badge>
                      {!readOnly && (
                        <Button
                          size="sm"
                          variant={isDirty ? 'default' : 'ghost'}
                          onClick={() => handleSave(field)}
                          disabled={savingFieldId !== null || !isDirty || clearBlocked || !!validationError}
                          aria-label={`${t('save')} ${field.name}`}
                          aria-describedby={validationError ? errorId : undefined}
                          className="gap-1"
                        >
                          {savingFieldId === field.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Save className="h-3.5 w-3.5" />
                          )}
                          {t('save')}
                        </Button>
                      )}
                    </div>
                  </div>
                  {field.description && (
                    <p id={descriptionId} className="text-xs text-muted-foreground">{field.description}</p>
                  )}
                  {renderInput(field)}
                  {!readOnly && validationError && (
                    <p id={errorId} className="text-xs text-destructive" role="alert">{validationError}</p>
                  )}
                  {!readOnly && clearBlocked && field.is_required && (
                    <p className="text-xs text-destructive">{t('fieldRequired', { field: field.name })}</p>
                  )}
                  {!readOnly && clearBlocked && !field.is_required && existing && !canClear && (
                    <p className="text-xs text-destructive">{t('customFieldClearRestricted', { field: field.name })}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
