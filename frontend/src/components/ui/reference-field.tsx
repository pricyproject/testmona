import { useState, useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Search, ExternalLink, X } from 'lucide-react';
import { useRequirementOptions } from '@/hooks/queries/requirements';
import { Requirement } from '@/types';
import { useTranslation } from '@/hooks/useTranslation';

interface ReferenceFieldProps {
  value: string;
  onChange: (value: string) => void;
  projectId?: number;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export function ReferenceField({
  value,
  onChange,
  projectId,
  placeholder,
  disabled = false,
  className = ""
}: ReferenceFieldProps) {
  const { t, isRTL } = useTranslation();
  const inputId = useId();
  const [showResults, setShowResults] = useState(false);
  const searching = showResults && !disabled && !!projectId && /^req/i.test(value);
  const options = useRequirementOptions(projectId ?? null, searching);
  const term = value.slice(3).trim().toLowerCase();
  const searchResults = searching ? (options.data ?? []).filter(req =>
    [req.title, req.requirement_id, req.tags].some(text => text?.toLowerCase().includes(term))
  ) : [];
  
  const finalPlaceholder = placeholder || t('referencePlaceholder');

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setShowResults(true);
    onChange(e.target.value);
  };

  const selectRequirement = (requirement: Requirement) => {
    onChange(requirement.requirement_id || String(requirement.id));
    setShowResults(false);
  };

  const clearInput = () => {
    onChange('');
    setShowResults(false);
  };

  const isJiraLink = (value: string) => {
    if (/^[A-Z]+-\d+$/.test(value)) {
      return true;
    }

    try {
      const parsedUrl = new URL(value);
      const host = parsedUrl.hostname.toLowerCase();
      const isHttp = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
      const isAtlassianHost = host === 'atlassian.net' || host.endsWith('.atlassian.net');
      const isJiraHost = host === 'jira' || host.includes('.jira.');

      return isHttp && (isAtlassianHost || isJiraHost);
    } catch {
      return false;
    }
  };

  const renderJiraLink = (value: string) => {
    if (value.includes('http')) {
      return (
        <a
          href={value}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 hover:text-blue-800 underline flex items-center gap-1"
        >
          {value}
          <ExternalLink className="h-3 w-3" />
        </a>
      );
    }
    // For JIRA ticket IDs like PROJ-123
    if (/^[A-Z]+-\d+$/.test(value)) {
      return (
        <span className="font-mono text-blue-600 bg-blue-50 px-2 py-1 rounded">
          {value}
        </span>
      );
    }
    return <span>{value}</span>;
  };

  return (
    <div className={`relative ${className}`} dir={isRTL ? 'rtl' : 'ltr'}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setShowResults(false);
      }}
      onKeyDown={event => {
        if (searching && event.key === 'Escape') {
          event.stopPropagation();
          setShowResults(false);
        }
      }}>
      <Label htmlFor={inputId} className="text-sm font-medium">
        {t('reference')}
      </Label>
      <div className="relative mt-1">
        <Input
          id={inputId}
          value={value}
          onChange={handleInputChange}
          placeholder={finalPlaceholder}
          disabled={disabled}
          className={isRTL ? 'pl-8 pr-3' : 'pr-8'}
        />
        {value && !disabled && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={clearInput}
            aria-label={t('clearValue')}
            className={`absolute top-1/2 transform -translate-y-1/2 h-6 w-6 p-0 ${isRTL ? 'left-1' : 'right-1'}`}
          >
            <X className="h-3 w-3" />
          </Button>
        )}
      </div>

      {/* Search Results Dropdown */}
      {searching && (
        <Card className="relative z-10 w-full mt-1 max-h-60 overflow-y-auto" onMouseDown={event => event.preventDefault()}>
          <CardContent className="p-0">
            {options.isError ? (
              <p role="alert">{t('failedToLoadRequirements')} <Button type="button" variant="link" onClick={() => void options.refetch()}>{t('retry')}</Button></p>
            ) : options.isLoading ? (
              <div className="p-3 text-center text-sm text-gray-500">
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600 mx-auto mb-2"></div>
                {t('searchingRequirements')}
              </div>
            ) : searchResults.length > 0 ? (
              <div className="py-1">
                {searchResults.map((requirement) => (
                  <button
                    type="button"
                    key={requirement.id}
                    onClick={() => selectRequirement(requirement)}
                    className="w-full px-3 py-2 text-start hover:bg-muted cursor-pointer border-b last:border-b-0"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className="text-xs">
                            {requirement.requirement_id}
                          </Badge>
                          <span className="font-medium text-sm truncate">
                            {requirement.title}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-1">
                          <Badge 
                            className={`text-xs ${
                              requirement.priority === 'critical' ? 'bg-red-100 text-red-800' :
                              requirement.priority === 'high' ? 'bg-orange-100 text-orange-800' :
                              requirement.priority === 'medium' ? 'bg-yellow-100 text-yellow-800' :
                              'bg-gray-100 text-gray-800'
                            }`}
                          >
                            {t(requirement.priority)}
                          </Badge>
                          <Badge 
                            className={`text-xs ${
                              requirement.status === 'approved' ? 'bg-green-100 text-green-800' :
                              requirement.status === 'reviewed' ? 'bg-blue-100 text-blue-800' :
                              requirement.status === 'draft' ? 'bg-gray-100 text-gray-800' :
                              'bg-purple-100 text-purple-800'
                            }`}
                          >
                            {t(requirement.status)}
                          </Badge>
                        </div>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="p-3 text-center text-sm text-gray-500">
                {t('noRequirementsFound')}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Display current reference value */}
      {value && !searching && (
        <div className="mt-2">
          {isJiraLink(value) ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">{t('jiraLink')}</span>
              {renderJiraLink(value)}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">{t('reference')}:</span>
              <Badge variant="outline" className="text-xs">
                {value}
              </Badge>
            </div>
          )}
        </div>
      )}

      {/* Help text */}
      <div className="mt-1 text-xs text-gray-500">
        {t('referenceHelp')}
      </div>
    </div>
  );
}
