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
curl -f https://raw.githubusercontent.com/giuem/tickfolio/main/.env.example -o .env
```

按 `.env` 里的说明填好 `POSTGRES_PASSWORD` 和 `CREDENTIALS_KEY`，然后启动：

```bash
docker compose up -d
```

打开 <http://localhost:3000> 设置密码。第一个打开页面的人就能设置，所以默认只监听本机，设好后再对外开放。

升级时运行 `docker compose pull && docker compose up -d`，建议先备份数据库和 `.env`。

## 说明

- 部分行情来自 Yahoo、东方财富和蛋卷的非官方接口，可能延迟、出错或失效。
- 数据仅供参考，不构成投资建议。
- 本项目和上面提到的平台没有关联。

## 许可证

[MIT](LICENSE)
