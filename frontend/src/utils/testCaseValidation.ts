// The write schemas apply the database limits after HTML escaping.
export const CASE_TEXT_LIMIT = 255;
export const CASE_TAG_COUNT_LIMIT = 30;
export function caseTagError(tags: string[]) {
  if (tags.length > CASE_TAG_COUNT_LIMIT) return 'tagCountExceeded';
  if (Array.from(tags.join(',')).length > 500) return 'importTagsTooLong';
}
const entityLengths: Record<string, number> = { '&': 5, '<': 4, '>': 4, '"': 6, "'": 6 };

export function exceedsCaseTextLimit(value: string): boolean {
  let length = 0;
  for (const character of value) {
    length += entityLengths[character] ?? 1;
    if (length > CASE_TEXT_LIMIT) return true;
  }
  return false;
}

export function caseTextError(title: string, reference: string) {
  if (!title.trim()) return 'testCaseTitleRequired';
  if (exceedsCaseTextLimit(title.trim())) return 'importTitleTooLong';
  if (exceedsCaseTextLimit(reference)) return 'importReferenceTooLong';
}
