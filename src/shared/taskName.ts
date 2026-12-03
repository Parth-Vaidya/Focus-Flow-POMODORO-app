export const MAX_TASK_NAME_LENGTH = 200;

export interface TaskValidationResult {
  valid: boolean;
  displayName: string;
  normalizedKey: string;
  matchedExisting?: string;
  error?: string;
}

/**
 * Trims leading and trailing whitespace and collapses consecutive internal whitespace
 * into a single space while preserving the user's original capitalization for display.
 */
export function sanitizeTaskDisplayName(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, MAX_TASK_NAME_LENGTH);
}

/**
 * Normalizes a task name for case-insensitive, whitespace-normalized duplicate comparisons.
 */
export function normalizeTaskKey(raw: string): string {
  return sanitizeTaskDisplayName(raw).toLowerCase();
}

/**
 * Validates a candidate task name against existing task names using normalized comparison.
 * Rejects empty/whitespace-only names and duplicate names.
 */
export function validateNewTaskName(
  raw: string,
  existingTaskNames: ReadonlyArray<string | null | undefined>
): TaskValidationResult {
  const displayName = sanitizeTaskDisplayName(raw);
  const normalizedKey = displayName.toLowerCase();

  if (!displayName) {
    return {
      valid: false,
      displayName: '',
      normalizedKey: '',
      error: 'Task name cannot be empty.',
    };
  }

  for (const existing of existingTaskNames) {
    if (!existing) continue;
    const existingKey = normalizeTaskKey(existing);
    if (existingKey && existingKey === normalizedKey) {
      return {
        valid: false,
        displayName,
        normalizedKey,
        matchedExisting: existing,
        error: 'This task already exists.',
      };
    }
  }

  return {
    valid: true,
    displayName,
    normalizedKey,
  };
}
