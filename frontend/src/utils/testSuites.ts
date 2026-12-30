import type { TestSuite } from '@/types';

export const SUITE_STATUSES = ['active', 'inactive', 'archived'] as const;
export const SUITE_NAME_LIMIT = 255;
export const SUITE_DESCRIPTION_LIMIT = 1000;

// Suite and case schemas escape these characters on write. Decode one layer for React
// text nodes, searches and input values, without interpreting markup.
const storedEntities: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'",
};

export function decodeStoredText(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|#x27);/g, (entity) => storedEntities[entity]);
}

export const suiteText = decodeStoredText;

export function suiteForDisplay(suite: TestSuite): TestSuite {
  return {
    ...suite,
    name: suiteText(suite.name),
    description: suite.description && suiteText(suite.description),
  };
}
