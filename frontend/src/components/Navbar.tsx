import { Fragment, useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronRight, Inbox, LayoutDashboard, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Settings, ShieldCheck, Sun, User } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/stores/authStore';
import { isAdminUser } from '@/utils/roles';
import { useProjectStore, type Project } from '@/stores/projectStore';
import { NotificationDropdown } from '@/components/NotificationDropdown';
import { ProjectSelector } from '@/components/ProjectSelector';
import { api } from '@/lib/api';
import { playNotificationSound } from '@/lib/notificationSound';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/locales/translations';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';

interface NavbarProps {
  onMobileMenuToggle: () => void;
  mobileMenuOpen?: boolean;
  isSidebarCollapsed: boolean;
  onSidebarToggle: () => void;
  theme: 'light' | 'dark';
  onThemeToggle: () => void;
}

type Crumb = { label: string; href?: string };

// Maps a URL path segment to its translation key for breadcrumb labels.
const SECTION_LABEL_KEYS: Record<string, TranslationKey> = {
  dashboard: 'overview',
  projects: 'projects',
  requirements: 'requirements',
  'test-cases': 'testCases',
  'test-suites': 'testSuites',
  'test-runs': 'testRuns',
  'test-plans': 'testPlans',
  defects: 'defects',
  reports: 'reports',
  milestones: 'milestones',
  'custom-fields': 'customFields',
  'shared-steps': 'sharedSteps',
  'global-parameters': 'globalParameters',
  'test-data': 'testData',
  sections: 'sections',
  environments: 'environments',
  'activity-management': 'activity',
  profile: 'profile',
  settings: 'settings',
};

const titleCase = (segment: string): string =>
  segment.replace(/[-_]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());

export function Navbar({
  onMobileMenuToggle,
  mobileMenuOpen = false,
  isSidebarCollapsed,
  onSidebarToggle,
  theme,
  onThemeToggle,
}: NavbarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { logout, user } = useAuthStore();
  const { selectedProject, projects } = useProjectStore();
  const { t, isRTL } = useTranslation();
  const [unreadCount, setUnreadCount] = useState(0);
  // Open (pending) actionable items in the Work Inbox — drives the inbox badge.
  const [inboxOpenCount, setInboxOpenCount] = useState(0);
  // Track the previous unread count + sound preferences so we can chime only
  // when a genuinely new notification arrives (and the user allows it).
  const prevUnreadRef = useRef<number | null>(null);
  const soundEnabledRef = useRef(true);
  const mutedRef = useRef(false);

  const sectionLabel = (segment: string): string => {
    const key = SECTION_LABEL_KEYS[segment];
    return key ? t(key) : titleCase(segment);
  };

  // Builds an accurate trail from the current route instead of guessing a
  // single "current page" label.
  const buildBreadcrumbs = (): Crumb[] => {
    const parts = location.pathname.split('/').filter(Boolean);
    if (parts.length === 0 || parts[0] === 'dashboard') {
      return [{ label: t('dashboard') }];
    }

    const crumbs: Crumb[] = [{ label: t('dashboard'), href: '/dashboard' }];

    if (parts[0] === 'projects') {
      crumbs.push({ label: t('projects'), href: parts.length > 1 ? '/projects' : undefined });
      if (parts.length >= 2) {
        const projectId = Number(parts[1]);
        const project = selectedProject?.id === projectId
          ? selectedProject
          : projects.find(({ id }) => id === projectId);
        crumbs.push({ label: project?.name || `#${parts[1]}` });
      }
      if (parts.length >= 3) {
        crumbs.push({ label: sectionLabel(parts[2]) });
      }
      return crumbs;
    }

    crumbs.push({ label: sectionLabel(parts[0]) });
    return crumbs;
  };

  const breadcrumbs = buildBreadcrumbs();

  // Switching projects keeps the user on the same *kind* of page, never on the
  // same record: entity ids (and per-project sequences) are project-scoped, so
  // carrying `/projects/1/test-cases/193` over to project 2 would open an
  // unrelated case - or 404. Land on the section root of the new project instead,
  // dropping any entity id, query string and hash from the old project.
  const handleProjectSelected = (project: Project | null) => {
    const parts = location.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'projects' || parts.length < 2) return;
    if (!project) {
      navigate('/dashboard');
    } else if (Number(parts[1]) !== project.id) {
      navigate(`/projects/${project.id}/${parts[2] || 'test-cases'}`);
    }
  };

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  useEffect(() => {
    if (!user) return;

    const fetchPrefs = async () => {
      try {
        const { data } = await api.get('/users/me/notification-preferences');
        soundEnabledRef.current = data.notification_sound_enabled !== false;
        const mutedUntil = data.notifications_muted_until
          ? new Date(data.notifications_muted_until).getTime()
          : 0;
        mutedRef.current = Boolean(data.do_not_disturb) || mutedUntil > Date.now();
      } catch {
        // Keep current defaults if prefs can't be loaded.
      }
    };

    const fetchUnreadCount = async () => {
      try {
        const response = await api.get('/notifications/unread/count');
        const next: number = response.data.unread_count;
        const prev = prevUnreadRef.current;
        // Chime only when the count rises (new arrival) — never on first load,
        // when reading reduces the count, or while muted/sound-disabled.
        if (prev !== null && next > prev && soundEnabledRef.current && !mutedRef.current) {
          playNotificationSound();
        }
        prevUnreadRef.current = next;
        setUnreadCount(next);
      } catch (error) {
        console.error('Failed to fetch unread count:', error);
      }
    };

    const fetchInboxCount = async () => {
      try {
        const { data } = await api.get('/inbox/summary');
        setInboxOpenCount(data.total_open ?? 0);
      } catch (error) {
        console.error('Failed to fetch inbox summary:', error);
      }
    };

    const refresh = () => {
      fetchPrefs();
      fetchUnreadCount();
      fetchInboxCount();
    };

    fetchPrefs();
    fetchUnreadCount();
    fetchInboxCount();
    window.addEventListener('notifications:refresh', refresh);
    const sseHealthyRef = { current: false };
    const interval = setInterval(() => {
      if (!sseHealthyRef.current) {
        fetchUnreadCount();
        fetchInboxCount();
      }
    }, 60000);
    const prefsInterval = setInterval(fetchPrefs, 300000);

    // Realtime bell push (Phase 9): an SSE ping just says "something changed";
    // we refetch the authoritative counts. The 60s poll above stays as a
    // backstop, so the bell still works if SSE is disabled or the connection
    // drops. EventSource reconnects on its own; we only close it on cleanup.
    let eventSource: EventSource | null = null;
    try {
      const apiBase = import.meta.env.VITE_API_URL || 'http://localhost:8000';
      eventSource = new EventSource(`${apiBase}/notifications/stream`, { withCredentials: true });
      eventSource.onopen = () => { sseHealthyRef.current = true; };
      eventSource.onerror = () => { sseHealthyRef.current = false; };
      eventSource.addEventListener('notification', () => {
        fetchUnreadCount();
        fetchInboxCount();
      });
    } catch {
      // EventSource unavailable (very old browser) — polling covers it.
    }

    return () => {
      window.removeEventListener('notifications:refresh', refresh);
      clearInterval(interval);
      clearInterval(prefsInterval);
      eventSource?.close();
    };
  }, [user]);

  const SidebarToggleIcon = isRTL
    ? (isSidebarCollapsed ? PanelRightOpen : PanelRightClose)
    : (isSidebarCollapsed ? PanelLeftOpen : PanelLeftClose);
  const iconButtonClass = 'h-9 w-9 rounded-lg p-0 text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-300 dark:hover:bg-gray-800 dark:hover:text-white';

  return (
    <header className="sticky top-0 z-40 border-b border-gray-200 bg-white/80 shadow-xs backdrop-blur-md dark:border-gray-800 dark:bg-gray-900/80">
      <div className="mx-auto flex h-16 max-w-[2000px] items-center gap-3 px-3 sm:px-4 lg:px-6">
        {/* Left: navigation toggles + brand + breadcrumbs */}
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
          <Button
            variant="ghost"
            size="sm"
            className={`lg:hidden ${iconButtonClass}`}
            onClick={onMobileMenuToggle}
            aria-label={t('menu')}
            aria-expanded={mobileMenuOpen}
            aria-controls="app-sidebar"
          >
            <Menu className="h-[18px] w-[18px]" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            className={`hidden lg:flex ${iconButtonClass}`}
            onClick={onSidebarToggle}
            title={isSidebarCollapsed ? t('expandSidebar') : t('collapseSidebar')}
            aria-label={isSidebarCollapsed ? t('expandSidebar') : t('collapseSidebar')}
          >
            <SidebarToggleIcon className="h-[18px] w-[18px]" />
          </Button>

          {/* Breadcrumb trail */}
          <nav aria-label={t('breadcrumb')} className="hidden min-w-0 items-center gap-1 text-sm md:flex">
            {breadcrumbs.map((crumb, index) => {
              const isLast = index === breadcrumbs.length - 1;
              return (
                <Fragment key={`${crumb.label}-${index}`}>
                  {index > 0 && (
                    <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-gray-300 dark:text-gray-600 ${isRTL ? 'rotate-180' : ''}`} />
                  )}
                  {crumb.href && !isLast ? (
                    <Link
                      to={crumb.href}
                      className="shrink-0 rounded px-1 font-medium text-gray-500 transition-colors hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
                    >
                      {index === 0 ? (
                        <span className="flex items-center gap-1.5">
                          <LayoutDashboard className="h-3.5 w-3.5" />
                          <span className="hidden lg:inline">{crumb.label}</span>
                        </span>
                      ) : (
                        crumb.label
                      )}
                    </Link>
                  ) : (
                    <span className={`truncate px-1 ${isLast ? 'font-semibold text-gray-900 dark:text-white' : 'font-medium text-gray-500 dark:text-gray-400'}`}>
                      {crumb.label}
                    </span>
                  )}
                </Fragment>
              );
            })}
          </nav>
        </div>

        {/* Right: project selector + actions + user menu */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <div className="max-w-28 sm:max-w-[180px] lg:max-w-[240px]">
            <ProjectSelector onProjectSelected={handleProjectSelected} />
          </div>
          <div className="hidden h-6 w-px bg-gray-200 dark:bg-gray-700 sm:block" />

          <Button
            variant="ghost"
            size="sm"
            onClick={onThemeToggle}
            title={theme === 'light' ? t('darkMode') : t('lightMode')}
            aria-label={theme === 'light' ? t('darkMode') : t('lightMode')}
            className={iconButtonClass}
          >
            {theme === 'light' ? <Moon className="h-[18px] w-[18px]" /> : <Sun className="h-[18px] w-[18px]" />}
          </Button>

          <div className="relative">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate('/inbox')}
              title={t('workInboxTitle')}
              aria-label={t('workInboxTitle')}
              className={`${iconButtonClass} ${location.pathname === '/inbox' ? 'bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-white' : ''}`}
            >
              <Inbox className="h-[18px] w-[18px]" />
            </Button>
            {inboxOpenCount > 0 && (
              <span className="pointer-events-none absolute -top-0.5 -end-0.5 z-10 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-bold text-white shadow-xs ring-2 ring-white dark:ring-gray-900">
                {inboxOpenCount > 99 ? '99+' : inboxOpenCount}
              </span>
            )}
          </div>

          <NotificationDropdown unreadCount={unreadCount} onUnreadCountChange={setUnreadCount} />

          <div className="h-6 w-px bg-gray-200 dark:bg-gray-700" />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="h-9 w-9 rounded-full p-0 transition-transform duration-200 hover:scale-105 active:scale-95"
                aria-label={t('profile')}
              >
                <Avatar className="h-9 w-9 ring-2 ring-gray-200 ring-offset-2 ring-offset-white dark:ring-gray-700 dark:ring-offset-gray-900">
                  <AvatarImage src="" alt={user?.username || 'User'} />
                  <AvatarFallback className="bg-linear-to-br from-blue-600 to-blue-700 text-sm font-semibold text-white">
                    {(user?.full_name || user?.username || 'U').charAt(0).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-64 p-2" align={isRTL ? 'start' : 'end'} forceMount>
              <div className="flex items-center gap-3 rounded-lg bg-gray-50 p-3 dark:bg-gray-800/50">
                <Avatar className="h-10 w-10 ring-2 ring-blue-500/20">
                  <AvatarImage src="" alt={user?.username || 'User'} />
                  <AvatarFallback className="bg-linear-to-br from-blue-600 to-blue-700 text-sm font-semibold text-white">
                    {(user?.full_name || user?.username || 'U').charAt(0).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-none">
                  <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">{user?.full_name || user?.username}</p>
                  <p className="truncate text-xs text-gray-500 dark:text-gray-400">{user?.email}</p>
                </div>
              </div>
              <DropdownMenuSeparator className="my-2" />
              <DropdownMenuItem onClick={() => navigate('/profile')} className="cursor-pointer rounded-md px-3 py-2.5">
                <User className={`h-[18px] w-[18px] ${isRTL ? 'ml-3' : 'mr-3'}`} />
                <span className="text-sm font-medium">{t('profile')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate('/settings')} className="cursor-pointer rounded-md px-3 py-2.5">
                <Settings className={`h-[18px] w-[18px] ${isRTL ? 'ml-3' : 'mr-3'}`} />
                <span className="text-sm font-medium">{t('settings')}</span>
              </DropdownMenuItem>
              {isAdminUser(user) && (
                <DropdownMenuItem onClick={() => navigate('/administrator')} className="cursor-pointer rounded-md px-3 py-2.5">
                  <ShieldCheck className={`h-[18px] w-[18px] ${isRTL ? 'ml-3' : 'mr-3'}`} />
                  <span className="text-sm font-medium">{t('administrator')}</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator className="my-2" />
              <DropdownMenuItem
                onClick={handleLogout}
                className="cursor-pointer rounded-md px-3 py-2.5 text-red-600 focus:bg-red-50 focus:text-red-700 dark:text-red-400 dark:focus:bg-red-950/30"
              >
                <LogOut className={`h-[18px] w-[18px] ${isRTL ? 'ml-3' : 'mr-3'}`} />
                <span className="text-sm font-medium">{t('logout')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
