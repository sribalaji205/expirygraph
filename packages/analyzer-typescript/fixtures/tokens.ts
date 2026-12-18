// Synthetic fixture: JWTs from jsonwebtoken and jose. Keys are placeholders.
import { SignJWT } from "jose";
import jwt from "jsonwebtoken";

const SESSION_TTL = "15m";

export async function issue(key: Uint8Array, secret: string, ttl: string) {
  const a = jwt.sign({ sub: "user-1" }, secret, { expiresIn: 3600 });
  const b = jwt.sign({ sub: "user-1" }, secret, { expiresIn: SESSION_TTL });
  const c = jwt.sign({ sub: "user-1" }, secret, { expiresIn: "60000" });
  const d = jwt.sign({ sub: "user-1" }, secret);
  const e = jwt.sign({ sub: "user-1" }, secret, { expiresIn: ttl });
  const f = await new SignJWT({ sub: "user-1" }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("2h").sign(key);
  const g = await new SignJWT({ sub: "user-1" }).setExpirationTime(1767225600).sign(key);
  const h = await new SignJWT({ sub: "user-1" }).setExpirationTime(ttl).sign(key);
  return [a, b, c, d, e, f, g, h];
}
