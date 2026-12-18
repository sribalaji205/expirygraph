export {
  AWS_TEMPORARY_CREDENTIALS_TYPE,
  awsTemporaryCredentialsAdapter,
  extractTemporaryCredentials,
  type TemporaryCredentialsInput,
} from "./credentials.js";
export {
  extractPresignedUrl,
  type PresignedUrlInput,
  type PresignedUrlOptions,
  S3_PRESIGNED_URL_TYPE,
  s3PresignedUrlAdapter,
} from "./presigned-url.js";
