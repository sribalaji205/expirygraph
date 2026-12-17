/** Configuration written by `expirygraph init`: the signed-URL example, unsafe on purpose. */
export const INIT_TEMPLATE = `# ExpiryGraph configuration (version 1).
# Run:  expirygraph check expirygraph.yaml
# Docs: https://github.com/sribalaji205/expirygraph/blob/main/docs/cli.md
#
# A video job downloads an S3 presigned URL. The URL is valid for 60 minutes,
# but it was signed with temporary credentials that last only 30 minutes, so
# it stops working when they expire. The download starts after up to 25
# minutes of queueing and 15 minutes of preprocessing: minute 40.
# This file is unsafe on purpose: check reports EG003 (10 minutes short).
# Fix it by giving signing-credential a ttl longer than 40m, for example 45m.

version: 1

resources:
  - id: signing-credential
    type: aws-sts
    ttl: 30m

  - id: input-video
    type: s3-presigned-url
    ttl: 60m
    dependencies:
      # The URL stops working when its signing credential expires.
      - id: signing-credential
        relation: BOUNDED_BY

workflow:
  id: video-processing
  operations:
    - id: queue-wait
      kind: queue
      maxDuration: 25m

    - id: preprocess
      dependsOn: [queue-wait]
      maxDuration: 15m

    - id: download
      dependsOn: [preprocess]
      maxDuration: 10m
      requiredResources:
        # The URL only has to be valid when the download starts.
        - id: input-video
          semantics: START_ONLY
`;
