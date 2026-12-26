import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { expect, test } from "vite-plus/test";
import type { Database } from "../db/client";
import { passkeys } from "../db/schema";
import { createTestDb } from "../db/testing";
import {
  beginRegistration,
  Challenges,
  finishRegistration,
  handlePasskeyLogin,
  handlePasskeyOptions,
  hasPasskeys,
  listPasskeys,
  deletePasskey,
  type RegistrationResponseJSON,
} from "./passkeys";
import { getAuthState } from "./session";

const ORIGIN = "https://portfolio.example.com";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();
const json = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

const PRESENT = 0x01;
const VERIFIED = 0x04;
const HAS_KEY = 0x40;

/** 模拟一台设备：建一个 ES256 的 passkey，再用它签名。 */
function createDevice(origin = ORIGIN) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(16);
  let counter = 0;

  const authenticatorData = (flags: number, siteOrigin: string) => {
    const head = Buffer.alloc(5);
    head[0] = flags;
    head.writeUInt32BE(counter, 1);
    return Buffer.concat([sha256(new URL(siteOrigin).hostname), head]);
  };

  return {
    /** 让设备报告的使用次数变回去，相当于用了一份旧的副本。 */
    rewind: () => {
      counter = 0;
    },
    register(challenge: string, siteOrigin = origin): RegistrationResponseJSON {
      const { x, y } = publicKey.export({ format: "jwk" });
      // COSE 公钥：kty=EC2，alg=ES256，crv=P-256，然后是 x 和 y。
      const cose = Buffer.concat([
        Buffer.from("a5010203262001215820", "hex"),
        Buffer.from(x!, "base64url"),
        Buffer.from("225820", "hex"),
        Buffer.from(y!, "base64url"),
      ]);
      const authData = Buffer.concat([
        authenticatorData(PRESENT | VERIFIED | HAS_KEY, siteOrigin),
        Buffer.alloc(16),
        Buffer.from([0, id.length]),
        id,
        cose,
      ]);
      // CBOR：{ fmt: "none", attStmt: {}, authData }
      const attestation = Buffer.concat([
        Buffer.from([0xa3, 0x63]),
        Buffer.from("fmt"),
        Buffer.from([0x64]),
        Buffer.from("none"),
        Buffer.from([0x67]),
        Buffer.from("attStmt"),
        Buffer.from([0xa0, 0x68]),
        Buffer.from("authData"),
        Buffer.from([0x58, authData.length]),
        authData,
      ]);
      return {
        id: id.toString("base64url"),
        rawId: id.toString("base64url"),
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: json({ type: "webauthn.create", challenge, origin: siteOrigin }),
          attestationObject: attestation.toString("base64url"),
        },
      };
    },
    login(challenge: string, { siteOrigin = origin, flags = PRESENT | VERIFIED } = {}) {
      counter += 1;
      const authData = authenticatorData(flags, siteOrigin);
      const clientDataJSON = json({ type: "webauthn.get", challenge, origin: siteOrigin });
      const signed = Buffer.concat([authData, sha256(Buffer.from(clientDataJSON, "base64url"))]);
      return {
        id: id.toString("base64url"),
        rawId: id.toString("base64url"),
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON,
          authenticatorData: authData.toString("base64url"),
          signature: sign("sha256", signed, privateKey).toString("base64url"),
        },
      };
    },
  };
}

const post = (body: unknown = {}, origin = ORIGIN) =>
  new Request("http://app:3000/", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { origin },
  });

async function register(db: Database, device = createDevice(), origin = ORIGIN) {
  const challenges = new Challenges();
  const { options } = await beginRegistration(db, challenges, post({}, origin));
  const response = device.register(options!.challenge, origin);
  const result = await finishRegistration(db, challenges, post({}, origin), {
    name: "iPhone",
    response,
  });
  expect(result).toEqual({});
  return device;
}

async function startLogin(db: Database, challenges: Challenges) {
  const response = await handlePasskeyOptions(db, challenges, post());
  const { options } = (await response.json()) as { options: { challenge: string; rpId: string } };
  return options;
}

const errorOf = async (response: Response) => {
  expect(response.headers.has("set-cookie")).toBe(false);
  return ((await response.json()) as { error?: string }).error;
};

const REJECTED = "passkey 验证没有通过，请重试。";

test("添加后可以登录，并记下使用时间", async () => {
  const db = await createTestDb();
  expect(await hasPasskeys(db)).toBe(false);
  const device = await register(db);
  expect(await hasPasskeys(db)).toBe(true);
  expect(await listPasskeys(db)).toMatchObject([
    { name: "iPhone", origin: ORIGIN, lastUsedAt: null },
  ]);

  const challenges = new Challenges();
  const { challenge, rpId } = await startLogin(db, challenges);
  expect(rpId).toBe("portfolio.example.com");
  const response = await handlePasskeyLogin(db, challenges, post(device.login(challenge)));
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
  // 还没有设置密码时是 setup_required，所以直接看会话有没有建好。
  await db.execute("insert into owner (password_hash) values ('unused')");
  const visit = new Request("http://app:3000/", { headers: { cookie } });
  expect(await getAuthState(db, visit)).toBe("signed_in");
  expect((await listPasskeys(db))[0]!.lastUsedAt).toBeInstanceOf(Date);
});

test("同一个响应不能用第二次", async () => {
  const db = await createTestDb();
  const device = await register(db);
  // 很多设备的使用次数始终是 0，只能靠随机数防止重放。
  const challenges = new Challenges();
  const { challenge } = await startLogin(db, challenges);
  const answer = device.login(challenge);
  expect((await handlePasskeyLogin(db, challenges, post(answer))).status).toBe(200);
  await db.update(passkeys).set({ counter: 0 });
  expect(await errorOf(await handlePasskeyLogin(db, challenges, post(answer)))).toBe(REJECTED);
});

test("签名、地址、设备验证或使用次数不对时不能登录", async () => {
  const db = await createTestDb();
  const device = await register(db);
  const challenges = new Challenges();
  const attempt = async (answer: (challenge: string) => object, origin = ORIGIN) => {
    const { challenge } = await startLogin(db, challenges);
    return errorOf(await handlePasskeyLogin(db, challenges, post(answer(challenge), origin)));
  };
  const stranger = createDevice();
  const evil = "https://evil.example.com";

  // 用别人的私钥签名，冒充已经添加的 passkey。
  const id = device.login("").id;
  expect(await attempt((c) => ({ ...stranger.login(c), id, rawId: id }))).toBe(REJECTED);
  expect(await attempt((c) => device.login(c, { siteOrigin: evil }), evil)).toBe(REJECTED);
  expect(await attempt((c) => device.login(c, { flags: PRESENT }))).toBe(REJECTED);
  expect(await attempt(() => device.login("made-up"))).toBe(REJECTED);
  expect(await attempt(() => ({ id }))).toBe(REJECTED);
  expect(await attempt(() => [])).toBe(REJECTED);

  const { challenge } = await startLogin(db, challenges);
  expect((await handlePasskeyLogin(db, challenges, post(device.login(challenge)))).status).toBe(
    200,
  );
  device.rewind();
  expect(await attempt((c) => device.login(c))).toBe(REJECTED);
});

test("删除后不能再登录", async () => {
  const db = await createTestDb();
  const device = await register(db);
  const challenges = new Challenges();
  const { challenge } = await startLogin(db, challenges);
  await deletePasskey(db, (await listPasskeys(db))[0]!.id);
  const response = await handlePasskeyLogin(db, challenges, post(device.login(challenge)));
  expect(await errorOf(response)).toMatch("已经在设置里删除");
});

test("只能在添加时的地址使用", async () => {
  const db = await createTestDb();
  await register(db, createDevice(), "http://localhost:3000");
  const response = await handlePasskeyOptions(db, new Challenges(), post());
  expect(await errorOf(response)).toMatch("在这个地址还没有添加过 passkey");
  // 换一个地址可以再添加，不会因为在别处添加过而被拦下。
  const { options } = await beginRegistration(db, new Challenges(), post());
  expect(options!.excludeCredentials).toEqual([]);
});

test("添加时检查随机数和地址，已经添加过的会告诉浏览器排除", async () => {
  const db = await createTestDb();
  const challenges = new Challenges();
  const { options } = await beginRegistration(db, challenges, post());
  const finish = (response: RegistrationResponseJSON) =>
    finishRegistration(db, challenges, post(), { name: "iPhone", response });
  const device = createDevice();
  expect(await finish(device.register("made-up"))).toEqual({ error: REJECTED });
  const evil = "https://evil.example.com";
  expect(await finish(device.register(options!.challenge, evil))).toEqual({ error: REJECTED });
  expect(await finish({} as RegistrationResponseJSON)).toEqual({ error: REJECTED });
  expect(await hasPasskeys(db)).toBe(false);

  await register(db, device);
  const again = await beginRegistration(db, challenges, post());
  expect(again.options!.excludeCredentials).toMatchObject([{ id: device.login("").id }]);
});

test("随机数只能用一次，5 分钟后过期，个数有上限", () => {
  const challenges = new Challenges();
  challenges.add("a", 0);
  expect(challenges.use("a", 1000)).toBe(true);
  expect(challenges.use("a", 1000)).toBe(false);
  challenges.add("b", 0);
  expect(challenges.use("b", 5 * 60_000)).toBe(false);
  for (let i = 0; i <= 1000; i += 1) challenges.add(`c${i}`, 0);
  expect(challenges.use("c0", 1)).toBe(false);
  expect(challenges.use("c1", 1)).toBe(true);
  expect(challenges.use("c1000", 1)).toBe(true);
});
