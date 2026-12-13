import type { z } from 'zod';
import { AppError } from './errors.ts';

/**
 * Parse request input against a schema, or throw a 400 listing each problem.
 * The details name the field and the rule, never the value that was sent.
 */
export function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
    throw new AppError(400, 'VALIDATION_ERROR', 'The request is not valid.', details);
  }
  return result.data;
}
