import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';

type TestCaseOption = {
  id: number;
  project_seq?: number | null;
  title?: string | null;
  reference?: string | null;
  status?: string | null;
  priority?: string | null;
};

// The per-project sequence (not the global id) is what the rest of the app
// shows and what the project-first URLs are keyed on.
const testCaseCode = (testCase: TestCaseOption): string =>
  `TC-${testCase.project_seq ?? testCase.id}`;

type SearchableTestCaseSelectProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  testCases: TestCaseOption[];
  disabled?: boolean;
  className?: string;
};

const NONE_VALUE = 'none';
const MAX_VISIBLE_OPTIONS = 50;

export function SearchableTestCaseSelect({
  id,
  value,
  onChange,
  testCases,
  disabled = false,
  className = '',
}: SearchableTestCaseSelectProps) {
  const { t, isRTL } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedTestCase = useMemo(
    () => testCases.find((testCase) => String(testCase.id) === value) || null,
    [testCases, value]
  );

  const normalizedQuery = query.trim().toLowerCase();
  const filteredTestCases = useMemo(() => {
    const filtered = normalizedQuery
      ? testCases.filter((testCase) => {
          const searchableText = [
            testCase.id,
            testCase.project_seq,
            testCaseCode(testCase),
            testCase.title,
            testCase.reference,
            testCase.status,
            testCase.priority,
          ].filter(Boolean).join(' ').toLowerCase();
          return searchableText.includes(normalizedQuery);
        })
      : testCases;

    return filtered.slice(0, MAX_VISIBLE_OPTIONS);
  }, [normalizedQuery, testCases]);

  useEffect(() => {
    if (!isOpen) return;

    const timeoutId = window.setTimeout(() => searchInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timeoutId);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isOpen]);

  const selectValue = (nextValue: string) => {
    onChange(nextValue);
    setQuery('');
    setIsOpen(false);
  };

  const displayValue = selectedTestCase
    ? `${testCaseCode(selectedTestCase)}${selectedTestCase.title ? ` — ${selectedTestCase.title}` : ''}`
    : t('noTestCase');

  return (
    <div ref={rootRef} className={cn('relative', className)} dir={isRTL ? 'rtl' : 'ltr'}>
      <Button
        id={id}
        type="button"
        variant="outline"
        disabled={disabled}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        onClick={() => setIsOpen((open) => !open)}
        className={cn('w-full justify-between font-normal', !selectedTestCase && 'text-muted-foreground')}
      >
        <span className="min-w-0 truncate text-left rtl:text-right">{displayValue}</span>
        <ChevronDown className="h-4 w-4 shrink-0 opacity-60" />
      </Button>

      {isOpen && (
        <div className="absolute z-50 mt-1 w-full rounded-md border bg-white shadow-lg dark:border-gray-700 dark:bg-gray-900">
          <div className="border-b p-2 dark:border-gray-700">
            <div className="relative">
              <Search className={cn('absolute top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400', isRTL ? 'right-3' : 'left-3')} />
              <Input
                ref={searchInputRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('searchTestCases')}
                className={cn('h-9', isRTL ? 'pr-9 pl-8' : 'pl-9 pr-8')}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setIsOpen(false);
                  }
                }}
              />
              {query && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setQuery('')}
                  className={cn('absolute top-1/2 h-6 w-6 -translate-y-1/2 p-0', isRTL ? 'left-1' : 'right-1')}
                  aria-label={t('clearSelection')}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div role="listbox" className="max-h-64 overflow-y-auto py-1">
            <button
              type="button"
              role="option"
              aria-selected={value === NONE_VALUE}
              onClick={() => selectValue(NONE_VALUE)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-800"
            >
              <span>{t('noTestCase')}</span>
              {value === NONE_VALUE && <Check className="h-4 w-4 text-blue-600" />}
            </button>

            {filteredTestCases.length === 0 ? (
              <div className="px-3 py-4 text-center text-sm text-gray-500">
                {normalizedQuery ? t('noTestCasesMatchSearch') : t('noTestCases')}
              </div>
            ) : (
              filteredTestCases.map((testCase) => {
                const optionValue = String(testCase.id);
                const isSelected = value === optionValue;

                return (
                  <button
                    key={testCase.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => selectValue(optionValue)}
                    className="flex w-full items-start justify-between gap-3 px-3 py-2 text-left hover:bg-gray-100 rtl:text-right dark:hover:bg-gray-800"
                  >
                    <span className="min-w-0 space-y-1">
                      <span className="block truncate text-sm font-medium">
                        {testCase.title || testCaseCode(testCase)}
                      </span>
                      <span className="flex flex-wrap items-center gap-1">
                        <Badge variant="outline" className="text-[11px]">{testCaseCode(testCase)}</Badge>
                        {testCase.reference && <Badge variant="outline" className="max-w-32 truncate text-[11px]">{testCase.reference}</Badge>}
                        {testCase.status && <Badge variant="secondary" className="text-[11px]">{testCase.status}</Badge>}
                      </span>
                    </span>
                    {isSelected && <Check className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />}
                  </button>
                );
              })
            )}
          </div>

          {testCases.length > MAX_VISIBLE_OPTIONS && (
            <div className="border-t px-3 py-2 text-xs text-gray-500 dark:border-gray-700">
              {t('showingTestCases', { shown: filteredTestCases.length, total: testCases.length })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
