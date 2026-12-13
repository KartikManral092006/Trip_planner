import { z } from 'zod';
import { ERROR_RULES, WARNING_RULES, type ValidationReport } from './validator.ts';

/*
 * The validator's report as stored in plans.validation, with the time it ran. Read back
 * through this schema, so a stored report is checked, not trusted: if the report's shape
 * ever changes, old rows fail loudly instead of reaching the client half-formed.
 */

const detailValue = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())]);

const issueFields = {
  message: z.string(),
  dayNo: z.int().optional(),
  itemIds: z.array(z.string()).optional(),
  details: z.record(z.string(), detailValue).optional(),
};

export const storedReportSchema = z.object({
  errors: z.array(z.object({ rule: z.enum(ERROR_RULES), ...issueFields })),
  warnings: z.array(z.object({ rule: z.enum(WARNING_RULES), ...issueFields })),
  totals: z.object({
    currency: z.string(),
    tripDays: z.int(),
    categoriesPerPerson: z.string(),
    knownItemCostsPerPerson: z.string(),
    totalPerPerson: z.string(),
    isLowerBound: z.boolean(),
    lowestMemberBudget: z.string().nullable(),
    withinBudget: z.boolean().nullable(),
  }),
  validatedAt: z.iso.datetime(),
});

export type StoredReport = z.output<typeof storedReportSchema>;

/** The report with its time, ready for a JSON column (undefined fields dropped). */
export function toStoredReport(report: ValidationReport, validatedAt: Date): StoredReport {
  return storedReportSchema.parse(
    JSON.parse(JSON.stringify({ ...report, validatedAt: validatedAt.toISOString() })),
  );
}
