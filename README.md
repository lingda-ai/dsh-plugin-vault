# 机库 Hangar · 空港套件

> **空港套件 · Skyport Agent Ops**
> 本包是套件里的「机库 Hangar」（回滚）。套件给 Agent 工位一套治理组件：账本（成本）· 航油（预算）· 黑匣子（回放）· 塔台（值守）· 链路（审计归集）· 机库（回滚）· 空港（总览）；七件共用同一份价格表、同一套审计口径。
> 单机五件一次装齐（空港/账本/航油/黑匣子/机库）：`dsh plugin --profile web add @lingda-ai/dsh-plugin-skyport-kit`；塔台与链路单独装。
> **能力边界**：单机自足；集中备份需 Hub。
>
> 同套件：[账本](https://github.com/lingda-ai/dsh-plugin-ledger) · [航油](https://github.com/lingda-ai/dsh-plugin-quota) · [黑匣子](https://github.com/lingda-ai/dsh-plugin-replay) · [塔台](https://github.com/lingda-ai/dsh-plugin-tower) · [链路](https://github.com/lingda-ai/dsh-plugin-hublink) · [机库](https://github.com/lingda-ai/dsh-plugin-vault) · [空港](https://github.com/lingda-ai/dsh-plugin-skyport)
>
> *Suite: cost, budget, replay, watch, audit relay, rollback and one overview pane — one price table, one audit trail. Works standalone on one machine; cross-machine aggregation and central policy require the Hub console (via `hublink`).*


本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

This project authorizes DSH Plugin (https://dsh-plugin.org/) to list this repository and display its plugin information.

分类 / Category：开发与运维（`dev`）

> 安装包：`@lingda-ai/dsh-plugin-vault`
> 发版归属：本仓是 npm 上 `@lingda-ai/dsh-plugin-vault` 的归属仓库；日常开发与发版在合仓 [lingda-ai/skyport-kit](https://github.com/lingda-ai/skyport-kit/tree/main/packages/vault) 进行，发版时自动同步到本仓。Issue 与 PR 请提到合仓。
> 国内镜像：[Gitee](https://gitee.com/linzhengtong/dsh-plugin-vault)（访问更快，内容与主干同源）


> **配置快照与回滚**（代号「机库 / Hangar」）：装插件、改 profile 前自动「照相」，改坏了之后一键退回上一版。

`@lingda-ai/dsh-plugin-vault` 给 `~/.dsh` 里**那些改坏了会让你开不了工、但又不含密钥**的配置拍快照，并在需要时把它写回去。

它解决的问题很具体：你在试一个新插件，改 `profiles/<name>/package.json`、加一层 `cordis.patch.yml`，重启，宿主起不来了。报错是一串你看不懂的 bean 名。这时候你需要的不是"重装一遍"，而是"回到三十秒前"。

## 在 DSH Desktop 里长什么样

![机库 · 快照](https://cdn.jsdelivr.net/gh/lingda-ai/dsh-plugin-vault@main/docs/assets/panel.png)

> 真实渲染：54 文件 / 71.1KB 快照，intact，附回滚命令。实测环境：DeepSeek Harness 0.2.3-alpha.3 的 web profile + 本插件 0.1.x，安装步骤、验证结论与踩坑记录见 [dsh-desktop/docs/verified-install.md](https://github.com/lingda-ai/dsh-desktop/blob/main/docs/verified-install.md)。

和它常一起装的是：[空港](https://github.com/lingda-ai/dsh-plugin-skyport)、[账本](https://github.com/lingda-ai/dsh-plugin-ledger)。想一次装齐就直接用元包 [空港套件](https://github.com/lingda-ai/dsh-plugin-skyport-kit)。

## 它备什么

| 会备份 | 说明 |
| --- | --- |
| `profiles/*/package.json` | 装了哪些插件、bundle 顺序 |
| `profiles/*/*.yml` `*.yaml` | 补丁层（含 `cordis.patch.yml`） |
| `settings.json` | 全局设置 |
| `app-patches` | 应用级补丁 |

四类之外一律不碰。展开讲：**不备** `.credentials.yaml`、`*.key/.pem/.p12`、任何名字里带 token / secret / password / credential 的文件、`.env`、`sessions/`、`storages/`、`node_modules/`、`.git/`。

这条边界不是"默认值"，是**硬规则**：即使你写 `include: ['**']`，密钥类文件仍然进不了备份。理由很直接——备份目录是普通文件，把凭据复制进去，等于凭空多造一份泄漏面，而且这份还没人记得删。

## 它不做什么

- **不做增量、不做去重**：一份备份就是一次完整拷贝，几十 KB。可解释 > 省空间。
- **不做云端同步**：备份只在本机 `~/.dsh/ops/vault/`。要异地容灾，自己 `rsync` 那个目录。
- **不从网页触发写操作**：见下面「为什么回滚只在终端」。

## 安装

```bash
# 作为插件装进 profile（重启宿主即生效，不用手改 bundles —— 插件的 cordis.patch.yml 会自动组合）
dsh plugin --profile web add @lingda-ai/dsh-plugin-vault
```

插件入口导出 `apply(ctx)`；装好之后在 DSH 的插件中心就能看到它的面板，卸载不影响宿主里其它插件。

只要 CLI、不要面板也行：

```bash
npx @lingda-ai/dsh-plugin-vault create
```

想直接用短命令 `dsh-vault`，全局装一份：`npm i -g @lingda-ai/dsh-plugin-vault`。

> 前提：profile 里已有宿主壳（`@deepseek-ai/dsh-base` + `dsh-acp-app` 或 `dsh-web-app`）。空白 profile 先装壳，否则插件没有可挂载的位置。

## 四道使用动作

```bash
# 装插件前拍一张（之后每次装前跑一次就够）
npx @lingda-ai/dsh-plugin-vault create --note "装 X 之前"

# 出事了：先看有哪些
npx @lingda-ai/dsh-plugin-vault list

# 校验某份是否完整、当前配置有没有被改过
npx @lingda-ai/dsh-plugin-vault verify 20261129-2230

# 到底差在哪：已改 / 缺失 / 新增
npx @lingda-ai/dsh-plugin-vault diff 20261129-2230

# 退回
npx @lingda-ai/dsh-plugin-vault restore 20261129-2230
```

`restore` 支持 `--dry-run`（只列出将恢复哪些文件，不动盘），也支持 `--no-pre-backup`（默认关闭：回滚前**自动**把当前状态再备一份，所以点错了还能退回来）。

## 三个设计取舍

**1. 为什么回滚只在终端，不做「网页一键」**

回滚是这套插件里唯一会覆盖用户文件的动作。终端里执行一次，`shell` 历史里留下时间与命令；网页上的一个按钮什么都不留，而它造成的结果是一样的。把唯一的破坏性动作放在需要主动敲命令的地方，是对"好用"和"安全"之间最省事的取舍——真需要面板一键，那个场景应该是「云上多租户托管」，那时才该引入确认令牌与同源校验。

**2. 为什么回滚前要自动备份**

因为用户会点错。人会点错，所以"退回"本身必须是可逆的。`restore` 先给当前状态拍一张（`pre: true`），再写回目标——最坏情况是多一次回滚。

**3. 为什么校验是逐文件 sha256，而不是"文件数对不对"**

"文件数对不对"在配置场景里几乎必然通过（改的是内容，不是增删）。真实故障长这样：某个 `package.json` 被编辑器写成了半截 JSON，或者你把一份旧文件 `cp` 回来盖掉了新的。这两种都不改文件数，只改哈希。

## 与空港其它四件的关系

- **塔台**管指挥，**账本**管结算，**黑匣子**管记录，**航油**管续航，机库管**检修**。
- 机库不读会话、不读金额、不读模型配置的内容——它只按字节搬运文件。这意味着它**不能**告诉你"这次回滚会让成本变多少"，那是航油的活。
- 与黑匣子的唯一交集是落盘风格：都是 `~/.dsh/ops/<模块>/`、都是 `tmp + rename` 原子写。这不是巧合，是同一套规矩。

## 面板

右侧栏出现「机库」tab，内容只读：

- 最近一份备份的 id、时间、文件数、体积、完整性校验结果；
- 当前配置与这份备份的差异（已改 / 缺失 / 新增，各列前几项）；
- 最近 6 份备份，点一下切换对比对象；
- 要回滚时该敲的那一行命令，直接给你复制。

面板**不会**替你执行回滚。它只负责让你看清"现在处于什么状态、退回去会发生什么"。

## 权限与兼容

- 需要 Node ≥ 22.6（用了 `node:test` 与 ESM 原生能力）。
- 零运行时依赖；不发起任何外部网络请求。
- 读权限：`DSH_HOME`（默认 `~`）下的配置类文件；写权限：`~/.dsh/ops/vault/` 与 `restore` 时的目标配置文件。
- 仅在用户显式执行 `dsh-vault restore`（或 `npx @lingda-ai/dsh-plugin-vault restore`） 时写配置；插件加载本身**从不写任何文件**。
- Web 端只暴露 `GET /dsh-vault/api`（`list` / `verify` / `diff` / `manifest`），列表返回里不含文件内容，只有路径、字节数与哈希。

## 落盘结构

```
~/.dsh/ops/vault/
  20261129-2230/
    manifest.json          # { v, id, createdAt, home, items[{path,bytes,sha256,mtimeMs}], skipped, totals }
    files/
      settings.json
      profiles/acp/package.json
      profiles/acp/cordis.yml
  20261129-2245/           # restore 前自动生成的那一份
```

默认保留最近 10 份，超出按时间删最旧的（`--keep` 可改）。`manifest.json` 里记的是**相对路径**；`restore` 会拒绝任何含 `..`、绝对路径、反斜杠的条目——防止 manifest 被改坏之后越界写文件。

## 测试

```bash
npm test          # 31 项：备份范围、密钥排除、备份/校验/对比/回滚、HTTP 只读、CLI 全链路、客户端门禁
npm run check     # 收录前自检（市场条款逐条断言）
```

其中三组断言值得单独说：

- **密钥永不入选**：即使 `include: ['**']`，`.credentials.yaml` / `*token*` / `*.key` / `.env` 仍然被挡住。
- **篡改拒回滚**：把备份里的一个文件改掉，`restore` 必须拒绝、且**一个文件都不写**。
- **回滚可逆**：`restore` 之后，必须能用它自动生成的 pre-backup 再退回去。

## 装不上？进群

- 微信搜一搜公众号 **「林正深研」**（ID `linzhengview`），关注后回复 **「群」** 拿入群方式（公众号码是静态码，不会过期）
- 用法问题请开 [Discussions](https://github.com/lingda-ai/dsh-desktop/discussions)，答案能被搜到，不用在群里反复问

## 许可

Apache-2.0 © LingDaAi
