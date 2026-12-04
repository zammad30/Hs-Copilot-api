import { z } from "zod";
import { CLASSIFICATION_STATUSES } from "../../common/classification/classification-constants.js";
import { pageQuerySchema } from "../../common/http/pagination.js";

const DEFAULT_SORT = "-updatedAt";
const SEARCH_MAX = 200;
const NUL = "\0";

// An empty value is no filter (contract, Lists). Every value is a plain string,
// so a parameter that is repeated (an array) is 422.
const sortSchema = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value === "" ? DEFAULT_SORT : value))
  .pipe(z.string().regex(/^-?(updatedAt|createdAt|confidence)$/, { error: "Unknown sort field" }))
  .transform((value) => ({
    field: value.startsWith("-") ? value.slice(1) : value,
    descending: value.startsWith("-"),
  }))
  .pipe(
    z.object({ field: z.enum(["updatedAt", "createdAt", "confidence"]), descending: z.boolean() }),
  );

// Comma-separated values, no trimming: `approved, rejected` has an invalid value.
const statusSchema = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value === "" ? undefined : value.split(",")))
  .pipe(z.array(z.enum(CLASSIFICATION_STATUSES)).optional());

const searchSchema = z
  .string()
  .max(SEARCH_MAX)
  .refine((value) => !value.includes(NUL), { error: "Invalid character" })
  .optional()
  .transform((value) => (value === undefined || value.trim() === "" ? undefined : value.trim()));

// `expiring=false` and an empty value both mean no filter.
const expiringSchema = z
  .enum(["true", "false", ""])
  .optional()
  .transform((value) => value === "true");

// Not strict on purpose: unknown query parameters are ignored (contract,
// Conventions).
export const listClassificationsQuerySchema = z.object({
  page: pageQuerySchema.shape.page,
  pageSize: pageQuerySchema.shape.pageSize,
  sort: sortSchema,
  status: statusSchema,
  search: searchSchema,
  expiring: expiringSchema,
});

export type ListClassificationsQuery = z.infer<typeof listClassificationsQuerySchema>;

// GET /export/classifications takes the list filters and the sort, never a page
// (contract, Export). A `page` or `pageSize` sent anyway is an unknown query
// parameter and is ignored.
export const exportClassificationsQuerySchema = z.object({
  sort: sortSchema,
  status: statusSchema,
  search: searchSchema,
  expiring: expiringSchema,
});

export type ExportClassificationsQuery = z.infer<typeof exportClassificationsQuerySchema>;
