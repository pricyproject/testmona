import type { Notification } from "@/types";
import { api } from "@/lib/api";
import { docDetailPath } from '@/lib/utils';

const ENTITY_SECTIONS = new Map<string, string>([
  ['test_case', 'test-cases'],
  ['test_run', 'test-runs'],
  ['test_suite', 'test-suites'],
  ['defect', 'defects'],
  ['test_plan', 'test-plans'],
  ['requirement', 'requirements'],
  ['milestone', 'milestones'],
  ['doc', 'docs'],
]);

interface EntityRouteData {
  project_id?: number | null;
  project_seq?: number | null;
  test_suite?: { project_id?: number | null } | null;
}

/** Translate a global database ID from an activity or notification into an in-app URL. */
export async function resolveEntityTarget(
  type: string,
  id: number,
  signal?: AbortSignal,
): Promise<string | null> {
  const section = ENTITY_SECTIONS.get(type);
  if (!section || !Number.isSafeInteger(id) || id <= 0) return null;

  const { data } = await api.get<EntityRouteData>(`/${section}/${id}`, { signal });
  if (type === 'doc') return docDetailPath({ id, ...data });
  const projectId = data.project_id ?? data.test_suite?.project_id;
  if (projectId && data.project_seq) return `/projects/${projectId}/${section}/${data.project_seq}`;
  if (type === 'test_case') return `/${section}/${id}`;
  // Legacy records can lack a sequence. A global ID in a project URL can
  // collide with an unrelated record's sequence in that same project.
  return projectId ? `/projects/${projectId}/${section}` : null;
}

export async function resolveNotificationTarget(
  notification: Pick<Notification, "related_entity_type" | "related_entity_id">,
  signal?: AbortSignal,
): Promise<string | null> {
  const { related_entity_type: type, related_entity_id: id } = notification;
  if (!type || !id) return null;

  const isChange = type.endsWith('_change');
  const entityType = isChange ? type.slice(0, -'_change'.length) : type;
  const target = await resolveEntityTarget(entityType, id, signal);
  if (!target || !isChange) return target;
  if (entityType === 'doc') return `${target}/revisions?compare=1`;
  if (entityType === 'requirement' && !target.endsWith('/requirements')) return `${target}?compare=1`;
  return target;
}

/** Resolve and navigate to a notification's target. Returns true on success. */
export async function openNotification(
  notification: Pick<Notification, "related_entity_type" | "related_entity_id">,
  navigate: (path: string) => void
): Promise<boolean> {
  try {
    const target = await resolveNotificationTarget(notification);
    if (!target) return false;
    navigate(target);
    return true;
  } catch (error) {
    console.error("Failed to open notification target:", error);
    return false;
  }
}
