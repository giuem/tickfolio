import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  CREDENTIALS_KEY: z
    .base64()
    .transform((text) => Buffer.from(text, "base64"))
    .refine((key) => key.length === 32, "需要 32 字节，用 openssl rand -base64 32 生成"),
  /** 没有设置时，Docker Compose 传进来的是空字符串。 */
  APP_URL: z
    .union([z.literal(""), z.url({ protocol: /^https?$/ })])
    .optional()
    .transform((url) => (url ? new URL(url).origin : undefined)),
});

export function parseEnv(source: Record<string, string | undefined>) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`环境变量配置有误：\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
