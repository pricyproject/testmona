import { useState, useEffect, useRef } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateField } from '@/components/ui/DateField';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { AlertTriangle } from 'lucide-react';
import { useParams } from 'react-router-dom';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Plus, Edit, Trash2, MoreHorizontal, Settings } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { customFieldsAPI, parseCustomFieldOptions } from '@/lib/api';
import { CustomFieldDefinition, CustomFieldType } from '@/types';

export function CustomFields() {
  const { projectId: urlProjectId } = useParams();
  const { t, isRTL, language } = useTranslation();
  const { toast } = useToast();
  const [customFields, setCustomFields] = useState<CustomFieldDefinition[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingField, setEditingField] = useState<CustomFieldDefinition | null>(null);
  const [initialFieldState, setInitialFieldState] = useState<CustomFieldDefinition | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [fieldToDelete, setFieldToDelete] = useState<number | null>(null);
  const fieldNameInputRef = useRef<HTMLInputElement>(null);

  // Form state
  const [fieldName, setFieldName] = useState('');
  const [fieldType, setFieldType] = useState<CustomFieldType | ''>('');
  const [fieldDescription, setFieldDescription] = useState('');
  const [fieldSlug, setFieldSlug] = useState('');
  const [defaultValue, setDefaultValue] = useState('');
  const [isRequired, setIsRequired] = useState(false);
  const [fieldOptions, setFieldOptions] = useState<string[]>([]);
  const [optionsInput, setOptionsInput] = useState('');
  // Which entity types this field applies to. Defaults to test_case so
  // existing admin habits keep working until they opt in to the others.
  const [entityTypes, setEntityTypes] = useState<string[]>(['test_case']);
  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  
  // Validation rules state
  const [validationRules, setValidationRules] = useState<Record<string, any>>({});
  const [minLength, setMinLength] = useState('');
  const [maxLength, setMaxLength] = useState('');
  const [regexPattern, setRegexPattern] = useState('');
  const [minValue, setMinValue] = useState('');
  const [maxValue, setMaxValue] = useState('');
  const [integerOnly, setIntegerOnly] = useState(false);
  const [minDate, setMinDate] = useState('');
  const [maxDate, setMaxDate] = useState('');
  const [futureOnly, setFutureOnly] = useState(false);
  const [pastOnly, setPastOnly] = useState(false);

  const currentProjectId =
    urlProjectId && /^\d+$/.test(urlProjectId) ? parseInt(urlProjectId, 10) : null;
  // Field definitions are project config: deletion is a manager+ action (testers
  // can create/edit but not delete). Use the project-scoped write permission
  // (not the global one) so Add/Edit gating matches the backend checks.
  const { canWrite, canManageProject } = useProjectPermissions(currentProjectId);

  useEffect(() => {
    if (!currentProjectId) {
      setLoading(false);
      setLoadError(t('invalidProjectId'));
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const fields = await customFieldsAPI.getDefinitions(currentProjectId, undefined, controller.signal);
        if (!cancelled) setCustomFields(Array.isArray(fields) ? fields : []);
      } catch (error: any) {
        if (cancelled || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED') return;
        if (!cancelled) handleLoadError(error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentProjectId]);

  const handleLoadError = (error: any) => {
      console.error('Failed to load custom fields:', error);
      let errorMessage = t('failedToLoadCustomFields');
      let title = t('error');
      
      if (error.response?.status === 404) {
        title = t('projectNotFound');
        errorMessage = error.response?.data?.detail || errorMessage;
      } else if (error.response?.status === 403) {
        title = t('customFieldAccessDenied');
        errorMessage = error.response?.data?.detail || errorMessage;
      } else if (error.response?.status === 422) {
        title = t('customFieldValidationError');
        // FastAPI validation errors return detail as an array of objects or a single object
        const detail = error.response?.data?.detail;
        if (Array.isArray(detail) && detail.length > 0) {
          errorMessage = detail.map((err: any) => err.msg || err.message || JSON.stringify(err)).join(', ');
        } else if (typeof detail === 'object' && detail !== null) {
          errorMessage = detail.msg || detail.message || JSON.stringify(detail);
        } else if (typeof detail === 'string') {
          errorMessage = detail;
        }
      } else {
        errorMessage = error.response?.data?.detail || errorMessage;
      }
      
      setLoadError(errorMessage);
      toast({
        title,
        description: errorMessage,
        variant: "destructive",
      });
  };

  const loadData = async () => {
    if (!currentProjectId) {
      setLoading(false);
      setLoadError(t('invalidProjectId'));
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const fields = await customFieldsAPI.getDefinitions(currentProjectId);
      setCustomFields(Array.isArray(fields) ? fields : []);
    } catch (error: any) {
      handleLoadError(error);
    } finally {
      setLoading(false);
    }
  };

  // Auto-generate slug from name
  const generateSlug = (name: string) => {
    if (!name || !name.trim()) return 'field';
    return name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s]+/g, '')
      .replace(/\s+/g, '_')
      .replace(/^_+|_+$/g, '')
      .substring(0, 100) || 'field';
  };

  const parseOptionsInput = (value: string): string[] =>
    Array.from(new Set(value.split(',').map((opt) => opt.trim()).filter((opt) => opt.length > 0)));

  const currentOptions = parseOptionsInput(optionsInput);
  const hasDuplicateOptions = optionsInput.split(',').map((o) => o.trim()).filter(Boolean).length !== currentOptions.length;

  useEffect(() => {
    // Only auto-generate the slug until the user edits it manually (or is
    // editing an existing field, whose slug is locked).
    if (fieldName && !slugTouched && !editingField) {
      setFieldSlug(generateSlug(fieldName));
    }
  }, [fieldName, editingField, slugTouched]);

  // Auto-focus on name input when dialog opens (cancelled on quick close)
  useEffect(() => {
    if (!dialogOpen) return;
    const timer = setTimeout(() => fieldNameInputRef.current?.focus(), 100);
    return () => clearTimeout(timer);
  }, [dialogOpen]);

  // Warn on browser navigation/refresh while the dialog has unsaved edits
  useEffect(() => {
    if (!dialogOpen || !hasUnsavedChanges) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dialogOpen, hasUnsavedChanges]);

  // Track unsaved changes (every editable aspect) and validate
  useEffect(() => {
    const initialRules = initialFieldState?.validation_rules || {};
    const rulesChanged =
      minLength !== (initialRules.min_length?.toString() || '') ||
      maxLength !== (initialRules.max_length?.toString() || '') ||
      regexPattern !== (initialRules.regex_pattern || '') ||
      minValue !== (initialRules.min_value?.toString() || '') ||
      maxValue !== (initialRules.max_value?.toString() || '') ||
      integerOnly !== (initialRules.integer_only || false) ||
      minDate !== ((initialRules.min_date || '').slice(0, 10)) ||
      maxDate !== ((initialRules.max_date || '').slice(0, 10)) ||
      futureOnly !== (initialRules.future_only || false) ||
      pastOnly !== (initialRules.past_only || false);
    const initialOptions = initialFieldState ? parseCustomFieldOptions(initialFieldState.options) : [];
    const optionsChanged = currentOptions.join('\u0001') !== initialOptions.join('\u0001');
    const initialEntityTypes = Array.isArray(initialFieldState?.entity_types) && initialFieldState.entity_types.length > 0
      ? [...initialFieldState.entity_types].sort().join(',')
      : 'test_case';
    const entityTypesChanged = [...entityTypes].sort().join(',') !== initialEntityTypes;

    if (editingField && initialFieldState) {
      const hasChanges =
        fieldName !== initialFieldState.name ||
        fieldType !== initialFieldState.field_type ||
        fieldDescription !== (initialFieldState.description || '') ||
        fieldSlug !== (initialFieldState.slug || generateSlug(initialFieldState.name)) ||
        isRequired !== initialFieldState.is_required ||
        defaultValue !== (initialFieldState.default_value || '') ||
        optionsChanged ||
        entityTypesChanged ||
        rulesChanged;
      setHasUnsavedChanges(hasChanges);
    } else {
      // For new fields, dirty once anything beyond the defaults is touched
      setHasUnsavedChanges(
        fieldName.trim() !== '' ||
        fieldDescription.trim() !== '' ||
        fieldSlug.trim() !== '' ||
        fieldType !== '' ||
        isRequired ||
        (defaultValue !== '' && defaultValue !== 'none') ||
        optionsInput.trim() !== '' ||
        entityTypesChanged ||
        rulesChanged
      );
    }

    // Validate field name uniqueness (trim-insensitive)
    const errors: Record<string, string> = {};
    if (fieldName.trim()) {
      const duplicateName = customFields.find(
        f => f.name.trim().toLowerCase() === fieldName.trim().toLowerCase() && f.id !== editingField?.id
      );
      if (duplicateName) {
        errors.fieldName = t('duplicateFieldName');
      }
    }

    // Validate slug uniqueness (trim-insensitive, legacy rows may lack slug)
    if (fieldSlug.trim()) {
      const duplicateSlug = customFields.find(
        f => (f.slug || generateSlug(f.name)).trim().toLowerCase() === fieldSlug.trim().toLowerCase() && f.id !== editingField?.id
      );
      if (duplicateSlug) {
        errors.fieldSlug = t('duplicateFieldSlug');
      }
      if (/\s/.test(fieldSlug)) {
        errors.fieldSlug = t('customFieldSlugWhitespace');
      }
    }

    // Options rules for select/multiselect
    if (fieldType === 'select' || fieldType === 'multiselect') {
      if (currentOptions.length === 0) {
        errors.options = t('fieldRequired', { field: t('options') });
      } else if (hasDuplicateOptions) {
        errors.options = t('customFieldDuplicateOptions');
      }
    }

    // Cross-field validation-rule checks
    if ((fieldType === 'text' || fieldType === 'select' || fieldType === 'multiselect') && minLength && maxLength) {
      if (parseInt(minLength, 10) > parseInt(maxLength, 10)) {
        errors.minLength = t('customFieldMinExceedsMax');
      }
    }
    if (fieldType === 'number' && minValue && maxValue && parseFloat(minValue) > parseFloat(maxValue)) {
      errors.minValue = t('customFieldMinExceedsMax');
    }
    if (fieldType === 'date') {
      if (minDate && maxDate && minDate > maxDate) {
        errors.minDate = t('customFieldMinExceedsMax');
      }
      if (futureOnly && pastOnly) {
        errors.futureOnly = t('customFieldFuturePastConflict');
      }
    }
    if (fieldType === 'text' && regexPattern) {
      try {
        new RegExp(regexPattern);
      } catch {
        errors.regexPattern = t('customFieldInvalidRegex');
      }
    }
    if (fieldType === 'select') {
      if (minLength && parseInt(minLength, 10) > 1) {
        errors.minLength = t('customFieldMinExceedsMax');
      }
      if (maxLength && parseInt(maxLength, 10) < 1) {
        errors.maxLength = t('customFieldMinExceedsMax');
      }
    }

    setValidationErrors(errors);
  }, [fieldName, fieldSlug, fieldDescription, fieldType, isRequired, defaultValue, optionsInput, entityTypes, minLength, maxLength, regexPattern, minValue, maxValue, integerOnly, minDate, maxDate, futureOnly, pastOnly, customFields, editingField, initialFieldState, language]);

  const isSaving = isCreating || isUpdating;
  const hasValidationErrors = Object.keys(validationErrors).length > 0;

  const buildValidationRules = (): Record<string, any> | null => {
    const rules: Record<string, any> = {};
    if (fieldType === 'text' || fieldType === 'select' || fieldType === 'multiselect') {
      if (minLength) rules.min_length = parseInt(minLength, 10);
      if (maxLength) rules.max_length = parseInt(maxLength, 10);
      if (regexPattern && fieldType === 'text') rules.regex_pattern = regexPattern;
    } else if (fieldType === 'number') {
      if (minValue) rules.min_value = parseFloat(minValue);
      if (maxValue) rules.max_value = parseFloat(maxValue);
      if (integerOnly) rules.integer_only = true;
    } else if (fieldType === 'date') {
      if (minDate) rules.min_date = minDate;
      if (maxDate) rules.max_date = maxDate;
      if (futureOnly) rules.future_only = true;
      if (pastOnly) rules.past_only = true;
    }
    return Object.keys(rules).length > 0 ? rules : null;
  };

  // Explicit nulls (not undefined) so updates can clear a previously stored
  // default/options/rules instead of silently keeping them.
  const buildDefinitionPayload = () => ({
    name: fieldName.trim(),
    field_type: fieldType,
    description: fieldDescription,
    is_required: isRequired,
    slug: (fieldSlug.trim() || generateSlug(fieldName)).toLowerCase(),
    default_value: defaultValue && defaultValue !== 'none' ? defaultValue : null,
    options:
      fieldType === 'select' || fieldType === 'multiselect'
        ? currentOptions
        : null,
    validation_rules: buildValidationRules(),
    entity_types: entityTypes.length > 0 ? entityTypes : ['test_case'],
  });

  const canSubmitForm =
    !!fieldName.trim() &&
    !!fieldType &&
    !hasValidationErrors &&
    !isSaving &&
    !((fieldType === 'select' || fieldType === 'multiselect') && currentOptions.length === 0);

  const handleCreateField = async () => {
    if (isSaving || !canSubmitForm) return;
    if (!currentProjectId) {
      toast({
        title: t('error'),
        description: t('invalidProjectId'),
        variant: "destructive",
      });
      return;
    }

    try {
      setIsCreating(true);
      const newField = await customFieldsAPI.createDefinition({
        ...buildDefinitionPayload(),
        project_id: currentProjectId,
      });

      setCustomFields(prev => [...prev, newField]);
      resetForm();
      setHasUnsavedChanges(false);
      setDialogOpen(false);
      toast({
        title: t('success'),
        description: t('customFieldCreatedSuccess'),
      });
    } catch (error: any) {
      console.error('Failed to create field:', error);
      let errorMessage = t('failedToCreateCustomField');
      let title = t('error');
      
      if (error.response?.status === 409) {
        title = t('customFieldConflict');
        errorMessage = error.response?.data?.detail || errorMessage;
      } else if (error.response?.status === 422) {
        title = t('customFieldValidationError');
        // FastAPI validation errors return detail as an array of objects or a single object
        const detail = error.response?.data?.detail;
        if (Array.isArray(detail) && detail.length > 0) {
          errorMessage = detail.map((err: any) => err.msg || err.message || JSON.stringify(err)).join(', ');
        } else if (typeof detail === 'object' && detail !== null) {
          errorMessage = detail.msg || detail.message || JSON.stringify(detail);
        } else if (typeof detail === 'string') {
          errorMessage = detail;
        }
      } else if (error.response?.status === 403) {
        title = t('customFieldAccessDenied');
        errorMessage = error.response?.data?.detail || errorMessage;
      } else {
        errorMessage = error.response?.data?.detail || errorMessage;
      }
      
      toast({
        title,
        description: errorMessage,
        variant: "destructive",
      });
    } finally {
      setIsCreating(false);
    }
  };

  const handleDialogClose = (open: boolean) => {
    if (!open && isSaving) return;
    if (!open && hasUnsavedChanges) {
      setShowUnsavedDialog(true);
    } else {
      setDialogOpen(open);
      if (!open) {
        resetForm();
        setEditingField(null);
        setHasUnsavedChanges(false);
        setTouchedFields({});
        setInitialFieldState(null);
      }
    }
  };

  const handleUnsavedConfirm = (discard: boolean) => {
    setShowUnsavedDialog(false);
    if (discard) {
      resetForm();
      setEditingField(null);
      setHasUnsavedChanges(false);
      setTouchedFields({});
      setDialogOpen(false);
      setInitialFieldState(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!canSubmitForm) return;
      if (editingField) {
        handleUpdateField();
      } else {
        handleCreateField();
      }
    }
  };

  // Switching type clears type-specific state so stale options/rules/default
  // from the previous type cannot resurrect or leak into the payload.
  const handleFieldTypeChange = (value: string) => {
    setFieldType(value as CustomFieldType);
    setFieldOptions([]);
    setOptionsInput('');
    setDefaultValue('');
    setMinLength('');
    setMaxLength('');
    setRegexPattern('');
    setMinValue('');
    setMaxValue('');
    setIntegerOnly(false);
    setMinDate('');
    setMaxDate('');
    setFutureOnly(false);
    setPastOnly(false);
  };

  const handleEditField = (field: CustomFieldDefinition) => {
    setSlugTouched(true);
    setEditingField(field);
    setInitialFieldState(field);
    setFieldName(field.name);
    setFieldType(field.field_type);
    setDefaultValue(field.default_value || '');
    setFieldDescription(field.description || '');
    setFieldSlug(field.slug || generateSlug(field.name));
    setIsRequired(field.is_required);
    const existingTargets = Array.isArray(field.entity_types) ? field.entity_types : null;
    setEntityTypes(existingTargets && existingTargets.length > 0 ? existingTargets : ['test_case']);
    // Load existing options if available (accepts legacy dict shapes too)
    if (field.options && (field.field_type === 'select' || field.field_type === 'multiselect')) {
      const optionsValues = parseCustomFieldOptions(field.options);
      setFieldOptions(optionsValues);
      setOptionsInput(optionsValues.join(', '));
    } else {
      setFieldOptions([]);
      setOptionsInput('');
    }
    // Load existing validation rules
    const rules = field.validation_rules || {};
    setMinLength(rules.min_length?.toString() || '');
    setMaxLength(rules.max_length?.toString() || '');
    setRegexPattern(rules.regex_pattern || '');
    setMinValue(rules.min_value?.toString() || '');
    setMaxValue(rules.max_value?.toString() || '');
    setIntegerOnly(rules.integer_only || false);
    setMinDate((rules.min_date || '').slice(0, 10));
    setMaxDate((rules.max_date || '').slice(0, 10));
    setFutureOnly(rules.future_only || false);
    setPastOnly(rules.past_only || false);
    setDialogOpen(true);
  };

  const handleUpdateField = async () => {
    if (!editingField || isSaving || !canSubmitForm) return;

    try {
      setIsUpdating(true);
      const updatedField = await customFieldsAPI.updateDefinition(editingField.id, buildDefinitionPayload());

      setCustomFields(prev => prev.map(f => f.id === editingField.id ? updatedField : f));
      resetForm();
      setHasUnsavedChanges(false);
      setDialogOpen(false);
      setEditingField(null);
      setInitialFieldState(null);
      toast({
        title: t('success'),
        description: t('customFieldUpdatedSuccess'),
      });
    } catch (error: any) {
      console.error('Failed to update field:', error);
      let errorMessage = t('failedToUpdateCustomField');
      let title = t('error');
      
      if (error.response?.status === 409) {
        title = t('customFieldConflict');
        errorMessage = error.response?.data?.detail || errorMessage;
      } else if (error.response?.status === 422) {
        title = t('customFieldValidationError');
        // FastAPI validation errors return detail as an array of objects or a single object
        const detail = error.response?.data?.detail;
        if (Array.isArray(detail) && detail.length > 0) {
          errorMessage = detail.map((err: any) => err.msg || err.message || JSON.stringify(err)).join(', ');
        } else if (typeof detail === 'object' && detail !== null) {
          errorMessage = detail.msg || detail.message || JSON.stringify(detail);
        } else if (typeof detail === 'string') {
          errorMessage = detail;
        }
      } else if (error.response?.status === 403) {
        title = t('customFieldAccessDenied');
        errorMessage = error.response?.data?.detail || errorMessage;
      } else {
        errorMessage = error.response?.data?.detail || errorMessage;
      }
      
      toast({
        title,
        description: errorMessage,
        variant: "destructive",
      });
    } finally {
      setIsUpdating(false);
    }
  };

  const handleDeleteField = async (fieldId: number) => {
    setShowDeleteDialog(true);
    setFieldToDelete(fieldId);
  };

  const handleConfirmDelete = async () => {
    if (!fieldToDelete || isDeleting) return;

    try {
      setIsDeleting(true);
      await customFieldsAPI.deleteDefinition(fieldToDelete);
      setCustomFields(prev => prev.filter(f => f.id !== fieldToDelete));
      toast({
        title: t('success'),
        description: t('customFieldDeletedSuccess'),
      });
    } catch (error: any) {
      console.error('Failed to delete field:', error);
      let errorMessage = t('failedToDeleteCustomField');
      let title = t('error');
      
      if (error.response?.status === 409) {
        title = t('customFieldConflict');
        errorMessage = error.response?.data?.detail || errorMessage;
      } else if (error.response?.status === 422) {
        title = t('customFieldValidationError');
        // FastAPI validation errors return detail as an array of objects or a single object
        const detail = error.response?.data?.detail;
        if (Array.isArray(detail) && detail.length > 0) {
          errorMessage = detail.map((err: any) => err.msg || err.message || JSON.stringify(err)).join(', ');
        } else if (typeof detail === 'object' && detail !== null) {
          errorMessage = detail.msg || detail.message || JSON.stringify(detail);
        } else if (typeof detail === 'string') {
          errorMessage = detail;
        }
      } else if (error.response?.status === 403) {
        title = t('customFieldAccessDenied');
        errorMessage = error.response?.data?.detail || errorMessage;
      } else {
        errorMessage = error.response?.data?.detail || errorMessage;
      }
      
      toast({
        title,
        description: errorMessage,
        variant: "destructive",
      });
    } finally {
      setIsDeleting(false);
      setShowDeleteDialog(false);
      setFieldToDelete(null);
    }
  };

  const resetForm = () => {
    setSlugTouched(false);
    setFieldName('');
    setFieldType('');
    setFieldDescription('');
    setFieldSlug('');
    setDefaultValue('');
    setIsRequired(false);
    setFieldOptions([]);
    setOptionsInput('');
    setEntityTypes(['test_case']);
    setTouchedFields({});
    setValidationErrors({});
    // Reset validation rules
    setMinLength('');
    setMaxLength('');
    setRegexPattern('');
    setMinValue('');
    setMaxValue('');
    setIntegerOnly(false);
    setMinDate('');
    setMaxDate('');
    setFutureOnly(false);
    setPastOnly(false);
  };

  const getFieldTypeColor = (type: string) => {
    const colors: Record<string, string> = {
      text: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200',
      number: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
      date: 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200',
      boolean: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200',
      select: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200',
      multiselect: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-200'
    };
    return colors[type] || 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200';
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">{t('customFieldsTitle')}</h1>
          <p className="text-muted-foreground">{t('customFieldsDescription')}</p>
        </div>
      </div>

      <div className="space-y-6">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle>{t('customFieldDefinitions')}</CardTitle>
                <p className="text-sm text-muted-foreground">{t('customFieldDefinitionsDesc')}</p>
              </div>
              <Dialog open={dialogOpen} onOpenChange={handleDialogClose}>
                {canWrite && (
                  <DialogTrigger asChild>
                    <Button onClick={() => { resetForm(); setEditingField(null); }}>
                      <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />
                      {t('addField')}
                    </Button>
                  </DialogTrigger>
                )}
                <DialogContent isRTL={isRTL} onKeyDown={handleKeyDown} className="max-w-lg max-h-[90vh]">
                  <DialogHeader className="space-y-2 pb-4">
                    <DialogTitle id="custom-field-dialog-title" className="text-xl font-semibold">
                      {editingField ? t('editCustomField') : t('createCustomField')}
                    </DialogTitle>
                    <DialogDescription className="text-sm text-muted-foreground">
                      {editingField ? t('editCustomFieldDesc') : t('createCustomFieldDesc')}
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-4 py-2 max-h-[calc(90vh-200px)] overflow-y-auto px-4" role="form" aria-labelledby="custom-field-dialog-title">
                    {/* Field Name */}
                    <div className="space-y-2">
                      <Label htmlFor="field-name" className="text-sm font-medium">{t('customFieldName')} <span className="text-red-500" aria-hidden="true">*</span><span className="sr-only"> ({t('required')})</span></Label>
                      <Input
                        ref={fieldNameInputRef}
                        id="field-name"
                        value={fieldName}
                        disabled={isSaving}
                        onChange={(e) => setFieldName(e.target.value)}
                        onBlur={() => setTouchedFields({...touchedFields, fieldName: true})}
                        className={
                          (touchedFields.fieldName && fieldName.trim() === '') || validationErrors.fieldName
                            ? 'border-red-300 focus:border-red-500'
                            : ''
                        }
                        placeholder={t('enterFieldName')}
                        maxLength={100}
                        required
                        aria-required="true"
                        aria-invalid={!!validationErrors.fieldName || (touchedFields.fieldName && fieldName.trim() === '')}
                        aria-describedby={validationErrors.fieldName || (touchedFields.fieldName && fieldName.trim() === '') ? 'field-name-error' : undefined}
                      />
                      {validationErrors.fieldName ? (
                        <p id="field-name-error" className="text-xs text-red-500" role="alert">
                          {validationErrors.fieldName}
                        </p>
                      ) : touchedFields.fieldName && fieldName.trim() === '' ? (
                        <p id="field-name-error" className="text-xs text-red-500" role="alert">
                          {t('fieldRequired', { field: t('customFieldName') })}
                        </p>
                      ) : null}
                      <div className="flex justify-end text-xs text-muted-foreground">
                        <span>{fieldName.length}/100</span>
                      </div>
                    </div>

                    {/* Field Type */}
                    <div className="space-y-2">
                      <Label htmlFor="field-type" className="text-sm font-medium">{t('customFieldType')} <span className="text-red-500">*</span></Label>
                      <Select value={fieldType} onValueChange={handleFieldTypeChange}>
                        <SelectTrigger id="field-type" className="w-full" aria-required="true">
                          <SelectValue placeholder={t('selectFieldType')} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="text">{t('textType')}</SelectItem>
                          <SelectItem value="number">{t('numberType')}</SelectItem>
                          <SelectItem value="date">{t('dateType')}</SelectItem>
                          <SelectItem value="boolean">{t('booleanType')}</SelectItem>
                          <SelectItem value="select">{t('selectType')}</SelectItem>
                          <SelectItem value="multiselect">{t('multiselectType')}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Default Value for boolean - grouped with field type */}
                    {fieldType === 'boolean' && (
                      <div className="space-y-2">
                        <Label htmlFor="default-value" className="text-sm font-medium">{t('defaultValue')}</Label>
                        <Select value={defaultValue} onValueChange={setDefaultValue}>
                          <SelectTrigger id="default-value" className="w-full">
                            <SelectValue placeholder={t('selectDefaultValue')} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">{t('noDefaultValue')}</SelectItem>
                            <SelectItem value="true">{t('true')}</SelectItem>
                            <SelectItem value="false">{t('false')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    {/* Default Value for non-boolean types */}
                    {fieldType && fieldType !== 'boolean' && (
                      <div className="space-y-2">
                        <Label htmlFor="default-value-input" className="text-sm font-medium">{t('defaultValue')}</Label>
                        {fieldType === 'select' ? (
                          <Select value={defaultValue || 'none'} onValueChange={(v) => setDefaultValue(v === 'none' ? '' : v)} disabled={isSaving}>
                            <SelectTrigger id="default-value-input" className="w-full">
                              <SelectValue placeholder={t('selectDefaultValue')} />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">{t('noDefaultValue')}</SelectItem>
                              {currentOptions.map((option) => (
                                <SelectItem key={option} value={option}>{option}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : fieldType === 'date' ? (
                          <DateField id="default-value-input" value={defaultValue} onChange={setDefaultValue} disabled={isSaving} />
                        ) : (
                          <Input
                            id="default-value-input"
                            type={fieldType === 'number' ? 'number' : 'text'}
                            step={fieldType === 'number' ? 'any' : undefined}
                            value={defaultValue}
                            disabled={isSaving}
                            onChange={(e) => setDefaultValue(e.target.value)}
                            placeholder={t('enterCustomFieldValue')}
                          />
                        )}
                      </div>
                    )}

                    {/* Slug (locked while editing: external identifier) */}
                    <div className="space-y-2">
                      <Label htmlFor="field-slug" className="text-sm font-medium">{t('fieldSlug')}</Label>
                      <Input
                        id="field-slug"
                        dir="ltr"
                        value={fieldSlug}
                        disabled={isSaving || !!editingField}
                        onChange={(e) => { setSlugTouched(true); setFieldSlug(e.target.value); }}
                        onBlur={() => setTouchedFields({...touchedFields, fieldSlug: true})}
                        className={
                          validationErrors.fieldSlug ? 'border-red-300 focus:border-red-500' : ''
                        }
                        placeholder={t('fieldSlugPlaceholder')}
                        maxLength={100}
                        aria-invalid={!!validationErrors.fieldSlug}
                        aria-describedby={validationErrors.fieldSlug ? 'field-slug-error' : editingField ? 'field-slug-hint' : undefined}
                      />
                      {editingField && (
                        <p id="field-slug-hint" className="text-xs text-muted-foreground">{t('customFieldSlugLocked')}</p>
                      )}
                      {validationErrors.fieldSlug && (
                        <p id="field-slug-error" className="text-xs text-red-500" role="alert">
                          {validationErrors.fieldSlug}
                        </p>
                      )}
                    </div>

                    {/* Description */}
                    <div className="space-y-2">
                      <Label htmlFor="field-description" className="text-sm font-medium">{t('customFieldDescLabel')}</Label>
                      <Textarea
                        id="field-description"
                        disabled={isSaving}
                        value={fieldDescription}
                        onChange={(e) => setFieldDescription(e.target.value)}
                        placeholder={t('customFieldDescPlaceholder')}
                        rows={3}
                        maxLength={500}
                        className="resize-none"
                      />
                      <div className="flex justify-end text-xs text-muted-foreground">
                        <span>{fieldDescription.length}/500</span>
                      </div>
                    </div>

                    {/* Options for select/multiselect */}
                    {(fieldType === 'select' || fieldType === 'multiselect') && (
                      <div className="space-y-2">
                        <Label htmlFor="field-options" className="text-sm font-medium">{t('options')} <span className="text-red-500" aria-hidden="true">*</span><span className="sr-only"> ({t('required')})</span></Label>
                        <Textarea
                          id="field-options"
                          value={optionsInput}
                          disabled={isSaving}
                          onChange={(e) => {
                            setOptionsInput(e.target.value);
                            setFieldOptions(parseOptionsInput(e.target.value));
                          }}
                          placeholder={t('optionsPlaceholder')}
                          rows={3}
                          aria-required="true"
                          aria-invalid={!!validationErrors.options}
                          aria-describedby={validationErrors.options ? 'field-options-error' : 'field-options-helper'}
                          className="resize-none"
                        />
                        <p id="field-options-helper" className="text-xs text-muted-foreground">{t('optionsHelper')}</p>
                        {validationErrors.options && (
                          <p id="field-options-error" className="text-xs text-red-500" role="alert">{validationErrors.options}</p>
                        )}
                        {fieldOptions.length > 0 && (
                          <div className="flex flex-wrap gap-2 mt-2">
                            {fieldOptions.map((option, index) => (
                              <span
                                key={index}
                                className="inline-flex items-center px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-medium border border-blue-200"
                              >
                                {option}
                                <button
                                  type="button"
                                  aria-label={`${t('delete')} "${option}"`}
                                  disabled={isSaving}
                                  onClick={() => {
                                    const newOptions = fieldOptions.filter((_, i) => i !== index);
                                    setFieldOptions(newOptions);
                                    setOptionsInput(newOptions.join(', '));
                                  }}
                                  className={`${isRTL ? 'mr-1.5' : 'ml-1.5'} hover:text-blue-900 transition-colors`}
                                >
                                  <span aria-hidden="true">×</span>
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Validation Rules */}
                    {fieldType && fieldType !== 'boolean' && (
                      <div className="space-y-4 pt-4 border-t">
                        <Label className="text-sm font-semibold">{t('validationRules')}</Label>
                        {[validationErrors.minLength, validationErrors.maxLength, validationErrors.minValue, validationErrors.minDate, validationErrors.futureOnly, validationErrors.regexPattern]
                          .filter(Boolean)
                          .map((message, index) => (
                            <p key={index} className="text-xs text-red-500" role="alert">{message}</p>
                          ))}
                        
                        {/* Text/Select/Multiselect validation */}
                        {(fieldType === 'text' || fieldType === 'select' || fieldType === 'multiselect') && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="space-y-2">
                              <Label htmlFor="min-length" className="text-xs">{t('minLength')}</Label>
                              <Input
                                id="min-length"
                                disabled={isSaving}
                                type="number"
                                min="0"
                                value={minLength}
                                onChange={(e) => setMinLength(e.target.value)}
                                placeholder="0"
                                className="text-sm"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor="max-length" className="text-xs">{t('maxLength')}</Label>
                              <Input
                                id="max-length"
                                disabled={isSaving}
                                type="number"
                                min="0"
                                value={maxLength}
                                onChange={(e) => setMaxLength(e.target.value)}
                                placeholder="1000"
                                className="text-sm"
                              />
                            </div>
                          </div>
                        )}

                        {/* Text regex pattern */}
                        {fieldType === 'text' && (
                          <div className="space-y-2">
                            <Label htmlFor="regex-pattern" className="text-xs">{t('regexPattern')}</Label>
                            <Input
                              id="regex-pattern"
                              dir="ltr"
                              disabled={isSaving}
                              value={regexPattern}
                              onChange={(e) => setRegexPattern(e.target.value)}
                              placeholder={t('regexPatternPlaceholder')}
                              className="text-sm font-mono"
                            />
                            <p className="text-xs text-muted-foreground">{t('regexPatternHelper')}</p>
                          </div>
                        )}

                        {/* Number validation */}
                        {fieldType === 'number' && (
                          <div className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div className="space-y-2">
                                <Label htmlFor="min-value" className="text-xs">{t('minValue')}</Label>
                                <Input
                                  id="min-value"
                                  disabled={isSaving}
                                  type="number"
                                  value={minValue}
                                  onChange={(e) => setMinValue(e.target.value)}
                                  placeholder="0"
                                  className="text-sm"
                                />
                              </div>
                              <div className="space-y-2">
                                <Label htmlFor="max-value" className="text-xs">{t('maxValue')}</Label>
                                <Input
                                  id="max-value"
                                  disabled={isSaving}
                                  type="number"
                                  value={maxValue}
                                  onChange={(e) => setMaxValue(e.target.value)}
                                  placeholder="100"
                                  className="text-sm"
                                />
                              </div>
                            </div>
                            <div className={`flex items-center ${isRTL ? 'space-x-reverse space-x-2' : 'space-x-2'}`}>
                              <Checkbox
                                id="integer-only"
                                checked={integerOnly}
                                onCheckedChange={(checked) => setIntegerOnly(checked as boolean)}
                              />
                              <Label htmlFor="integer-only" className="text-xs">{t('integerOnly')}</Label>
                            </div>
                          </div>
                        )}

                        {/* Date validation */}
                        {fieldType === 'date' && (
                          <div className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div className="space-y-2">
                                <Label htmlFor="min-date" className="text-xs">{t('minDate')}</Label>
                                <DateField
                                  id="min-date"
                                  value={minDate}
                                  onChange={setMinDate}
                                  className="text-sm"
                                />
                              </div>
                              <div className="space-y-2">
                                <Label htmlFor="max-date" className="text-xs">{t('maxDate')}</Label>
                                <DateField
                                  id="max-date"
                                  value={maxDate}
                                  onChange={setMaxDate}
                                  className="text-sm"
                                />
                              </div>
                            </div>
                            <div className={`flex items-center ${isRTL ? 'space-x-reverse space-x-4' : 'space-x-4'}`}>
                              <div className={`flex items-center ${isRTL ? 'space-x-reverse space-x-2' : 'space-x-2'}`}>
                                <Checkbox
                                  id="future-only"
                                  checked={futureOnly}
                                  onCheckedChange={(checked) => setFutureOnly(checked as boolean)}
                                />
                                <Label htmlFor="future-only" className="text-xs">{t('futureDatesOnly')}</Label>
                              </div>
                              <div className={`flex items-center ${isRTL ? 'space-x-reverse space-x-2' : 'space-x-2'}`}>
                                <Checkbox
                                  id="past-only"
                                  checked={pastOnly}
                                  onCheckedChange={(checked) => setPastOnly(checked as boolean)}
                                />
                                <Label htmlFor="past-only" className="text-xs">{t('pastDatesOnly')}</Label>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Required Checkbox */}
                    <div className={`flex items-center ${isRTL ? 'space-x-reverse space-x-2' : 'space-x-2'} pt-1`}>
                      <Checkbox
                        id="required"
                        checked={isRequired}
                        onCheckedChange={(checked) => setIsRequired(checked === true)}
                        aria-checked={isRequired}
                      />
                      <Label htmlFor="required" className="text-sm font-medium cursor-pointer">{t('thisFieldIsRequired')}</Label>
                    </div>

                    {/* Entity types this field applies to */}
                    <div className="space-y-2 pt-2 border-t">
                      <Label className="text-sm font-medium">{t('appliesTo')}</Label>
                      <p className="text-xs text-muted-foreground">{t('appliesToDescription')}</p>
                      <div className="grid grid-cols-2 gap-2">
                        {([
                          { key: 'test_case', label: t('testCase') },
                          { key: 'test_run', label: t('testRun') },
                          { key: 'defect', label: t('defect') },
                          { key: 'requirement', label: t('requirement') },
                        ] as const).map((target) => {
                          const checked = entityTypes.includes(target.key);
                          const isLastChecked = checked && entityTypes.length === 1;
                          return (
                            <label
                              key={target.key}
                              className={`flex items-center gap-2 rounded-md border p-2 text-sm cursor-pointer ${
                                checked ? 'border-primary bg-primary/5' : 'border-input'
                              } ${isLastChecked ? 'opacity-90' : ''}`}
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(next) => {
                                  setEntityTypes((prev) => {
                                    if (next === true) {
                                      return prev.includes(target.key) ? prev : [...prev, target.key];
                                    }
                                    // Prevent deselecting the last one — every field
                                    // must apply to at least one entity.
                                    if (prev.length === 1 && prev[0] === target.key) return prev;
                                    return prev.filter((k) => k !== target.key);
                                  });
                                }}
                              />
                              <span>{target.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                  <DialogFooter className="flex-col sm:flex-row gap-2 pt-4">
                    <div className="text-xs text-muted-foreground mb-2 sm:mb-0 sm:me-auto">
                      {t('ctrlEnterToSubmit')}
                    </div>
                    <Button
                      variant="outline"
                      disabled={isSaving}
                      onClick={() => handleDialogClose(false)}
                    >
                      {t('cancel')}
                    </Button>
                    <Button
                      onClick={editingField ? handleUpdateField : handleCreateField}
                      disabled={!canSubmitForm}
                    >
                      {isCreating || isUpdating ? t('saving') : (editingField ? t('updateField') : t('createField'))}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>

              {/* Unsaved Changes Confirmation Dialog */}
              <Dialog open={showUnsavedDialog} onOpenChange={setShowUnsavedDialog}>
                <DialogContent isRTL={isRTL} className="sm:max-w-[400px]">
                  <DialogHeader>
                    <DialogTitle>{t('unsavedChangesTitle')}</DialogTitle>
                    <DialogDescription>
                      {t('unsavedChangesModalMessage')}
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => handleUnsavedConfirm(true)}>
                      {t('discardChangesModal')}
                    </Button>
                    <Button onClick={() => handleUnsavedConfirm(false)}>
                      {t('keepEditingModal')}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>

              {/* Delete Confirmation Dialog */}
              <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
                <AlertDialogContent isRTL={isRTL} className="sm:max-w-[400px]">
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('deleteCustomField')}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t('deleteCustomFieldConfirm')}{' '}
                      {(() => {
                        const target = customFields.find((f) => f.id === fieldToDelete);
                        return target ? <strong>{target.name}</strong> : null;
                      })()}{' '}
                      {t('deleteCustomFieldValuesWarning')}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel onClick={() => setShowDeleteDialog(false)} disabled={isDeleting}>
                      {t('cancel')}
                    </AlertDialogCancel>
                    <AlertDialogAction
                      onClick={(e) => { e.preventDefault(); handleConfirmDelete(); }}
                      disabled={isDeleting}
                      className="bg-red-600 hover:bg-red-700"
                    >
                      {isDeleting ? t('deleting') : t('delete')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="flex justify-center py-8" role="status" aria-live="polite" aria-busy="true">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" aria-hidden="true"></div>
                  <span className="sr-only">{t('loadingCustomFields')}</span>
                </div>
              ) : loadError ? (
                <div className="flex flex-wrap items-center gap-3 py-4 text-sm text-destructive" role="alert">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{loadError}</span>
                  {currentProjectId && (
                    <Button type="button" size="sm" variant="outline" onClick={() => void loadData()}>
                      {t('retry')}
                    </Button>
                  )}
                </div>
              ) : customFields.length > 0 ? (
                <>
                <div className="pb-3">
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t('searchCustomFields')}
                    aria-label={t('searchCustomFields')}
                    className="max-w-sm"
                  />
                </div>
                <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">{t('name')}</TableHead>
                      <TableHead scope="col">{t('type')}</TableHead>
                      <TableHead scope="col">{t('description')}</TableHead>
                      <TableHead scope="col">{t('appliesTo')}</TableHead>
                      <TableHead scope="col">{t('required')}</TableHead>
                      <TableHead scope="col" className="w-12">{t('customFieldActions')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {customFields
                      .filter((field) => {
                        const q = searchQuery.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          field.name.toLowerCase().includes(q) ||
                          (field.description || '').toLowerCase().includes(q) ||
                          field.field_type.toLowerCase().includes(q)
                        );
                      })
                      .map((field) => (
                      <TableRow key={field.id}>
                        <TableCell className="font-medium break-words" scope="row">{field.name}</TableCell>
                        <TableCell>
                          <Badge className={getFieldTypeColor(field.field_type)}>
                            {{ text: t('textType'), number: t('numberType'), date: t('dateType'), boolean: t('booleanType'), select: t('selectType'), multiselect: t('multiselectType') }[field.field_type] || field.field_type}
                          </Badge>
                        </TableCell>
                        <TableCell className="max-w-xs truncate" title={field.description || ''}>
                          {field.description || '-'}
                        </TableCell>
                        <TableCell>
                          {(() => {
                            const targets: string[] = Array.isArray(field.entity_types) && field.entity_types.length > 0
                              ? field.entity_types
                              : ['test_case'];
                            const labelFor: Record<string, string> = {
                              test_case: t('testCase'),
                              test_run: t('testRun'),
                              defect: t('defect'),
                              requirement: t('requirement'),
                            };
                            return (
                              <div className="flex flex-wrap gap-1">
                                {targets.map((target) => (
                                  <Badge key={target} variant="outline" className="text-[10px]">
                                    {labelFor[target] || target}
                                  </Badge>
                                ))}
                              </div>
                            );
                          })()}
                        </TableCell>
                        <TableCell>
                          {field.is_required && <Badge variant="secondary">
                            {t('requiredBadge')}
                          </Badge>}
                        </TableCell>
                        <TableCell>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button 
                                variant="ghost" 
                                size="sm"
                                aria-label={t('actionsFor', { name: field.name })}
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {canWrite && (
                                <DropdownMenuItem
                                  onClick={() => handleEditField(field)}
                                >
                                  <Edit className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} aria-hidden="true" />
                                  {t('edit')}
                                </DropdownMenuItem>
                              )}
                              {canManageProject && (
                                <>
                                  {canWrite && <DropdownMenuSeparator />}
                                  <DropdownMenuItem
                                    onClick={() => handleDeleteField(field.id)}
                                    className="text-red-600"
                                  >
                                    <Trash2 className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} aria-hidden="true" />
                                    {t('delete')}
                                  </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                </div>
                </>
              ) : (
                <div className="text-center py-8" role="status" aria-live="polite">
                  <Settings className="mx-auto h-12 w-12 text-muted-foreground" aria-hidden="true" />
                  <h3 className="mt-2 text-sm font-semibold text-foreground">{t('noCustomFields')}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{t('noCustomFieldsDesc')}</p>
                  {canWrite && (
                    <Button
                      className="mt-4"
                      onClick={() => { resetForm(); setEditingField(null); setDialogOpen(true); }}
                    >
                      <Plus className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} aria-hidden="true" />
                      {t('addField')}
                    </Button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
      </div>
    </div>
  );
}
