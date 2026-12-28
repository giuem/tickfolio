# Tickfolio

自己部署的投资资产跟踪工具。把券商、交易所和链上钱包的资产汇总到一起，看总资产、收益和走势。

![总览页，图中是示例数据](docs/overview.png)

- 自动同步券商、交易所和链上钱包，也可以手动录入
- 收益会扣除出入金，可以切换 USD、CNY 和 HKD
- 用标签给账户分组和筛选
- AI 助手可以通过 MCP 查询和修改数据

## 支持的平台

| 平台     | 接入方式                  | 默认更新频率 | 出入金         | 分红和费用 | 补接入前的历史             |
| -------- | ------------------------- | ------------ | -------------- | ---------- | -------------------------- |
| 币安     | API key                   | 每小时       | ✅             | —          | —                          |
| Bitget   | API key                   | 每小时       | ✅             | —          | —                          |
| Gate     | API key                   | 每小时       | ✅             | —          | —                          |
| OKX      | API key                   | 每小时       | ✅             | —          | —                          |
| IBKR     | Flex Web Service          | 每天         | ✅             | ✅         | ✅                         |
| 长桥     | OAuth 授权                | 每小时       | ✅             | ✅         | ✅ 最早到 2024 年 9 月左右 |
| EVM 钱包 | 钱包地址和 Zerion API key | 每 6 小时    | 按持仓变化推算 | —          | —                          |
| 手动录入 | —                         | —            | 按持仓变化推算 | —          | —                          |

API key 只需要读取权限。要勾选哪些权限、哪些产品不包括在内，连接时页面上有说明。

## 部署

```bash
mkdir tickfolio && cd tickfolio
curl -fO https://raw.githubusercontent.com/giuem/tickfolio/main/compose.yaml
curl -f https://raw.githubusercontent.com/giuem/tickfolio/main/.env.example | sed \
  -e "s|^POSTGRES_PASSWORD=$|&$(openssl rand -hex 24)|" \
  -e "s|^CREDENTIALS_KEY=$|&$(openssl rand -base64 32)|" > .env
docker compose up -d
```

第三条命令会生成数据库密码和加密平台凭证的密钥，写到 `.env` 里。只在首次部署时运行，重新运行会覆盖原来的密钥。

打开 <http://localhost:3000> 设置密码。第一个打开页面的人就能设置，所以默认只监听本机，设好后再对外开放。部署在服务器上时，先在自己的电脑上运行 `ssh -L 3000:localhost:3000 <服务器>`，再打开上面的地址。

### 通过 Cloudflare Tunnel 访问

不用开放端口，也不用自己配置 HTTPS。先按上面的步骤设好密码，再开启。

1. 在 Cloudflare 控制台的 Networking > Tunnels 新建一个 tunnel，复制安装命令里的 token。
2. 在这个 tunnel 的 Routes 里添加 Published application，选好域名，Service URL 填 `http://app:3000`。
3. 在 `.env` 里填好 `COMPOSE_PROFILES=tunnel` 和 `TUNNEL_TOKEN`，再运行一次 `docker compose up -d`。

### 升级

升级时运行 `docker compose pull && docker compose up -d`，建议先备份数据库和 `.env`。

## 说明

- 部分行情来自 Yahoo、东方财富和蛋卷的非官方接口，可能延迟、出错或失效。
- 数据仅供参考，不构成投资建议。
- 本项目和上面提到的平台没有关联。

## 许可证

[MIT](LICENSE)
