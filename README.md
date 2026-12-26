# T3 Manager

面向多台电脑的 T3 管理台。在设备总览复制一行安装命令，在目标电脑执行并确认接入。支持 Windows、Apple 芯片 Mac 和 systemd Linux。详见[设备接入](docs/operations/enrollment.md)。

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
