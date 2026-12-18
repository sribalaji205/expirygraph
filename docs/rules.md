# Validation rules

<!-- Generated from RULE_CATALOG in packages/core by scripts/gen-rules-doc.mjs. Do not edit by hand. -->

Every finding names the rule that produced it. When several rules describe the same failure, the most
specific one is reported and the others are listed as also matched, so each root cause appears once.

| Rule | Code | What it means |
|---|---|---|
| [EG001](#eg001) | `RESOURCE_EXPIRED` | Resource already expired |
| [EG002](#eg002) | `INSUFFICIENT_LIFETIME` | Insufficient resource lifetime |
| [EG003](#eg003) | `DEPENDENCY_EXPIRES_EARLIER` | Dependency expires earlier |
| [EG004](#eg004) | `QUEUE_DELAY_EXCEEDS_LIFETIME` | Queue delay exceeds lifetime |
| [EG005](#eg005) | `RETRY_WINDOW_EXCEEDS_LIFETIME` | Retry window exceeds lifetime |
| [EG006](#eg006) | `MISSING_RESOURCE_DEPENDENCY` | Missing dependency |
| [EG007](#eg007) | `CIRCULAR_DEPENDENCY` | Circular dependency |
| [EG008](#eg008) | `UNKNOWN_EXECUTION_DURATION` | Unknown execution duration |
| [EG009](#eg009) | `STALE_CHECKPOINT_RESOURCE` | Stale checkpoint resource |
| [EG010](#eg010) | `INVALID_RESOURCE_CONTRACT` | Invalid resource contract |

## EG001

**`RESOURCE_EXPIRED`** · Resource already expired

A required resource is already expired at the evaluation instant (after clock-skew tolerance).

Read it from the command line with `expirygraph explain EG001`.

## EG002

**`INSUFFICIENT_LIFETIME`** · Insufficient resource lifetime

A resource expires before the latest instant an operation needs it. Also reported as UNKNOWN when the resource's expiry is not declared.

Read it from the command line with `expirygraph explain EG002`.

## EG003

**`DEPENDENCY_EXPIRES_EARLIER`** · Dependency expires earlier

The resource's own lifetime would be enough, but a BOUNDED_BY dependency (for example the credentials that signed a URL) ends it earlier; or a REQUIRED_AT_ISSUE dependency had already expired when the resource was issued.

Read it from the command line with `expirygraph explain EG003`.

## EG004

**`QUEUE_DELAY_EXCEEDS_LIFETIME`** · Queue delay exceeds lifetime

The requirement would hold without the queue delay on the critical path (queueDelay fields and operations of kind 'queue').

Read it from the command line with `expirygraph explain EG004`.

## EG005

**`RETRY_WINDOW_EXCEEDS_LIFETIME`** · Retry window exceeds lifetime

The first attempt would satisfy the requirement, but a later retry would need the resource after it expires.

Read it from the command line with `expirygraph explain EG005`.

## EG006

**`MISSING_RESOURCE_DEPENDENCY`** · Missing dependency

A reference names a resource or operation that is not declared: a resource dependency, an operation's dependsOn, a required resource, or a checkpoint target.

Read it from the command line with `expirygraph explain EG006`.

## EG007

**`CIRCULAR_DEPENDENCY`** · Circular dependency

A cycle exists in the resource dependency graph or the operation graph, so the affected lifetimes or timings cannot be computed.

Read it from the command line with `expirygraph explain EG007`.

## EG008

**`UNKNOWN_EXECUTION_DURATION`** · Unknown execution duration

The instant a resource is needed is unbounded because an operation on the path has no maxDuration, has unbounded retries, or follows a checkpoint with an unbounded resume delay.

Read it from the command line with `expirygraph explain EG008`.

## EG009

**`STALE_CHECKPOINT_RESOURCE`** · Stale checkpoint resource

A resource is stale after resuming from a checkpoint: it is expired at resume time, or the requirement would hold without the checkpoint's resume delay.

Read it from the command line with `expirygraph explain EG009`.

## EG010

**`INVALID_RESOURCE_CONTRACT`** · Invalid resource contract

A resource or requirement contract is internally inconsistent: expiry before creation, missing fields for the declared expiration or consumption semantics, offsets beyond maxDuration, or conflicting expiresAt and ttl.

Read it from the command line with `expirygraph explain EG010`.
