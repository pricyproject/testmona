import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { seqAPI } from '@/lib/api';

/**
 * Resolve a project-first URL number (the per-project `project_seq`, e.g. the `1`
 * in `/projects/2/requirements/1`) to the global entity id that the detail and
 * sub-resource APIs are keyed on.
 *
 * While the lookup is in flight `id` is `NaN` (so the pages' existing
 * `Number.isFinite` / `!id` guards naturally wait); callers also have `loading`.
 * If the number isn't a per-project sequence (legacy bookmark, or a row not yet
 * numbered) the resolver falls back to treating it as a global id, so old links keep
 * working. A non-numeric param (e.g. a requirement key like `REQ-001`) yields `NaN`;
 * pages that accept string keys handle that case themselves.
 */
export function useResolvedEntityId(
  projectId: number | string | undefined,
  entity: string,
  rawParam: string | number | undefined,
): { id: number; loading: boolean } {
  const sequence = Number(rawParam);
  const parsedProjectId = Number(projectId);
  const validSequence = Number.isSafeInteger(sequence) && sequence > 0;
  const validProject = Number.isSafeInteger(parsedProjectId) && parsedProjectId > 0;
  const lookupKey = validSequence && validProject ? `${parsedProjectId}/${entity}/${sequence}` : null;
  const [resolution, setResolution] = useState<{ key: string; id: number } | null>(null);

  useEffect(() => {
    if (!lookupKey) return;
    let cancelled = false;
    seqAPI
      .resolve(parsedProjectId, entity, sequence)
      .then((resolved) => {
        if (!cancelled) setResolution({ key: lookupKey, id: resolved });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const id = isAxiosError(error) && error.response?.status === 404 ? sequence : NaN;
          setResolution({ key: lookupKey, id });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [lookupKey, parsedProjectId, entity, sequence]);

  if (!lookupKey) {
    return { id: projectId == null && validSequence ? sequence : NaN, loading: false };
  }
  return resolution?.key === lookupKey
    ? { id: resolution.id, loading: false }
    : { id: NaN, loading: true };
}
