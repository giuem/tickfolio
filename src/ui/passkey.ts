import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";

/** SimpleWebAuthn 保留了浏览器原来的错误名称。 */
const reasons: Record<string, string> = {
  // 取消、超时和没有可用的 passkey，浏览器不作区分。
  NotAllowedError: "没有完成验证，可以再试一次。",
  InvalidStateError: "这台设备已经添加过 passkey。",
  SecurityError: "这个地址不能用 passkey，请用域名打开，不要用 IP 地址。",
};

/** 弹出系统的 passkey 窗口，失败时给出可以显示的错误。 */
async function prompt<T>(show: () => Promise<T>) {
  if (!browserSupportsWebAuthn()) {
    return { error: "不能使用 passkey：浏览器不支持，或者页面不是用 HTTPS 打开的。" };
  }
  try {
    return { response: await show() };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return { error: reasons[name] ?? "这台设备不能使用 passkey，请换一台设备或浏览器。" };
  }
}

type Options<T extends (input: never) => unknown> = Parameters<T>[0] extends {
  optionsJSON: infer O;
}
  ? O
  : never;

export const createPasskey = (optionsJSON: Options<typeof startRegistration>) =>
  prompt(() => startRegistration({ optionsJSON }));

async function post<T extends object>(path: string, body?: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return (await response.json()) as T | { error: string };
}

/** 用 passkey 登录。成功时已经写好 Cookie，跳转即可。 */
export async function loginWithPasskey(): Promise<{ error?: string }> {
  try {
    const started = await post<{ options: Options<typeof startAuthentication> }>(
      "/api/passkey/options",
    );
    if ("error" in started) return started;
    const { response, error } = await prompt(() =>
      startAuthentication({ optionsJSON: started.options }),
    );
    if (error !== undefined) return { error };
    return await post("/api/passkey/login", response);
  } catch {
    return { error: "没有登录成功，请检查网络后重试。" };
  }
}
