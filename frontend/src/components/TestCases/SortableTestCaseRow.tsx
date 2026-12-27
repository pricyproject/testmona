import { CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowUp, ClipboardCopy, Edit, GripVertical, History, MoreHorizontal, Play, Trash2 } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { TagBadge } from '@/components/TestCases/TagBadge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TableCell, TableRow } from '@/components/ui/table';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useToast } from '@/hooks/use-toast';
import { copyToClipboard } from '@/utils/clipboard';
import { entityKey, testCaseAutomationToken } from '@/lib/utils';
import { TestCase } from '@/types';

type BadgeStyle = string | Record<string, any>;

interface SortableTestCaseRowProps {
  testCase: TestCase;
  onEdit?: (testCase: TestCase) => void;
  onMove?: (testCase: TestCase) => void;
  onExecute?: (testCase: TestCase) => void;
  onViewHistory?: (testCase: TestCase) => void;
  onDelete?: (id: number) => void;
  canDrag: boolean;
  canReorder: boolean;
  getTestCaseDetailUrl: (id: number) => string;
  isSelected: boolean;
  handleSelectTestCase: (id: number, checked: boolean) => void;
  getTypeBadge: (type: string) => BadgeStyle;
  getPriorityBadge: (priority: string) => BadgeStyle;
  onTagClick?: (tagName: string) => void;
  isRTL: boolean;
  /** Current project, when known, so the copied token is the scoped form. */
  projectId?: number | null;
}

const resolveBadgeClass = (badge: BadgeStyle): string => (typeof badge === 'string' ? badge : '');
const resolveBadgeStyle = (badge: BadgeStyle): CSSProperties | undefined => (
  typeof badge === 'object' ? badge as CSSProperties : undefined
);

export function SortableTestCaseRow({
  testCase,
  onEdit,
  onMove,
  onExecute,
  onViewHistory,
  onDelete,
  canDrag,
  canReorder,
  getTestCaseDetailUrl,
  isSelected,
  handleSelectTestCase,
  getTypeBadge,
  getPriorityBadge,
  onTagClick,
  isRTL,
  projectId,
}: SortableTestCaseRowProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { formatDate } = useDateFormat();
  const { toast } = useToast();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: testCase.id, disabled: { draggable: !canDrag, droppable: !canReorder } });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  const automationToken = testCaseAutomationToken(testCase, projectId);
  const handleCopyAutomationToken = async () => {
    const copied = await copyToClipboard(automationToken);
    toast(
      copied
        ? { title: t('copied'), description: t('automationKeyCopied', { token: automationToken }) }
        : { title: t('error'), description: t('failedToCopyAutomationKey'), variant: 'destructive' as const },
    );
  };
  const testCaseTags = testCase.tags || [];
  const typeBadge = getTypeBadge(testCase.test_type);
  const priorityBadge = getPriorityBadge(testCase.priority);

  return (
    <TableRow ref={setNodeRef} style={style} className={`group border-b border-gray-100 transition-colors hover:bg-gray-50/80 dark:border-gray-800 dark:hover:bg-gray-800/50 ${isSelected ? 'bg-blue-50 dark:bg-blue-900/20' : ''} ${isDragging ? 'opacity-50' : ''}`}>
      <TableCell className="w-12 py-2">
        <div className="flex items-center gap-2">
          <Checkbox
            checked={isSelected}
            aria-label={testCase.title}
            onCheckedChange={(checked) => handleSelectTestCase(testCase.id, checked === true)}
          />
          {canDrag && (
            <button
              type="button"
              ref={setActivatorNodeRef}
              {...attributes}
              {...listeners}
              aria-label={t('draggingTestCase', { title: testCase.title })}
              className="touch-none cursor-grab text-gray-400 active:cursor-grabbing"
            >
              <GripVertical className="h-4 w-4" />
            </button>
          )}
        </div>
      </TableCell>
      <TableCell className="font-medium w-24 py-2 text-xs">
        <Button
          variant="link"
          className="p-0 h-auto font-medium text-xs text-blue-600 hover:text-blue-800"
          onClick={() => window.open(getTestCaseDetailUrl(testCase.project_seq ?? testCase.id), '_blank', 'noopener,noreferrer')}
          title={t('openInNewTab')}
        >
          {entityKey('TC', testCase)}
        </Button>
      </TableCell>
      <TableCell className="min-w-48 max-w-md font-medium py-2 text-sm">
        <Button
          variant="link"
          className="h-auto max-w-full justify-start whitespace-normal p-0 text-start text-sm font-medium [overflow-wrap:anywhere] hover:text-blue-800"
          onClick={() => navigate(getTestCaseDetailUrl(testCase.project_seq ?? testCase.id))}
        >
          {testCase.title}
        </Button>
      </TableCell>
      <TableCell className="py-2">
        <Badge className={`rounded-full text-xs font-medium capitalize ${resolveBadgeClass(typeBadge)}`} style={resolveBadgeStyle(typeBadge)}>
          {testCase.test_type}
        </Badge>
      </TableCell>
      <TableCell className="py-2">
        <Badge className={`rounded-full text-xs font-medium capitalize ${resolveBadgeClass(priorityBadge)}`} style={resolveBadgeStyle(priorityBadge)}>
          {testCase.priority}
        </Badge>
      </TableCell>
      <TableCell className="py-2 max-w-[180px]">
        <div className="flex flex-wrap gap-1">
          {testCaseTags.slice(0, 3).map((tag) => (
            <TagBadge
              key={tag.id}
              tag={tag}
              onClick={onTagClick ? () => onTagClick(tag.name) : undefined}
              title={onTagClick ? t('filterByTag', { name: tag.name }) : undefined}
            />
          ))}
          {testCaseTags.length > 3 && (
            <Badge variant="outline" className="text-xs">
              +{testCaseTags.length - 3}
            </Badge>
          )}
        </div>
      </TableCell>
      <TableCell className="text-xs text-gray-500 py-2">{formatDate(testCase.created_at)}</TableCell>
      <TableCell className="py-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" aria-label={t('actions')}><MoreHorizontal className="h-4 w-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => void handleCopyAutomationToken()}><ClipboardCopy className="me-2 h-4 w-4" /> {t('copyAutomationKey')}</DropdownMenuItem>
            {onEdit && <DropdownMenuItem onClick={() => onEdit(testCase)}><Edit className="me-2 h-4 w-4" /> {t('edit')}</DropdownMenuItem>}
            {onMove && <DropdownMenuItem onClick={() => onMove(testCase)}><ArrowUp className="me-2 h-4 w-4" /> {t('move')}</DropdownMenuItem>}
            {onExecute && <DropdownMenuItem onClick={() => onExecute(testCase)}><Play className="me-2 h-4 w-4" /> {t('execute')}</DropdownMenuItem>}
            {onViewHistory && <DropdownMenuItem onClick={() => onViewHistory(testCase)}><History className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} /> {t('viewHistory')}</DropdownMenuItem>}
            {onDelete && <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onDelete(testCase.id)} className="text-red-600"><Trash2 className="me-2 h-4 w-4" /> {t('delete')}</DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}
