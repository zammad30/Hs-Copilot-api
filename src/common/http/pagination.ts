import { z } from "zod";

export const DEFAULT_PAGE = 1;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 500;

// Query values arrive as text. Only plain digits without a leading zero pass, so
// "", "0", "1.5", "+1", "1e3", " 1" and a repeated parameter (an array) are all
// refused, and a value too large to be a safe integer cannot slip through.
const positiveIntegerText = z
  .string()
  .regex(/^[1-9][0-9]*$/, { error: "Must be a positive integer" })
  .transform(Number)
  .pipe(z.number().int({ error: "Must be a positive integer" }));

// Not strict on purpose: unknown query parameters are ignored (contract,
// Conventions). A list that has filters or a sort builds on this object.
export const pageQuerySchema = z.object({
  page: positiveIntegerText.default(DEFAULT_PAGE),
  pageSize: positiveIntegerText
    .pipe(z.number().max(MAX_PAGE_SIZE, { error: `Must be at most ${MAX_PAGE_SIZE}` }))
    .default(DEFAULT_PAGE_SIZE),
});

export type PageQuery = z.infer<typeof pageQuerySchema>;

// The number of rows to skip, or undefined when it is too large to be a safe
// integer. Such a page is always past the end, so the caller returns an empty
// page and never sends the number to the database.
export function toOffset(page: number, pageSize: number): number | undefined {
  const offset = (page - 1) * pageSize;
  return Number.isSafeInteger(offset) ? offset : undefined;
}

export function listResponseSchema<T extends z.ZodType>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  });
}

export interface ListResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

// The list envelope of the contract (Lists, sorting and filters).
export function buildListResponse<T>(items: T[], total: number, query: PageQuery): ListResponse<T> {
  return { items, total, page: query.page, pageSize: query.pageSize };
}
