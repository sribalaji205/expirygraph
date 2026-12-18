import { type AdapterResult, adapterSuccess, adapterUnknown, type ResourceAdapter } from "@expirygraph/core";

export const AWS_TEMPORARY_CREDENTIALS_TYPE = "aws-sts";

/**
 * Input: an object shaped like STS `Credentials` (`Expiration`) or an AWS SDK
 * v3 credential object (`expiration`). Only the expiration is read; access
 * keys, secret keys and session tokens in the object are ignored and never
 * copied.
 */
export interface TemporaryCredentialsInput {
  readonly Expiration?: Date | string | number;
  readonly expiration?: Date | string | number;
  readonly [key: string]: unknown;
}

function toMs(value: unknown): number | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.length <= 64) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** Extracts the expiry of temporary AWS credentials. */
export function extractTemporaryCredentials(input: TemporaryCredentialsInput, resourceId: string): AdapterResult {
  if (typeof input !== "object" || input === null) {
    return adapterUnknown("expected a credentials object", AWS_TEMPORARY_CREDENTIALS_TYPE);
  }
  const raw = input.Expiration ?? input.expiration;
  if (raw === undefined) {
    return adapterUnknown(
      "the credentials have no expiration; long-term keys or a provider that does not report it cannot be checked",
      AWS_TEMPORARY_CREDENTIALS_TYPE,
    );
  }
  const expiresAt = toMs(raw);
  if (expiresAt === null) return adapterUnknown("the expiration is not a valid date", AWS_TEMPORARY_CREDENTIALS_TYPE);
  return adapterSuccess({
    id: resourceId,
    type: AWS_TEMPORARY_CREDENTIALS_TYPE,
    expiresAt,
    metadata: { source: "aws-temporary-credentials" },
  });
}

/** Adapter for temporary AWS credentials. */
export const awsTemporaryCredentialsAdapter: ResourceAdapter<TemporaryCredentialsInput> = {
  name: "aws-temporary-credentials",
  resourceTypes: [AWS_TEMPORARY_CREDENTIALS_TYPE],
  extract: (input, context) => extractTemporaryCredentials(input, context.resourceId),
};
