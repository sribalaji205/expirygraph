import { BUILTIN_RULES } from "./builtin.js";

export interface RuleInfo {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly priority: number;
}

/** Metadata for every built-in rule, for `explain` commands and docs. */
export const RULE_CATALOG: readonly RuleInfo[] = Object.freeze(
  BUILTIN_RULES.map(({ id, code, title, description, priority }) =>
    Object.freeze({ id, code, title, description, priority }),
  ),
);

/** Looks up a built-in rule by id (`EG003`) or code (`DEPENDENCY_EXPIRES_EARLIER`), case-insensitive. */
export function findRule(idOrCode: string): RuleInfo | undefined {
  const key = idOrCode.trim().toUpperCase();
  return RULE_CATALOG.find((r) => r.id === key || r.code === key);
}
