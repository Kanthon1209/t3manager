# 参与开发

用分支记录一个完整改动，描述需求、验收条件及回退方法。提交标题采用英文 Conventional Commits，如 `feat(console): add administrator sessions`。合入前复核差异及自动检查。兼容性变更按语义化版本管理，产品阶段不决定主版本号。

- Go 代码执行 `gofmt -w cmd internal`、`go vet ./...` 和 `go test ./...`。数据库集成测试仅使用可销毁的独立实例，数据库名须为 `t3_manager_test`，测试会清理其中的测试表。
- 在 `apps/frontend` 用 Node.js 22 执行 `npm ci`、`npm run check`、`npm run build`。
- 新增接口时同步 OpenAPI 和测试。执行 `python3 scripts/check.py` 核对路由及版本。发布前更新前端清单、锁文件、契约和变更记录。
- 不提交部署主机信息、真实账号数据、访问凭据或编译产物。生产发布见[运维手册](docs/operations/release.md)。
