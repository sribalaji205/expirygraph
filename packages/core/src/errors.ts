/** Base class for every error thrown by ExpiryGraph core. */
export class ExpiryGraphError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

/** Input could not be parsed or failed schema validation. */
export class InputValidationError extends ExpiryGraphError {
  readonly issues: readonly string[];
  constructor(message: string, issues: readonly string[] = []) {
    super("INVALID_INPUT", message);
    this.issues = issues;
  }
}

/** A configured resource limit was exceeded. */
export class LimitExceededError extends ExpiryGraphError {
  readonly limit: string;
  readonly max: number;
  readonly actual: number;
  constructor(limit: string, max: number, actual: number) {
    super("LIMIT_EXCEEDED", `Limit "${limit}" exceeded: ${actual} > ${max}.`);
    this.limit = limit;
    this.max = max;
    this.actual = actual;
  }
}
