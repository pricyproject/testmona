import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// --- Project-first entity numbering -----------------------------------------
// Every project-scoped entity exposes a per-project `project_seq` used in URLs
// and display badges (so project 2's first requirement is REQ-001 at
// /projects/2/requirements/1, regardless of its global database id). When a row
// has not been numbered yet (created before the rollout, or a legacy bookmark),
// we fall back to the global `id` so links/badges still work.
type SeqLike = { project_seq?: number | null; id: number } | null | undefined;

export function entitySeq(item: SeqLike): number | undefined {
  if (!item) return undefined;
  return item.project_seq ?? item.id;
}

export function docDetailPath(doc: { id: number; project_id?: number | null; project_seq?: number | null }): string {
  if (doc.project_id && doc.project_seq != null) return `/projects/${doc.project_id}/docs/${doc.project_seq}`;
  return `/docs/${doc.id}`;
}

/** Build a display key like `TC-001` / `REQ-007` from a per-project sequence. */
export function entityKey(prefix: string, item: SeqLike, pad = 3): string {
  const seq = entitySeq(item);
  return seq == null ? prefix : `${prefix}-${String(seq).padStart(pad, "0")}`;
}

/**
 * Canonical automation short key for a test case.
 *
 * With a project id this is the scoped form `P2-TC-007` (same shape defect
 * keys already use), which stays unambiguous when one automation repo feeds
 * several TMS projects. Without one it is the bare `TC-007`, which the CI
 * matcher scopes to the run's project. Rows that predate per-project
 * numbering fall back to the global id either way (see `entitySeq`).
 */
export function testCaseScopedKey(item: SeqLike, projectId?: number | null): string {
  const key = entityKey('TC', item);
  // Only genuine sequences get the scope prefix: for legacy rows the number
  // is the global id, and `P2-TC-42` would be read back as sequence 42 —
  // possibly another case entirely. Mirrors the backend canonical key.
  return projectId && item?.project_seq != null ? `P${projectId}-${key}` : key;
}

/**
 * Token to embed in an automated test's name, e.g. `[TC-007]` / `[P2-TC-007]`.
 * The CI importer matches this token (and the `tc_key` property form)
 * against the case's per-project sequence.
 */
export function testCaseAutomationToken(item: SeqLike, projectId?: number | null): string {
  return `[${testCaseScopedKey(item, projectId)}]`;
}
