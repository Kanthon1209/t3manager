# T3 Manager

面向多台电脑的 T3 管理台。首版提供管理员登录、退出、会话过期和设备数量总览。现阶段尚未开放设备接入与远程操作。

| 目录 | 职责 |
| --- | --- |
| cmd/server | 服务入口、迁移和管理员初始化 |
| internal | HTTP 接口、会话认证和数据库迁移 |
| apps/frontend | Next.js 控制台，构建为静态资源 |
| contracts | OpenAPI 契约 |
| deployments | Compose 服务和反向代理模板 |
| scripts | 检查、打包和部署 |

日常检查用 `./task check`，本地完整构建用 `./task full`。兼容升级的 `./task release` 入口及前提见发布手册。

[开发指南](CONTRIBUTING.md) · [发布与回退](docs/operations/release.md) · [产品范围](docs/product/requirements.md) · [架构](docs/architecture/overview.md) · [计划](docs/planning/roadmap.md)
