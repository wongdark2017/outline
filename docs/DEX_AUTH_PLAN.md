# Plan B: Admin-Managed Accounts with Dex / 方案 B：由管理员管理账号的 Dex 登录

- Decision: **Plan B**: admins create accounts, there is no public sign-up, and admins do everything from **inside Outline**. **No emails are sent.**
- 决定：采用**方案 B**：账号由管理员创建，不开放公开注册，管理员的所有操作都**在 Outline 内**完成。**不发送任何邮件。**
- Dex version: [dexidp/dex](https://github.com/dexidp/dex) v2.46.1. Dex facts below were checked against its source.
- Dex 版本：v2.46.1。下文关于 Dex 的结论均已对照源码核实。
- Status: design only, nothing implemented yet. / 状态：仅为设计，尚未实现。
- Shared config files are in the **Appendix** at the end. / 共用的配置文件见文末**附录**。

---

## English

### 1. Summary

- **Login:** users sign in through Dex using Outline's **existing OIDC plugin**, with no code change.
- **Accounts:** an admin adds a person in **Settings → Members**. Outline creates the member without sending an invite email, then shows the admin a **one-time setup link** to copy. The admin passes the link to the person through a channel they trust, such as company chat or in person. The person opens it, picks their own password, and Outline creates their Dex login through Dex's admin (gRPC) API.
- **Forgotten passwords:** the person asks an admin, who creates a one-time reset link the same way. There is no self-service reset, because that would need email.
- **Lifecycle:** deleting a member or changing their email in Outline is mirrored in Dex automatically.
- **No email server is needed**, and no one but the user ever knows their password.

### 2. Facts that shape the design

| Fact | Consequence |
|---|---|
| Dex is a full OIDC provider (discovery, `id_token`, PKCE S256). | Login only needs `OIDC_ISSUER_URL` in Outline. |
| Dex has no sign-up, invite or password-reset pages. | Outline provides the "set password" page. |
| Dex's gRPC API has `CreatePassword`, `UpdatePassword`, `DeletePassword` and `ListPasswords`, and only accepts **bcrypt hashes**. | Outline hashes the password, then calls the API. Plain-text passwords are never sent to Dex. |
| In Dex a local account is keyed by **email**. `UpdatePassword` can change the hash and username, **not** the email. | An email change means delete the old login and create a new one (section 6). |
| Dex treats local accounts as `email_verified: true`, and the API has no field to change that. | With no email check, the **admin vouches for the address**. Admins must type emails correctly, because Outline matches people by email. |
| Outline's `users.invite` API already accepts `suppressEmail: true`. | Members are created without any email, and **no change to Outline's core code** is needed for that. |
| Outline already refuses suspended users after they authenticate (`server/middlewares/passport.ts`). | Suspension doesn't need to touch Dex. |
| Outline matches the Dex user to the invited Outline user by email, and only when `email_verified` is true (`server/commands/userProvisioner.ts`). | The invited record becomes the real account on first login. Role and groups set by the admin are kept. |

### 3. User flows

**3.1 Admin adds a person**
1. The admin opens Settings → Members → **Add member** (a new dialog from the plugin) and enters name, email and role.
2. Outline calls `users.invite` with `suppressEmail: true` and creates a single-use setup token.
3. The dialog shows the link, `https://wiki.example.com/dex/setup?token=…`, with a **Copy** button. It is valid for 72 hours, works once, and is **shown only this one time**.
4. The admin sends the link to the person privately, e.g. a direct message in company chat.
5. The person opens it, chooses a password (twice, with a strength check), and submits.
6. Outline checks the token, bcrypt-hashes the password and calls Dex `CreatePassword(email, hash, username = name, user_id = Outline user id)`.
7. Outline redirects to `/auth/oidc`. The person signs in on the Dex page and lands in Outline. Their invite is now accepted.

**3.2 Link expired or lost**: in the member's menu, the admin picks **Create setup link**. A new link is shown and the old one stops working.

**3.3 Forgotten password**
1. The Dex login page says "Forgot your password? Ask your admin" (custom Dex theme, see section 7).
2. The admin picks **Create password reset link** in the member's menu. It looks like 3.1, but is valid for 24 hours and calls Dex `UpdatePassword`.
3. The admin passes the link on as in 3.1.

**3.4 First admin (bootstrap)**: before an admin exists, no one can create links. Create the first admin once with Dex `staticPasswords` (Appendix A, commented example), sign in, then remove the entry and restart Dex.

### 4. Plugin design (`plugins/dex`)

Login stays in `plugins/oidc`. `plugins/dex` only manages accounts and is enabled when `DEX_GRPC_ADDR` is set.

| Part | File (proposed) | Notes |
|---|---|---|
| Env vars | `server/env.ts` | `DEX_GRPC_ADDR`, `DEX_GRPC_CA`, `DEX_GRPC_CERT`, `DEX_GRPC_KEY` (mTLS files), `DEX_PASSWORD_MIN_LENGTH` (default 12), `DEX_SETUP_LINK_TTL` (default 72h), `DEX_RESET_LINK_TTL` (default 24h) |
| gRPC client | `server/DexClient.ts` | `@grpc/grpc-js` + `@grpc/proto-loader`, with Dex's `api/v2/api.proto` vendored (Apache-2.0). Methods: `createPassword`, `updatePassword`, `deletePassword`, `listPasswords` |
| Tokens | `server/utils/setupToken.ts` | JWT `{ type: "dex-setup", userId, purpose: "setup" or "reset" }` signed with the user's `jwtSecret`. A Redis key marks it used, so each link works once. Creating a new link cancels the previous one. |
| API routes | `server/api/dex.ts` | `dex.createLink` (userId, purpose), **admin only**, returns the URL; `dex.setup` (token, password), public, rate-limited (`RateLimiterStrategy.TenPerMinute`); `dex.status` (userIds), admin only, reports whether each member has a Dex login yet |
| Event processor | `server/processors/DexAccountProcessor.ts` | `users.delete`: `DeletePassword`. Email change (`users.update` with a new email): `DeletePassword` on the old email; the member list then shows "needs setup link". |
| Admin UI | `client/` + member menu (`app/scenes/Settings/components/UsersTable.tsx`) | "Add member" dialog showing the link once with a copy button; menu items "Create setup link" / "Create password reset link"; a "Login: set up / pending" column from `dex.status` |
| Setup page | `client/` | `/dex/setup?token=…`: set and confirm password; clear messages for expired or used links ("Ask your admin for a new link") |
| Audit | events | Record `dex.link_created` (who made a link for whom), `dex.password_set` and `dex.password_reset` events. Never log passwords, hashes or link tokens. |
| Tests | next to each file | Token expiry, reuse, wrong purpose; a new link cancels the old one; non-admins can't create links; suspended or deleted users can't use links; gRPC errors become clear messages |

### 5. Outline settings once Dex is live

- **Settings → Security**:
  - **Require invites: ON**, so only members an admin added can get in.
  - **Email sign-in: OFF**, so Dex is the only way in. SMTP is not required.
- **Auto-redirect:** with OIDC as the only method, Outline sends people straight to Dex.
- **Existing members:** they have no Dex login yet. Add a one-time admin action, **Create setup links for all members**. It shows a list of name, email and link, which can be downloaded **once** as CSV. Admins hand out the links individually. Treat that file like a list of passwords and delete it afterwards.

### 6. Edge cases

| Case | Behaviour |
|---|---|
| Member's email changes in Outline | Old Dex login deleted; the admin creates a new setup link for the new address. |
| Member suspended | Dex login is kept; Outline blocks sign-in. Re-activation restores access with the same password. |
| Member deleted | Dex login deleted. |
| Dex gRPC unreachable when setting a password | Show "Try again later"; don't use up the token. |
| Admin typed the wrong email | The person can still set a password, but signs in with the wrong email. Fix it by changing the email in Outline and creating a new setup link. |
| A link reaches the wrong person | They could set the password and get that account. Hence: private channels only, short lifetime, one use, and the audit log shows who made each link. |
| A Dex login exists that Outline doesn't know about | It can sign in to Dex, but "Require invites" makes Outline reject it. |

### 7. Dex setup

- `enablePasswordDB: true`, no connectors. Plan B uses local accounts only.
- gRPC API enabled **with mTLS** (`tlsClientCA`). Outline holds the client certificate.
- **Port 5557 must never be public.** Whoever reaches it can create, change or delete any login. Keep Dex and Outline on a private Docker network.
- **Custom theme** (`frontend.dir`): copy Dex's `web/themes` and `web/templates`. Add the Outline logo, and the line "Forgot your password? Ask your admin" in `password.html`.
- Storage on PostgreSQL in its own `dex` database. Back it up together with Outline's database.
- Optional later: `DEX_SESSIONS_ENABLED=true` for logging out of Dex together with Outline, and TOTP/WebAuthn MFA. Both are **experimental** in Dex.

Full config: Appendix A–C.

### 8. Security checklist

- **A setup or reset link is as sensitive as a password.** Only share it in private, never in group chats, tickets or documents.
- Links work once, expire (72h setup / 24h reset), are cancelled by a newer link, and die when the user is suspended or deleted (`jwtSecret` changes).
- Links are shown to the admin once and never stored by Outline. Only a Redis "used" marker is kept.
- Only admins can create links; every link creation is in the audit log.
- Password: at least 12 characters, rejecting very common passwords; bcrypt cost 12.
- gRPC: mTLS, private network only, certificates rotated yearly.
- Passwords and tokens never appear in logs, events or error reports.
- HTTPS everywhere. The Dex `issuer` must be exactly the same string everywhere.

### 9. Rollout

1. **Local / staging:** add Dex to `docker-compose.yml` (Appendix C), connect Outline's OIDC, and test login with a `staticPasswords` user.
2. **Build `plugins/dex`** (section 4) with tests.
3. **Staging test:** add member, set up, log in, reset link, suspend, delete, email change, expired and reused links.
4. **Production:**
   1. deploy Dex;
   2. deploy Outline with the plugin;
   3. bootstrap the first admin;
   4. create and hand out setup links for all existing members;
   5. once everyone has set up (see the "Login" column), turn email sign-in off and "Require invites" on;
   6. remove the bootstrap `staticPasswords` entry.

Rough effort: Dex setup about 1 day; plugin about 3–5 days including tests and UI; rollout about 1 day.

### 10. Open questions

1. Are 72 hours (setup) and 24 hours (reset) the right link lifetimes?
2. Which channel will admins use to hand out links?
3. Should non-admin roles, e.g. a "people manager", also be allowed to create links?
4. Is MFA needed? It needs Dex's experimental sessions feature.
5. Who owns Dex operations: certificates, backups, upgrades?

---

## 中文

### 1. 概述

- **登录：** 用户通过 Dex 登录，使用 Outline **现有的 OIDC 插件**，无需改代码。
- **账号：** 管理员在 **设置 → 成员** 中添加人员。Outline 创建成员但不发送邀请邮件，然后向管理员显示一个**一次性设置链接**供复制。管理员通过可信渠道（如公司聊天工具私聊或当面）把链接交给本人。本人打开链接、自己设置密码，Outline 再通过 Dex 的管理（gRPC）API 创建其 Dex 登录账号。
- **忘记密码：** 用户联系管理员，由管理员用同样方式生成一次性重置链接。不提供自助重置，因为那需要邮件。
- **生命周期：** 在 Outline 中删除成员或修改其邮箱时，会自动同步到 Dex。
- **不需要邮件服务器**，除用户本人外没有人知道其密码。

### 2. 影响设计的事实

| 事实 | 结论 |
|---|---|
| Dex 是完整的 OIDC 提供方（自动发现、`id_token`、PKCE S256）。 | Outline 登录只需配置 `OIDC_ISSUER_URL`。 |
| Dex 没有注册、邀请和找回密码页面。 | “设置密码”页面由 Outline 提供。 |
| Dex 的 gRPC API 提供 `CreatePassword`、`UpdatePassword`、`DeletePassword`、`ListPasswords`，只接受 **bcrypt 哈希**。 | Outline 先哈希密码再调用 API，明文密码不会发给 Dex。 |
| Dex 本地账号以**邮箱**为主键；`UpdatePassword` 可以改哈希和用户名，**不能**改邮箱。 | 修改邮箱 = 删除旧账号 + 创建新账号（见第 6 节）。 |
| Dex 将本地账号视为 `email_verified: true`，API 也没有可修改该值的字段。 | 由于没有邮件验证，**由管理员为邮箱的正确性担保**。管理员必须准确填写邮箱，因为 Outline 按邮箱匹配用户。 |
| Outline 的 `users.invite` API 已支持 `suppressEmail: true`。 | 创建成员时不发任何邮件，为此**无需修改 Outline 核心代码**。 |
| Outline 在用户认证后已经会拒绝被停用的用户（`server/middlewares/passport.ts`）。 | 停用无需改动 Dex。 |
| Outline 按邮箱把 Dex 用户与被邀请的 Outline 用户对应起来，且只在 `email_verified` 为 true 时匹配（`server/commands/userProvisioner.ts`）。 | 首次登录时，被邀请的记录会成为正式账号；管理员设置的角色和分组得以保留。 |

### 3. 用户流程

**3.1 管理员添加成员**
1. 管理员打开 设置 → 成员 → **添加成员**（插件提供的新对话框），填写姓名、邮箱和角色。
2. Outline 以 `suppressEmail: true` 调用 `users.invite`，并生成一次性设置令牌。
3. 对话框显示链接 `https://wiki.example.com/dex/setup?token=…` 和**复制**按钮。链接 72 小时内有效，只能用一次，并且**只显示这一次**。
4. 管理员私下把链接发给本人，例如在公司聊天工具中私聊。
5. 本人打开链接，设置密码（输入两次，并检查强度）后提交。
6. Outline 校验令牌，用 bcrypt 哈希密码，并调用 Dex `CreatePassword(email, hash, username = 姓名, user_id = Outline 用户 ID)`。
7. Outline 跳转到 `/auth/oidc`，用户在 Dex 页面登录后进入 Outline，邀请随即被接受。

**3.2 链接过期或丢失：** 管理员在该成员菜单中选择**生成设置链接**。新链接会显示出来，旧链接立即失效。

**3.3 忘记密码**
1. Dex 登录页显示“忘记密码？请联系管理员”（自定义 Dex 主题，见第 7 节）。
2. 管理员在成员菜单中选择**生成密码重置链接**。流程与 3.1 相同，但 24 小时内有效，调用的是 Dex `UpdatePassword`。
3. 管理员按 3.1 的方式把链接交给本人。

**3.4 第一个管理员（初始化）：** 在管理员存在之前，没有人能生成链接。用 Dex `staticPasswords` 临时创建第一个管理员（见附录 A 中的注释示例），登录后删除该条目并重启 Dex。

### 4. 插件设计（`plugins/dex`）

登录仍由 `plugins/oidc` 负责。`plugins/dex` 只负责账号管理，配置了 `DEX_GRPC_ADDR` 时启用。

| 部分 | 文件（建议） | 说明 |
|---|---|---|
| 环境变量 | `server/env.ts` | `DEX_GRPC_ADDR`、`DEX_GRPC_CA`、`DEX_GRPC_CERT`、`DEX_GRPC_KEY`（mTLS 文件）、`DEX_PASSWORD_MIN_LENGTH`（默认 12）、`DEX_SETUP_LINK_TTL`（默认 72h）、`DEX_RESET_LINK_TTL`（默认 24h） |
| gRPC 客户端 | `server/DexClient.ts` | `@grpc/grpc-js` + `@grpc/proto-loader`，并内置 Dex 的 `api/v2/api.proto`（Apache-2.0）。方法：`createPassword`、`updatePassword`、`deletePassword`、`listPasswords` |
| 令牌 | `server/utils/setupToken.ts` | JWT `{ type: "dex-setup", userId, purpose: "setup" 或 "reset" }`，用用户的 `jwtSecret` 签名；Redis 中记录已使用，保证每个链接只能用一次；生成新链接会让之前的链接失效 |
| API 路由 | `server/api/dex.ts` | `dex.createLink`（userId、purpose），**仅管理员**，返回链接；`dex.setup`（令牌、密码），公开但限流（`RateLimiterStrategy.TenPerMinute`）；`dex.status`（userIds），仅管理员，返回每位成员是否已有 Dex 账号 |
| 事件处理器 | `server/processors/DexAccountProcessor.ts` | `users.delete`：`DeletePassword`。修改邮箱（`users.update` 且邮箱变化）：删除旧邮箱的 Dex 账号，成员列表随后显示“需要设置链接” |
| 管理界面 | `client/` + 成员菜单（`app/scenes/Settings/components/UsersTable.tsx`） | “添加成员”对话框（链接只显示一次，带复制按钮）；菜单项“生成设置链接” / “生成密码重置链接”；根据 `dex.status` 显示“登录：已设置 / 待设置”列 |
| 设置页面 | `client/` | `/dex/setup?token=…`：设置并确认密码；链接过期或已用时给出清晰提示（“请联系管理员获取新链接”） |
| 审计 | 事件 | 记录 `dex.link_created`（谁为谁生成了链接）、`dex.password_set`、`dex.password_reset`；绝不记录密码、哈希或链接令牌 |
| 测试 | 各文件旁 | 令牌过期、重复使用、用途不符；新链接让旧链接失效；非管理员无法生成链接；停用或已删除的用户无法使用链接；gRPC 错误转换为清晰提示 |

### 5. Dex 上线后的 Outline 设置

- **设置 → 安全**：
  - **需要邀请：开启**，只有管理员添加的成员才能进入。
  - **邮箱登录：关闭**，Dex 成为唯一入口；无需配置 SMTP。
- **自动跳转：** 当 OIDC 是唯一登录方式时，Outline 会直接把用户带到 Dex。
- **已有成员：** 他们还没有 Dex 账号。增加一个一次性管理员操作**为所有成员生成设置链接**，显示“姓名、邮箱、链接”列表，可以**仅一次**下载为 CSV。管理员逐个私下发放链接。该文件等同于密码清单，用完即删。

### 6. 边界情况

| 情况 | 处理方式 |
|---|---|
| 成员在 Outline 中的邮箱被修改 | 删除旧的 Dex 账号；管理员为新邮箱生成新的设置链接 |
| 成员被停用 | 保留 Dex 账号，由 Outline 拒绝登录；重新启用后可用原密码登录 |
| 成员被删除 | 删除 Dex 账号 |
| 设置密码时 Dex gRPC 无法连接 | 提示“请稍后再试”，令牌不作废 |
| 管理员填错邮箱 | 本人仍能设置密码，但会以错误邮箱登录。在 Outline 中改正邮箱并生成新的设置链接即可 |
| 链接被错误的人拿到 | 对方可以设置密码并获得该账号。因此：只用私密渠道、有效期短、只能用一次，审计日志记录每个链接由谁生成 |
| Dex 中存在 Outline 不认识的账号 | 能登录 Dex，但由于“需要邀请”，Outline 会拒绝 |

### 7. Dex 配置要点

- `enablePasswordDB: true`，不配置连接器。方案 B 只使用本地账号。
- 开启 gRPC API 并**使用 mTLS**（`tlsClientCA`），客户端证书由 Outline 持有。
- **5557 端口绝不能暴露到公网。** 能访问它的人可以创建、修改或删除任何账号。Dex 与 Outline 放在私有 Docker 网络中。
- **自定义主题**（`frontend.dir`）：复制 Dex 的 `web/themes` 和 `web/templates`，加上 Outline 的 logo，并在 `password.html` 中加入“忘记密码？请联系管理员”。
- 存储使用 PostgreSQL 的独立 `dex` 数据库，与 Outline 数据库一起备份。
- 以后可选：`DEX_SESSIONS_ENABLED=true`，实现退出 Outline 时同时退出 Dex，以及 TOTP/WebAuthn 多因素认证。两者在 Dex 中都是**实验性**功能。

完整配置见附录 A–C。

### 8. 安全清单

- **设置或重置链接与密码同样敏感。** 只能私下发送，不要发到群聊、工单或文档里。
- 链接只能用一次、会过期（设置 72 小时 / 重置 24 小时），新链接会让旧链接失效；用户被停用或删除后立即失效（`jwtSecret` 会变化）。
- 链接只向管理员显示一次，Outline 不保存链接，只在 Redis 中保留“已使用”标记。
- 只有管理员能生成链接；每次生成都记入审计日志。
- 密码：至少 12 位，拒绝常见弱密码；bcrypt cost 12。
- gRPC：mTLS，只在内网访问，证书每年轮换。
- 密码和令牌绝不出现在日志、事件或错误报告中。
- 全站 HTTPS；Dex 的 `issuer` 在所有地方必须完全一致。

### 9. 上线步骤

1. **本地 / 预发：** 在 `docker-compose.yml` 中加入 Dex（附录 C），接入 Outline 的 OIDC，并用一个 `staticPasswords` 用户测试登录。
2. **开发 `plugins/dex`**（第 4 节）并编写测试。
3. **预发测试：** 添加成员、设置密码、登录、重置链接、停用、删除、修改邮箱、过期和重复使用的链接。
4. **生产：**
   1. 部署 Dex；
   2. 部署带插件的 Outline；
   3. 初始化第一个管理员；
   4. 为所有现有成员生成并发放设置链接；
   5. 所有人完成设置后（查看“登录”列），关闭邮箱登录并开启“需要邀请”；
   6. 删除初始化用的 `staticPasswords` 条目。

工作量估算：Dex 配置约 1 天；插件约 3–5 天（含测试和界面）；上线约 1 天。

### 10. 待确认问题

1. 设置链接 72 小时、重置链接 24 小时是否合适？
2. 管理员用什么渠道发放链接？
3. 是否允许管理员以外的角色（如“人员管理员”）生成链接？
4. 是否需要 MFA？它依赖 Dex 实验性的 sessions 功能。
5. 谁负责 Dex 的运维：证书、备份、升级？

---

## Appendix / 附录

### A. Dex config / Dex 配置 (`dex/config.yaml`)

```yaml
issuer: https://auth.example.com/dex

storage:
  type: postgres
  config:
    host: postgres
    port: 5432
    database: dex
    user: dex
    password: ${DEX_DB_PASSWORD}
    ssl:
      mode: disable

web:
  http: 0.0.0.0:5556

grpc:
  addr: 0.0.0.0:5557                    # private network only / 仅限内网
  tlsCert: /etc/dex/grpc/server.crt
  tlsKey: /etc/dex/grpc/server.key
  tlsClientCA: /etc/dex/grpc/ca.crt     # require client certs (mTLS) / 要求客户端证书

frontend:
  issuer: Company Wiki
  dir: /srv/dex/web                     # custom theme: "Forgot your password? Ask your admin"
  logoURL: theme/logo.png

oauth2:
  skipApprovalScreen: true

enablePasswordDB: true

staticClients:
  - id: outline
    name: Outline
    secret: ${OUTLINE_CLIENT_SECRET}
    redirectURIs:
      - https://wiki.example.com/auth/oidc.callback
    postLogoutRedirectURIs:
      - https://wiki.example.com

# Bootstrap only — remove after the first admin can sign in.
# 仅用于初始化，第一个管理员能登录后删除。
# staticPasswords:
#   - email: admin@company.com
#     hash: "$2a$12$..."        # bcrypt, e.g. htpasswd -bnBC 12 "" 'password' | tr -d ':\n'
#     username: admin
#     userID: 00000000-0000-0000-0000-000000000001
```

### B. Outline `.env`

```ini
# Login (existing OIDC plugin) / 登录（现有 OIDC 插件）
OIDC_CLIENT_ID=outline
OIDC_CLIENT_SECRET=<same as OUTLINE_CLIENT_SECRET / 与其相同>
OIDC_ISSUER_URL=https://auth.example.com/dex
OIDC_DISPLAY_NAME=Company Login
OIDC_SCOPES=openid profile email

# Account management (new plugins/dex) / 账号管理（新插件 plugins/dex）
DEX_GRPC_ADDR=dex:5557
DEX_GRPC_CA=/certs/dex/ca.crt
DEX_GRPC_CERT=/certs/dex/outline.crt
DEX_GRPC_KEY=/certs/dex/outline.key
DEX_PASSWORD_MIN_LENGTH=12
DEX_SETUP_LINK_TTL=72h
DEX_RESET_LINK_TTL=24h
```

If Outline can't reach the public issuer URL from inside Docker, set `OIDC_AUTH_URI` (public), `OIDC_TOKEN_URI` and `OIDC_USERINFO_URI` (internal) by hand instead of `OIDC_ISSUER_URL`.
如果 Outline 在 Docker 内访问不到公网 issuer 地址，就不用 `OIDC_ISSUER_URL`，改为手动设置 `OIDC_AUTH_URI`（公网）、`OIDC_TOKEN_URI` 和 `OIDC_USERINFO_URI`（内网）。

### C. Docker Compose

```yaml
services:
  dex:
    image: ghcr.io/dexidp/dex:v2.46.1
    command: ["dex", "serve", "/etc/dex/config.yaml"]
    volumes:
      - ./dex/config.yaml:/etc/dex/config.yaml:ro
      - ./dex/grpc:/etc/dex/grpc:ro
      - ./dex/web:/srv/dex/web:ro
    environment:
      DEX_DB_PASSWORD: ...
      OUTLINE_CLIENT_SECRET: ...
    networks: [internal]
    # Publish only 5556 through the reverse proxy (https://auth.example.com/dex).
    # Never publish 5557. / 只通过反向代理发布 5556，绝不发布 5557。
    depends_on: [postgres]
```

Create the database first / 先创建数据库：`CREATE DATABASE dex; CREATE USER dex WITH PASSWORD '...'; GRANT ALL ON DATABASE dex TO dex;`
