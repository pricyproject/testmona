import { useCallback, useMemo, useState } from 'react';
import {
  closestCenter,
  DndContext,
  DragEndEvent,
  DragOverlay,
  DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import {
  ChevronDown,
  ChevronRight,
  Edit,
  Folder,
  FolderOpen,
  GripVertical,
  Plus,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';

export interface SectionTreeNode {
  id: number;
  name: string;
  description?: string | null;
  test_case_count: number;
  test_suite_id: number;
  parent_section_id: number | null;
  subsections: SectionTreeNode[];
}

interface SectionTreeProps {
  suiteId: number;
  sections: SectionTreeNode[];
  selectedId: number | null;
  expanded: Set<number>;
  emptyLabel?: string;
  rootDropHint?: string;
  invalidMoveMessage?: string;
  cycleMoveMessage?: string;
  /** section_id → recursive (own + descendants) test case count, for non-leaf badges */
  totalCounts?: Record<number, number>;
  /** rendered after the recursive tree (e.g. virtual "Unsectioned" node) */
  extraNodes?: React.ReactNode;
  onToggle: (id: number) => void;
  onSelect: (id: number | null) => void;
  onEdit: (section: SectionTreeNode) => void;
  onDelete?: (section: SectionTreeNode) => void;
  onAddChild: (section: SectionTreeNode) => void;
  onMove: (sectionId: number, newParentId: number | null) => void | Promise<void>;
  onInvalidMove?: (message: string) => void;
  /** Hides section editing and dragging for read-only viewers. */
  readOnly?: boolean;
}

const collectDescendantIds = (node: SectionTreeNode): Set<number> => {
  const ids = new Set<number>();
  const walk = (n: SectionTreeNode) => {
    ids.add(n.id);
    (n.subsections || []).forEach(walk);
  };
  walk(node);
  return ids;
};

const findNode = (
  nodes: SectionTreeNode[],
  id: number,
): SectionTreeNode | null => {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNode(node.subsections || [], id);
    if (found) return found;
  }
  return null;
};

export function SectionTree({
  suiteId,
  sections,
  selectedId,
  expanded,
  emptyLabel,
  rootDropHint,
  invalidMoveMessage,
  cycleMoveMessage,
  totalCounts,
  extraNodes,
  onToggle,
  onSelect,
  onEdit,
  onDelete,
  onAddChild,
  onMove,
  onInvalidMove,
  readOnly = false,
}: SectionTreeProps) {
  const { t } = useTranslation();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );
  const [activeDragId, setActiveDragId] = useState<number | null>(null);
  const [draggedNode, setDraggedNode] = useState<SectionTreeNode | null>(null);

  const handleDragStart = (event: DragStartEvent) => {
    const id = Number(event.active.id);
    setActiveDragId(id);
    setDraggedNode(findNode(sections, id));
  };

  const clearDrag = () => {
    setActiveDragId(null);
    setDraggedNode(null);
  };

  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    clearDrag();
    if (!over || readOnly) return;

    const draggedId = Number(active.id);
    const dropTargetId = String(over.id);
    if (`section-${draggedId}` === dropTargetId) return;

    const dragged = findNode(sections, draggedId);
    if (!dragged) return;

    let newParentId: number | null = null;
    if (dropTargetId === `root-of-suite-${suiteId}`) {
      // Keep the default null parent for root moves.
    } else if (dropTargetId.startsWith('section-')) {
      const targetSectionId = Number(dropTargetId.replace('section-', ''));
      const target = findNode(sections, targetSectionId);
      if (!target) return;
      if (target.test_suite_id !== dragged.test_suite_id) {
        onInvalidMove?.(invalidMoveMessage || t('sectionCannotMoveBetweenSuites'));
        return;
      }
      const blocked = collectDescendantIds(dragged);
      if (blocked.has(targetSectionId)) {
        onInvalidMove?.(cycleMoveMessage || t('sectionCannotMoveIntoDescendant'));
        return;
      }
      newParentId = targetSectionId;
    } else {
      return;
    }

    if ((dragged.parent_section_id ?? null) === newParentId) return;
    await onMove(draggedId, newParentId);
  };

  const isDragging = activeDragId !== null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={(args) => {
        if (!args.pointerCoordinates) return closestCenter(args);
        const collisions = pointerWithin(args);
        const sectionHits = collisions.filter(({ id }) => String(id).startsWith('section-'));
        return sectionHits.length ? sectionHits : collisions;
      }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={clearDrag}
    >
      <SuiteRootDropZone
        suiteId={suiteId}
        isDragging={isDragging}
        hint={rootDropHint}
        isEmpty={sections.length === 0 && !extraNodes}
        emptyLabel={emptyLabel}
      >
        {sections.map((section) => (
          <SectionTreeNodeView
            key={section.id}
            section={section}
            level={0}
            expanded={expanded}
            selectedId={selectedId}
            isDragging={isDragging}
            totalCounts={totalCounts}
            onToggle={onToggle}
            onSelect={onSelect}
            onEdit={onEdit}
            onDelete={onDelete}
            onAddChild={onAddChild}
            readOnly={readOnly}
          />
        ))}
        {extraNodes}
      </SuiteRootDropZone>

      <DragOverlay>
        {draggedNode ? (
          <div className="flex items-center gap-2 rounded-lg border-2 border-blue-500 bg-background p-3 shadow-lg">
            <GripVertical className="h-4 w-4 text-blue-500" />
            <Folder className="h-4 w-4 text-blue-600" />
            <span className="font-medium">{draggedNode.name}</span>
            <Badge variant="secondary" className="text-xs">
              {t('testCasesCountSimple', { count: draggedNode.test_case_count })}
            </Badge>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function SuiteRootDropZone({
  suiteId,
  isDragging,
  hint,
  isEmpty,
  emptyLabel,
  children,
}: {
  suiteId: number;
  isDragging: boolean;
  hint?: string;
  isEmpty: boolean;
  emptyLabel?: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const { setNodeRef, isOver } = useDroppable({
    id: `root-of-suite-${suiteId}`,
    data: { type: 'suite-root', suiteId },
  });
  return (
    <div
      ref={setNodeRef}
      className={`min-h-12 rounded-lg border p-2 transition-colors ${
        isOver && isDragging
          ? 'bg-blue-50/60 ring-2 ring-blue-400/60 dark:bg-blue-900/20'
          : 'border-dashed border-border/60'
      }`}
    >
      {isDragging && hint && (
        <p className="px-3 py-1.5 text-center text-xs font-medium text-blue-600 dark:text-blue-400">
          {hint}
        </p>
      )}
      {isEmpty && !isDragging ? (
        <p className="px-3 py-3 text-center text-xs text-muted-foreground">
          {emptyLabel || t('noSectionsYetForSuite')}
        </p>
      ) : (
        children
      )}
    </div>
  );
}

function SectionTreeNodeView({
  section,
  level,
  expanded,
  selectedId,
  isDragging,
  totalCounts,
  onToggle,
  onSelect,
  onEdit,
  onDelete,
  onAddChild,
  readOnly = false,
}: {
  section: SectionTreeNode;
  level: number;
  expanded: Set<number>;
  selectedId: number | null;
  isDragging: boolean;
  totalCounts?: Record<number, number>;
  onToggle: (id: number) => void;
  onSelect: (id: number | null) => void;
  onEdit: (section: SectionTreeNode) => void;
  onDelete?: (section: SectionTreeNode) => void;
  onAddChild: (section: SectionTreeNode) => void;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const { setNodeRef: setDroppableRef, isOver } = useDroppable({
    id: `section-${section.id}`,
    data: { type: 'section', sectionId: section.id },
    disabled: readOnly,
  });
  const {
    setNodeRef: setDraggableRef,
    attributes,
    listeners,
    transform,
    isDragging: isThisDragging,
  } = useDraggable({
    id: section.id,
    data: { type: 'section', sectionId: section.id, testSuiteId: section.test_suite_id },
    disabled: readOnly,
  });
  const setRowRef = useCallback((row: HTMLDivElement | null) => {
    setDroppableRef(row);
    setDraggableRef(row);
  }, [setDroppableRef, setDraggableRef]);

  const transformStyle = useMemo(
    () =>
      ({
        transform: CSS.Translate.toString(transform),
        opacity: isThisDragging ? 0.4 : 1,
      }) as React.CSSProperties,
    [transform, isThisDragging],
  );

  const hasSubsections = !!section.subsections?.length;
  const isExpanded = expanded.has(section.id);
  const isSelected = selectedId === section.id;

  return (
    <div className="select-none">
      <div
        ref={setRowRef}
        style={{ ...transformStyle, paddingInlineStart: `${level * 20 + 8}px` }}
        className={`group flex items-center gap-2 rounded-md py-1.5 pe-2 transition-colors ${
          isSelected ? 'bg-accent border-s-4 border-blue-500' : 'hover:bg-accent/60'
        } ${isOver && isDragging ? 'bg-blue-50/70 ring-1 ring-blue-400 dark:bg-blue-900/30' : ''}`}
      >
        {!readOnly && (
        <button
          type="button"
          aria-label={t('dragSectionToMove')}
          className="touch-none cursor-grab text-muted-foreground active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        )}

        {hasSubsections ? <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0"
          aria-label={t(isExpanded ? 'collapse' : 'expand')}
          aria-expanded={isExpanded}
          onClick={(e) => {
            e.stopPropagation();
            onToggle(section.id);
          }}
        >
          {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4 rtl:rotate-180" />}
        </Button> : <span className="w-6 shrink-0" />}

        {hasSubsections ? (
          isExpanded ? (
            <FolderOpen className="h-4 w-4 text-blue-600" />
          ) : (
            <Folder className="h-4 w-4 text-blue-600" />
          )
        ) : (
          <Folder className="h-4 w-4 text-muted-foreground" />
        )}

        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-start"
          aria-pressed={isSelected}
          onClick={() => onSelect(isSelected ? null : section.id)}
        >
          <span className="truncate font-medium">{section.name}</span>
          <Badge variant="secondary" className="text-xs">
            {section.test_case_count} {t('cases')}
          </Badge>
          {totalCounts && totalCounts[section.id] > section.test_case_count && (
            <span
              className="text-xs text-muted-foreground tabular-nums"
              title={t('sectionTotalTooltip', { count: totalCounts[section.id] })}
            >
              ({totalCounts[section.id]} {t('total')})
            </span>
          )}
          {section.description && (
            <span className="hidden truncate text-xs text-muted-foreground sm:inline">
              · {section.description}
            </span>
          )}
        </button>

        {/* Actions: always visible on touch (no hover available); fade in on hover on md+. */}
        {(!readOnly || onDelete) && (
        <div className="flex items-center gap-1 opacity-100 transition-opacity md:opacity-40 md:group-hover:opacity-100">
          {!readOnly && <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            onClick={(e) => {
              e.stopPropagation();
              onAddChild(section);
            }}
            aria-label={t('addSubsection')}
            title={t('addSubsection')}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            onClick={(e) => {
              e.stopPropagation();
              onEdit(section);
            }}
            aria-label={t('editSection')}
            title={t('editSection')}
          >
            <Edit className="h-3.5 w-3.5" />
          </Button>
          </>}
          {onDelete && <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0 text-destructive hover:text-destructive"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(section);
            }}
            aria-label={t('deleteSection')}
            title={t('deleteSection')}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>}
        </div>
        )}
      </div>

      {hasSubsections && isExpanded && (
        <div className="ms-6 border-s-2 border-border/60">
          {section.subsections.map((child) => (
            <SectionTreeNodeView
              key={child.id}
              section={child}
              level={level + 1}
              expanded={expanded}
              selectedId={selectedId}
              isDragging={isDragging}
              totalCounts={totalCounts}
              onToggle={onToggle}
              onSelect={onSelect}
              onEdit={onEdit}
              onDelete={onDelete}
              onAddChild={onAddChild}
              readOnly={readOnly}
            />
          ))}
        </div>
      )}
    </div>
  );
}
