import type { TestCase } from '@/types';

export function getStepError(steps: NonNullable<TestCase['test_steps']>) {
  if (!steps.length) return { key: 'importMultistepActionRequired', row: 1 } as const;
  for (const [index, step] of steps.entries()) {
    if (!step.action?.trim()) return { key: 'importMultistepActionRequired', row: index + 1 } as const;
    if (!step.expected_result?.trim()) return { key: 'importMultistepExpectedRequired', row: index + 1 } as const;
  }
}
