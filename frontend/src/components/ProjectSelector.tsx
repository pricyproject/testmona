import { useEffect, useState, useRef, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronsUpDown, FolderOpen, RefreshCw, Search, X } from 'lucide-react';
import { useProjectStore, type Project } from '@/stores/projectStore';
import { projectsAPI } from '@/lib/api';
import { useTranslation } from '@/hooks/useTranslation';
import { formatNumber } from '@/utils/datetime';

interface ProjectSelectorProps {
  onProjectSelected: (project: Project | null) => void;
}

// Deterministic gradient per project so each avatar is recognisable at a glance
// without storing a colour on the model.
const AVATAR_GRADIENTS = [
  'from-blue-500 to-indigo-600',
  'from-emerald-500 to-teal-600',
  'from-fuchsia-500 to-purple-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-cyan-500 to-sky-600',
  'from-violet-500 to-indigo-600',
  'from-lime-500 to-green-600',
];

const gradientFor = (project: Pick<Project, 'id'>) =>
  AVATAR_GRADIENTS[Math.abs(project.id ?? 0) % AVATAR_GRADIENTS.length];

// Spread iterates code points, so emoji/surrogate-pair initials are not split.
const initialOf = (name?: string) => ([...(name?.trim() ?? '')][0] || '?').toUpperCase();

function ProjectAvatar({ project, large = false }: { project: Project; large?: boolean }) {
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-md bg-linear-to-br font-bold text-white shadow-sm ${gradientFor(project)} ${large ? 'h-7 w-7 text-xs' : 'h-6 w-6 text-[11px]'}`}
      aria-hidden="true"
    >
      {initialOf(project.name)}
    </span>
  );
}

export function ProjectSelector({
  onProjectSelected,
}: ProjectSelectorProps) {
  const { selectedProject, projects, setSelectedProject, setProjects } = useProjectStore();
  const { t, language } = useTranslation();
  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let cancelled = false;
    const existingProjects = useProjectStore.getState().projects;
    projectsAPI.getAllPaged({ includeArchived: false })
      .then((loadedProjects) => {
        if (!cancelled && useProjectStore.getState().projects === existingProjects) {
          setProjects(loadedProjects);
        }
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Failed to load projects:', error);
        setHasError(true);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => { cancelled = true; };
  }, [loadAttempt, setProjects]);

  // Show the filter field only once the list is long enough to warrant it.
  const showSearch = projects.length > 7;

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => p.name.toLowerCase().includes(q));
  }, [projects, query]);

  const closeMenu = () => {
    setOpen(false);
    setQuery('');
  };

  const selectProject = (project: Project | null) => {
    closeMenu();
    triggerRef.current?.focus();
    setSelectedProject(project);
    onProjectSelected(project);
  };

  // Focus the search field as soon as the menu opens so power users can type
  // straight away.
  useEffect(() => {
    if (open && showSearch) {
      // Defer until the panel has mounted.
      const id = window.setTimeout(() => searchInputRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
  }, [open, showSearch]);

  // Close on outside click. A `position: fixed` backdrop can't be used here:
  // the navbar's `backdrop-blur` makes fixed descendants resolve against the
  // header box (not the viewport), so it would never cover the page. A document
  // listener scoped to the container ref is immune to ancestor filters/transforms.
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        closeMenu();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  return (
    <div
      ref={containerRef}
      className="w-full sm:relative"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          closeMenu();
          triggerRef.current?.focus();
          return;
        }
        if (open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          const options = Array.from(
            containerRef.current?.querySelectorAll<HTMLElement>('[data-project-option]') ?? [],
          );
          if (options.length === 0) return;
          event.preventDefault();
          const currentIndex = options.indexOf(document.activeElement as HTMLElement);
          const nextIndex =
            event.key === 'ArrowDown'
              ? Math.min(options.length - 1, currentIndex + 1)
              : Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1);
          options[nextIndex]?.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => open ? closeMenu() : setOpen(true)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="group flex h-9 w-full items-center gap-2 rounded-lg border border-gray-200 bg-white ps-2 pe-2.5 text-start transition-colors hover:border-gray-300 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-700 dark:bg-gray-800/60 dark:hover:border-gray-600 dark:hover:bg-gray-800"
      >
        {selectedProject ? (
          <ProjectAvatar project={selectedProject} />
        ) : (
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-gray-100 text-gray-400 dark:bg-gray-700">
            <FolderOpen className="h-3.5 w-3.5" />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-gray-900 dark:text-white">
          {selectedProject?.name || (isLoading ? t('loadingProjects') : projects.length === 0 ? t('noProjectSelected') : t('allProjects'))}
        </span>
        <ChevronsUpDown className="h-4 w-4 shrink-0 text-gray-400 transition-colors group-hover:text-gray-600 dark:group-hover:text-gray-300" />
      </button>

      {open && (
        <div className="absolute inset-x-3 top-full z-50 mt-2 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl shadow-gray-900/10 sm:start-auto sm:end-0 sm:w-80 dark:border-gray-700 dark:bg-gray-900">
            <button
              type="button"
              role="option"
              aria-selected={!selectedProject}
              data-project-option
              aria-pressed={!selectedProject}
              onClick={() => selectProject(null)}
              className="flex w-full items-center gap-2.5 border-b border-gray-100 px-3.5 py-2.5 text-start text-sm font-medium hover:bg-gray-100 dark:border-gray-800 dark:hover:bg-gray-800"
            >
              <FolderOpen className="h-4 w-4 shrink-0" />
              <span className="flex-1">{t('allProjects')}</span>
              {!selectedProject && <Check className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />}
            </button>
            {showSearch && (
              <div className="border-b border-gray-100 p-1.5 dark:border-gray-800">
                <div className="relative">
                  <Search className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t('searchProjects')}
                    aria-label={t('searchProjects')}
                    className="h-9 w-full rounded-lg border border-gray-200 bg-gray-50 ps-9 pe-8 text-sm text-gray-900 outline-none transition-colors focus:border-blue-400 focus:bg-white dark:border-gray-700 dark:bg-gray-800 dark:text-white dark:focus:bg-gray-800"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => { setQuery(''); searchInputRef.current?.focus(); }}
                      className="absolute end-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-gray-400 transition-colors hover:bg-gray-200 hover:text-gray-700 dark:hover:bg-gray-700 dark:hover:text-gray-200"
                      aria-label={t('clearSearch')}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="max-h-[300px] overflow-y-auto p-1.5" role="listbox" aria-label={t('allProjects')}>
              {isLoading && <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{t('loadingProjects')}</p>}
              {hasError && (
                <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                  <span role="alert" className="text-destructive">{t('failedToLoadProjects')}</span>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                    onClick={() => {
                      setHasError(false);
                      setIsLoading(true);
                      setLoadAttempt((attempt) => attempt + 1);
                    }}
                  >
                    <RefreshCw className="h-3 w-3" />
                    {t('retry')}
                  </button>
                </div>
              )}
              {filteredProjects.length === 0 && !isLoading && !hasError && (
                <div className="px-3 py-8 text-center text-sm text-gray-500 dark:text-gray-400">
                  {query.trim() ? t('noProjectsMatchFilters') : t('noProjectsFound')}
                  {!query.trim() && (
                    <Link to="/projects" onClick={closeMenu} className="mt-2 block font-medium text-primary hover:underline">
                      {t('goToProjects')}
                    </Link>
                  )}
                </div>
              )}
              {filteredProjects.map((project) => {
                  const isSelected = project.id === selectedProject?.id;
                  return (
                    <button
                      key={project.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-project-option
                      aria-pressed={isSelected}
                      onClick={() => selectProject(project)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-start transition-colors ${isSelected ? 'bg-blue-50 dark:bg-blue-950/40' : 'hover:bg-gray-100 dark:hover:bg-gray-800'}`}
                    >
                      <ProjectAvatar project={project} large />
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm ${isSelected ? 'font-semibold text-blue-700 dark:text-blue-300' : 'font-medium text-gray-900 dark:text-white'}`}>
                          {project.name}
                        </span>
                        {project.test_cases_count !== undefined && project.test_cases_count !== null && (
                          <span className="block truncate text-xs text-gray-500 dark:text-gray-400">
                            {t('testCasesCountSimple', { count: formatNumber(project.test_cases_count, language) })}
                          </span>
                        )}
                      </span>
                      {isSelected && <Check className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />}
                    </button>
                  );
                })}
            </div>

        </div>
      )}
    </div>
  );
}
