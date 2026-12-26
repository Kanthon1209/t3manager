# 参与开发

用分支记录一个完整改动，描述需求、验收条件及回退方法。提交标题采用英文 Conventional Commits，如 `feat(console): add administrator sessions`。合入前复核差异及自动检查。兼容性变更按语义化版本管理，产品阶段不决定主版本号。

- Go 代码执行 `gofmt -w cmd internal`、`go vet ./...` 和 `go test ./...`。数据库集成测试仅使用可销毁的独立实例，数据库名须为 `t3_manager_test`，测试会清理其中的测试表。
- 在 Linux 上准备 Git、Go、Python 3、Docker Compose 和 flock。日常运行 `./task check`，按相对 origin/main 的改动及未跟踪文件选检查，也可用 BASE_REF 指定本地基线。无差异时检查全部模块。路由、版本与发布脚本测试始终执行。
- 前端检查使用 Node.js 22 容器，复用工作区的 node_modules、npm 下载缓存和 TypeScript 增量状态。首次安装、依赖内容或 Node 运行时变化时重新安装。仅产品版本变化时沿用依赖。故障排查或需要本地静态产物时使用 `./task full`，强制 npm ci 并构建。生产包只来自完整 CI。
- 纯页面修改无需在本地启动数据库。默认本地 Go 测试不连接业务库，CI 使用独立 PostgreSQL 执行集成测试。
- 新增接口时同步 OpenAPI 和测试。执行 `python3 scripts/check.py` 核对路由及版本。发布前执行 `./task version patch`（或 minor、major）同步清单、锁文件和契约版本，编写变更记录，再运行 `./task check`。
- 不提交部署主机信息、真实账号数据、访问凭据或编译产物。生产发布见[运维手册](docs/operations/release.md)。
