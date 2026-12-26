# 参与贡献

- 发现问题或有建议，先开 issue。较大的改动请先讨论，再写代码。
- 不要在 issue、PR 和测试数据里放真实的 API key、账号或资产数据。
- 安全漏洞不要公开提交，见 [SECURITY.md](SECURITY.md)。

## 开发

需要 [Vite+](https://viteplus.dev) 和 Docker。

```bash
cp .env.example .env   # 填上 CREDENTIALS_KEY
vp install
vpr db                 # 启动开发和测试用的数据库
vpr dev                # http://localhost:3000
```

## 提交 PR

1. Fork 仓库，从 `main` 建分支。
2. 改了 `src/server/db/schema.ts` 时，运行 `vpr db:generate`，把生成的迁移文件一起提交。
3. 确认 `vp check` 和 `vp test run` 都通过。测试需要先运行 `vpr db`。
4. 在 PR 里写明为什么改，以及怎么验证的。

接入新平台时，在 `src/server/providers` 里实现 `PositionProvider`，再加到 `registry.ts`。
