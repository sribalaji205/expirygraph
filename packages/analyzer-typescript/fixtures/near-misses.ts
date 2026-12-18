// Synthetic fixture: look-alikes that must NOT be recognised.
import { getSignedUrl } from "./local-helpers";

const cacheMap = new Map<string, string>();

export function lookAlikes(signer: { sign(p: object, k: string, o: object): string }) {
  const url = getSignedUrl({ expiresIn: 60 });
  const token = signer.sign({}, "placeholder", { expiresIn: 60 });
  cacheMap.set("k", "v");
  return [url, token];
}
