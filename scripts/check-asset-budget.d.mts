export type Budget = {
  totalMaxBytes: number;
  defaultMaxBytes: number;
  maxBytesByPath: Record<string, number>;
  forbiddenPatterns: { pattern: RegExp; why: string }[];
};
export const BUDGET: Budget;
export const listFiles: (dir: string) => { path: string; bytes: number }[];
export const checkBudget: (files: { path: string; bytes: number }[], budget?: Budget) => string[];
