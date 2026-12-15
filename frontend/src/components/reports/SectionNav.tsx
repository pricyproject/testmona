import { Link, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from '@/hooks/useTranslation';
import { Activity, BarChart3, Loader2, Target, type LucideIcon } from 'lucide-react';
import { ReportsData } from '@/hooks/useReportsData';
import { SectionKey } from '@/components/reports/reportsUtils';

export function SectionNav({ ctx }: { ctx: ReportsData }) {
  const { t } = useTranslation();
  const { projectId } = useParams<{ projectId: string }>();
  const { search } = useLocation();
  const { activeSection, sectionLoading } = ctx;

  const sections: { key: SectionKey; label: string; desc: string; icon: LucideIcon }[] = [
    { key: 'overview', label: t('reportsSectionOverview'), desc: t('reportsSectionOverviewDesc'), icon: BarChart3 },
    { key: 'coverage-risk', label: t('reportsSectionCoverageRisk'), desc: t('reportsSectionCoverageRiskDesc'), icon: Target },
    { key: 'activity', label: t('reportsSectionActivity'), desc: t('reportsSectionActivityDesc'), icon: Activity },
  ];

  return (
    <nav aria-label={t('reportsPageTitle')} className="grid grid-cols-3 gap-2 sm:gap-3">
      {sections.map((section) => {
        const Icon = section.icon;
        const loading = sectionLoading(section.key);
        const active = activeSection === section.key;
        return (
          <Link
            key={section.key}
            title={section.label}
            to={{ pathname: `/projects/${projectId}/reports/${section.key}`, search }}
            aria-current={active ? 'page' : undefined}
            className={`rounded-lg border p-3 text-start transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:p-4 ${
              active
                ? 'border-blue-500 bg-blue-50 text-blue-900 shadow-xs dark:border-blue-500 dark:bg-blue-950/30 dark:text-blue-100'
                : 'border-gray-200 bg-white text-gray-700 hover:border-blue-300 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2 font-semibold">
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{section.label}</span>
              </div>
              {loading && <Loader2 className="h-4 w-4 animate-spin text-blue-500" />}
            </div>
            <p className="mt-2 hidden text-xs text-gray-500 dark:text-gray-400 md:block">{section.desc}</p>
          </Link>
        );
      })}
    </nav>
  );
}
