# Tickfolio

自己部署的投资资产跟踪工具。把券商、交易所和链上钱包的资产汇总到一起，看总资产、收益和走势。

- 自动同步币安、Bitget、Gate、OKX、IBKR、长桥和 EVM 钱包，也可以手动录入
- 收益会扣除出入金，可以切换 USD、CNY 和 HKD
- 用标签给账户分组和筛选
- AI 助手可以通过 MCP 查询和修改数据

## 部署

需要 Docker。

```bash
git clone https://github.com/giuem/tickfolio.git
cd tickfolio
cp .env.example .env
```

在 `.env` 里填两项：

- `POSTGRES_PASSWORD`：数据库密码，用 `openssl rand -hex 24` 生成
- `CREDENTIALS_KEY`：加密平台凭证的密钥，用 `openssl rand -base64 32` 生成。丢失后要重新连接所有平台

然后启动：

```bash
docker compose up -d
```

打开 <http://localhost:3000> 设置密码。

**第一个打开页面的人就能设置密码**，所以默认只监听本机。设好密码后再改 `.env` 里的 `BIND_ADDRESS` 对外开放，并在前面加一层 HTTPS 反向代理。

连接平台时，请使用只读的 API key。

### 升级

升级前先备份。`.env` 也要单独保存一份，没有里面的密钥，备份里的平台凭证无法解密。

```bash
docker compose exec -T db pg_dump -U tickfolio -Fc tickfolio > tickfolio.dump
git pull
docker compose pull
docker compose up -d
```

默认使用跟随 `main` 的 `latest` 镜像。要固定版本，在 `.env` 里设置 `TICKFOLIO_VERSION`。

## 开发

需要 [Vite+](https://viteplus.dev) 和 Docker。先按上面的步骤准备好 `.env`，再运行：

```bash
vp install
vpr db    # 启动开发用的数据库
vpr dev   # http://localhost:3000
```

提交代码前请看 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 说明

- 部分行情来自 Yahoo、东方财富和蛋卷的非官方接口，可能延迟、出错或失效。
- 数据仅供参考，不构成投资建议。
- 本项目和上面提到的平台没有关联。

## 许可证

[MIT](LICENSE)
