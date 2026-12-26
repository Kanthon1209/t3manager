# T3 Manager 开发约定

- 先检查 git status 和目标目录的约定。只提交本次修改，不覆盖用户改动。
- 产品范围以 [产品需求](docs/product/requirements.md) 为准。遵循 [架构边界](docs/architecture/overview.md) 和 [发布流程](docs/operations/release.md)。
- 变更接口时同步契约、调用方和测试。数据库追加迁移并验证空库和增量升级。设备权限变更必须覆盖拒绝和撤销路径。
- 真实凭据、私钥、业务数据、生产配置和构建产物不得进入仓库或日志。测试使用独立环境和虚拟设备。
- 提交采用英文 Conventional Commits。说明验证结果和未覆盖风险。正式发布时维护版本、变更记录与回退说明。
