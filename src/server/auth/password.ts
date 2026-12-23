import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const deriveKey = promisify(argon2);
const cost = { memory: 65_536, passes: 3, parallelism: 1 };

async function derive(password: string, salt: Buffer, params: typeof cost) {
  return deriveKey("argon2id", { ...params, message: password, nonce: salt, tagLength: 32 });
}

/** 参数和盐一起存，以后提高强度时旧密码仍能验证。 */
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, cost);
  return JSON.stringify({ ...cost, salt: salt.toString("base64"), key: key.toString("base64") });
}

export async function verifyPassword(password: string, stored: string) {
  const { salt, key, ...params } = JSON.parse(stored) as typeof cost & {
    salt: string;
    key: string;
  };
  const expected = Buffer.from(key, "base64");
  return timingSafeEqual(await derive(password, Buffer.from(salt, "base64"), params), expected);
}
