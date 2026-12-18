// Synthetic fixture: presigned URLs handed to a BullMQ queue.
import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Queue } from "bullmq";

const URL_LIFETIME_SECONDS = 60 * 10;
const queue = new Queue("transcode");

export async function enqueue(client: S3Client, key: string, ttlFromCaller: number, extra: { expiresIn: number }) {
  const command = new GetObjectCommand({ Bucket: "example-bucket", Key: key });
  const literal = await getSignedUrl(client, command, { expiresIn: 3600 });
  const viaConst = await getSignedUrl(client, command, { expiresIn: URL_LIFETIME_SECONDS });
  const defaulted = await getSignedUrl(client, command);
  const dynamic = await getSignedUrl(client, command, { expiresIn: ttlFromCaller });
  const spread = await getSignedUrl(client, command, { ...extra });
  const tooLong = await getSignedUrl(client, command, { expiresIn: 8 * 24 * 3600 });
  await queue.add("transcode", { url: viaConst, key }, { delay: 30 * 60 * 1000 });
  return [literal, defaulted, dynamic, spread, tooLong];
}
