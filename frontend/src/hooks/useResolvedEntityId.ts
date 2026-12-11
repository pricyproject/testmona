import { useEffect, useReducer, useState } from 'react';
import { seqAPI } from '@/lib/api';

/**
 * Resolve a project-first URL number (the per-project `project_seq`, e.g. the `1`
 * in `/projects/2/requirements/1`) to the global entity id that the detail and
 * sub-resource APIs are keyed on.
 *
 * While the lookup is in flight `id` is `NaN` (so the pages' existing
 * `Number.isFinite` / `!id` guards naturally wait); callers also have `loading`.
 * If the number isn't a per-project sequence (legacy bookmark, or a row not yet
 * numbered) the backend resolver falls back to the project-scoped global id, so
 * old links keep working; a true 404 surfaces as an error with ``id`` NaN. A
 * non-numeric param (e.g. a requirement key like `REQ-001`) yields `NaN`;
 * pages that accept string keys handle that case themselves.
 */
export function useResolvedEntityId(
  projectId: number | string | undefined,
  entity: string,
  rawParam: string | number | undefined,
): { id: number; loading: boolean; error?: unknown; retry: () => void } {
  const sequence = Number(rawParam);
  const parsedProjectId = Number(projectId);
  const validSequence = Number.isSafeInteger(sequence) && sequence > 0;
  const validProject = Number.isSafeInteger(parsedProjectId) && parsedProjectId > 0;
  const [attempt, retry] = useReducer((previous: number) => previous + 1, 0);
  const lookupKey = validSequence && validProject ? `${parsedProjectId}/${entity}/${sequence}/${attempt}` : null;
  const [resolution, setResolution] = useState<{ key: string; id: number; error?: unknown } | null>(null);

  useEffect(() => {
    if (!lookupKey) return;
    const controller = new AbortController();
    seqAPI
      .resolve(parsedProjectId, entity, sequence, controller.signal)
      .then((resolved) => {
        if (!controller.signal.aborted) setResolution({ key: lookupKey, id: resolved });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        // No frontend legacy fallback: the backend resolver already retries a
        // missed seq against the project-scoped global id. Re-treating a 404
        // here as a global id would fetch an entity that may belong to a
        // different project than the URL claims.
        setResolution({ key: lookupKey, id: NaN, error });
      });
    return () => {
      controller.abort();
    };
  }, [lookupKey, parsedProjectId, entity, sequence]);

  if (!lookupKey) {
    return { id: projectId == null && validSequence ? sequence : NaN, loading: false, retry };
  }
  return resolution?.key === lookupKey
    ? { id: resolution.id, error: resolution.error, loading: false, retry }
    : { id: NaN, loading: true, retry };
}
