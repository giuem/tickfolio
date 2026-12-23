import { parseEnv } from "./env";

/**
 * 浏览器访问应用用的地址，例如 https://portfolio.example.com。
 * 反向代理后面看到的协议和域名不一定对，所以优先用 APP_URL，其次用代理转发的请求头。
 */
export function publicOrigin(request: Request, appUrl = parseEnv(process.env).APP_URL) {
  if (appUrl) return appUrl;
  const url = new URL(request.url);
  // 经过多层代理时，第一个是最外层。
  const forwarded = (name: string) => request.headers.get(name)?.split(",")[0]?.trim();
  const protocol = forwarded("x-forwarded-proto") || url.protocol.replace(":", "");
  const host = forwarded("x-forwarded-host") || url.host;
  return new URL(`${protocol}://${host}`).origin;
}
