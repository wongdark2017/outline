# Outline 功能开发指南：Dex 登录与管理员开通账号

本指南参照《Outline 功能开发指南：TikZ 图表》的格式编写，从头到尾实现一个完整功能：**用 Dex 作为唯一登录入口，账号由管理员在 Outline 内开通，全程不发送任何邮件**。代码、文件路径、命令和标识符保留英文原文。代码以仓库提交 `4169e8256`（2026 年 10 月 21 日）为准；Dex 以 v2.46.1（2026 年 10 月 21 日发布）为准，文中关于 Dex 的结论均已对照其源码核实。

方案背景见 `docs/DEX_AUTH_PLAN.md`（方案 B）。

---

## 一个功能如何贯穿 Outline

登录本身**不需要写代码**：Dex 是完整的 OpenID Connect 提供方，Outline 现有的 `plugins/oidc` 通过 `OIDC_ISSUER_URL` 自动发现接口、自动启用 PKCE。我们要写的是**账号管理**：Dex 没有注册、邀请、找回密码页面，这些由一个新插件 `plugins/dex` 在 Outline 内完成，并通过 Dex 的 gRPC 管理 API 写入 Dex。

功能按「基础设施 → 服务端 → 前端 → 迁移」的顺序构建：

0. **本地 Dex（`dev/dex/`、`docker-compose.yml`）** —— Dex 容器、mTLS 证书、开发配置、依赖。
1. **登录接入（`.env.development`）** —— 只改配置，让 Outline 通过 Dex 登录。
2. **插件骨架（`plugins/dex/`）** —— `plugin.json`、环境变量、注册入口。
3. **Dex gRPC 客户端（`plugins/dex/server/DexClient.ts`）** —— 封装 `CreatePassword` 等四个调用。
4. **一次性链接令牌（`plugins/dex/server/utils/linkToken.ts`）** —— 签发、校验、使用、作废。
5. **密码规则与哈希（`plugins/dex/server/utils/password.ts`）** —— 长度、弱密码、bcrypt。
6. **API 路由（`plugins/dex/server/api/`）** —— `dex.addMember`、`dex.createLink`、`dex.setup`、`dex.createPendingLinks`。
7. **初始化脚本（`plugins/dex/server/scripts/bootstrapAdmin.ts`）** —— 创建第一个管理员的 Dex 账号，第一次真正登录。
8. **事件处理器（`plugins/dex/server/processors/`）** —— 删除、停用成员时同步到 Dex。
9. **管理界面** —— 「添加成员」对话框、成员菜单中的「生成设置链接」「生成密码重置链接」。
10. **设置密码页面** —— `/dex/setup`，本人在这里设置密码。
11. **Dex 登录页主题** —— 「忘记密码？请联系管理员」。
12. **迁移现有成员** —— 「设置 → Dex」页面，批量生成链接。
13. **测试与代码放在一起。**

以下各节的编号与这里一一对应。

### 行为

- 管理员在「设置 → 成员」点「添加成员」（原来的「邀请成员」按钮），在对话框中填写邮箱、姓名、角色，点「添加」。
- 对话框随即显示一个**一次性设置链接**和「复制」按钮。链接只显示这一次，72 小时内有效，只能使用一次。管理员通过私聊等可信渠道把链接交给本人。
- 本人打开链接，输入两次新密码，点「设置密码」。页面自动跳到 Dex 登录页，登录后进入 Outline，成员列表中的「已邀请」标记消失。
- 忘记密码：Dex 登录页提示「请联系管理员」。管理员在该成员菜单中点「生成密码重置链接」，流程同上，24 小时有效。
- 再次生成链接时，之前的链接立即失效。
- 删除成员时，其 Dex 账号被删除；停用成员时，其未使用的链接失效，Outline 拒绝其登录。
- 不发送任何邮件，也不需要配置 SMTP。

### 你将新建或修改的文件

| 层 | 新建文件 | 修改的文件 |
|---|---|---|
| 本地 Dex | `dev/dex/config.yaml`、`dev/dex/web/**`（从 Dex 复制）、`dev/dex/grpc/*`（本地生成，不提交） | `docker-compose.yml`、`.gitignore` |
| 依赖与构建 | — | `package.json`、`build.js`、`vite.config.ts` |
| 环境变量 | `plugins/dex/server/env.ts` | `.env.sample`、`.env.development` |
| 插件入口 | `plugins/dex/plugin.json`、`plugins/dex/server/index.ts` | — |
| gRPC | `plugins/dex/server/proto/api.proto`（从 Dex 复制）、`plugins/dex/server/DexClient.ts` | — |
| 令牌与密码 | `plugins/dex/server/utils/{linkToken,password}.ts` | — |
| API | `plugins/dex/server/api/{dex,schema}.ts`、`plugins/dex/server/middlewares/dexEnabled.ts` | — |
| 事件 | `plugins/dex/server/processors/DexAccountProcessor.ts` | — |
| 脚本 | `plugins/dex/server/scripts/bootstrapAdmin.ts` | — |
| 前端 | `plugins/dex/client/{index,AddMemberDialog,CreateLinkDialog,LinkResult,SetupPassword,Settings}.tsx`、`plugins/dex/client/types.ts` | `app/actions/definitions/users.tsx`、`app/hooks/useUserMenuActions.tsx`、`app/routes/index.tsx` |
| 翻译 | — | `shared/i18n/locales/en_US/translation.json`（自动提取） |
| 测试 | `plugins/dex/server/utils/{linkToken,password}.test.ts`、`plugins/dex/server/api/dex.test.ts`、`plugins/dex/server/processors/DexAccountProcessor.test.ts` | — |

### 确定功能放在哪里

这是一个插件，但它有一部分必须改核心代码：前端插件钩子（`app/utils/PluginManager.ts`）只有 `Settings`、`Imports`、`Icon` 三种，无法注入成员菜单项和公开页面路由。开始前对照这几个现有实现：

| 我们需要的 | 仓库中的蓝本 | 参考什么 |
|---|---|---|
| 插件里的 API + 事件处理器 | `plugins/passkeys/server/` | `Hook.API`、`Hook.Processor` 的注册；`api/schema.ts` 的 zod 写法；`api/*.test.ts` 的 `getTestServer()` |
| 一次性令牌 | `server/utils/jwt.ts` 的 `getUserForEmailSigninToken()` | 用用户的 `jwtSecret` 签名，用 Redis 保证只能使用一次 |
| 只有管理员能调用的路由 | `server/routes/api/oauthClients/oauthClients.ts` | `auth({ role: UserRole.Admin })` |
| 不发邮件地创建成员 | `server/commands/userInviter.ts` | `suppressEmail: true` |
| 成员菜单项 | `app/actions/definitions/users.tsx` 的 `resendInvite`、`changeUserName` | `createAction` / `dialogActionFactory` |
| 未登录可访问的页面 | `app/scenes/Login/OAuthAuthorize.tsx` | `Background` + `Centered` 布局，路由在 `app/routes/index.tsx` 的 `<Authenticated>` 之外 |
| 删除成员后的清理 | `server/queues/processors/UserDeletedProcessor.ts` | 监听 `users.delete` |

**在哪里执行：**

- **在 Outline 服务端：** bcrypt 哈希、调用 Dex gRPC、签发和校验令牌。密码明文只在一次 HTTPS 请求里出现，不落盘、不进日志。
- **在 Dex：** 存储账号（bcrypt 哈希），提供登录页，签发 OIDC 令牌。
- **在浏览器：** 管理员复制链接；本人在 `/dex/setup` 输入密码。

> 这个功能让 Outline 持有 Dex 的管理权限（能创建、修改、删除任何 Dex 账号），并改动了核心的成员菜单。如果要提交到上游，先在 GitHub issue 中和维护者确认；只在自己的 fork 中使用则不受影响。

---

## 第 0 步 —— 准备分支、依赖与本地 Dex

先开一个干净的分支：

```bash
git switch -c feat/dex-accounts
yarn add @grpc/grpc-js@^1.14.6 @grpc/proto-loader@^0.8.1 bcryptjs@^3.0.3
```

`bcryptjs` 是纯 JavaScript 实现，不需要编译原生模块，Docker 镜像和 Apple Silicon 上都能直接用；它自带类型定义。

### 0.1 复制 Dex 的 gRPC 定义与登录页模板

Dex 的 `api/v2/api.proto` 没有任何 `import`，可以原样复制。登录页模板在仓库的 `web/` 目录中，第 11 步要改它：

```bash
git clone --depth 1 --branch v2.46.1 https://github.com/dexidp/dex /tmp/dex
mkdir -p plugins/dex/server/proto dev/dex
cp /tmp/dex/api/v2/api.proto plugins/dex/server/proto/api.proto
cp -R /tmp/dex/web dev/dex/web
```

Dex 使用 Apache-2.0 许可证。在 `plugins/dex/server/proto/api.proto` 顶部加一行注释注明来源：

```proto
// Copied from https://github.com/dexidp/dex/blob/v2.46.1/api/v2/api.proto (Apache-2.0).
```

### 0.2 生成 gRPC 的 mTLS 证书

gRPC 管理 API 能创建任何账号，**必须要求客户端证书**。本地开发用 openssl 生成一套：一个 CA、一张给 Dex 的服务端证书、一张给 Outline 的客户端证书。

```bash
mkdir -p dev/dex/grpc && cd dev/dex/grpc

# CA
openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -subj "/CN=dex-grpc-ca" -keyout ca.key -out ca.crt

# Dex 服务端证书：SAN 必须包含 Outline 连接时使用的主机名
openssl req -newkey rsa:2048 -nodes -subj "/CN=dex" \
  -keyout server.key -out server.csr
printf "subjectAltName=DNS:dex,DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n" > server.ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days 825 -extfile server.ext -out server.crt

# Outline 客户端证书
openssl req -newkey rsa:2048 -nodes -subj "/CN=outline" \
  -keyout outline.key -out outline.csr
printf "extendedKeyUsage=clientAuth\n" > client.ext
openssl x509 -req -in outline.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days 825 -extfile client.ext -out outline.crt

# Dex 容器以 uid 1001 运行，需要能读取私钥（仅限本地开发）
chmod 644 *.key
cd -
```

证书和私钥不能提交。在 `.gitignore` 末尾加：

```gitignore
# Local Dex gRPC certificates
dev/dex/grpc/
```

### 0.3 Dex 开发配置

新建 `dev/dex/config.yaml`：

```yaml
# Local development only. Production config: docs/DEX_AUTH_PLAN.md, Appendix A.
issuer: http://localhost:5556/dex

storage:
  type: sqlite3
  config:
    file: /var/dex/dex.db

web:
  http: 0.0.0.0:5556

grpc:
  addr: 0.0.0.0:5557
  tlsCert: /etc/dex/grpc/server.crt
  tlsKey: /etc/dex/grpc/server.key
  tlsClientCA: /etc/dex/grpc/ca.crt

frontend:
  issuer: Outline
  dir: /srv/dex/web

oauth2:
  skipApprovalScreen: true

enablePasswordDB: true

staticClients:
  - id: outline
    name: Outline
    secret: outline-dev-secret
    redirectURIs:
      - https://local.outline.dev:3000/auth/oidc.callback
    postLogoutRedirectURIs:
      - https://local.outline.dev:3000
```

**不要使用 `staticPasswords`。** Dex 把静态密码视为只读：同一邮箱的 `CreatePassword`、`UpdatePassword`、`DeletePassword` 都会失败（`storage/static.go`：`static passwords: read-only cannot …`），`ListPasswords` 也会隐藏数据库中的同名账号。第一个管理员改用第 12 步的脚本创建。

### 0.4 Docker Compose

在 `docker-compose.yml` 的 `services:` 下加入 Dex，并在文件末尾声明数据卷：

```yaml
  dex:
    image: ghcr.io/dexidp/dex:v2.46.1
    command: ["dex", "serve", "/etc/dex/config.yaml"]
    ports:
      - "127.0.0.1:5556:5556"
      - "127.0.0.1:5557:5557"
    volumes:
      - ./dev/dex/config.yaml:/etc/dex/config.yaml:ro
      - ./dev/dex/grpc:/etc/dex/grpc:ro
      - ./dev/dex/web:/srv/dex/web:ro
      - dex-data:/var/dex

volumes:
  dex-data:
```

镜像是多架构的；它以 `dex` 用户（uid 1001）运行，`/var/dex` 已属于该用户，命名卷会继承这个权限。

启动并验证：

```bash
docker compose up -d dex
curl -s http://localhost:5556/dex/.well-known/openid-configuration | head -c 300
```

应能看到 `"issuer":"http://localhost:5556/dex"` 和 `"code_challenge_methods_supported":["S256","plain"]`。

再用 [grpcurl](https://github.com/fullstorydev/grpcurl)（`brew install grpcurl`）确认 gRPC 和 mTLS 正常，此时应返回 `{}`（还没有账号）：

```bash
grpcurl -cacert dev/dex/grpc/ca.crt -cert dev/dex/grpc/outline.crt \
  -key dev/dex/grpc/outline.key -import-path plugins/dex/server/proto \
  -proto api.proto localhost:5557 api.Dex/ListPasswords
```

不带 `-cert`/`-key` 再运行一次，应该失败（Dex 拒绝没有客户端证书的连接）。

### 容易出错的地方

- **SAN 不匹配。** Outline 用 `localhost:5557` 连接，证书 SAN 里就必须有 `DNS:localhost`；生产环境用 `dex:5557` 就必须有 `DNS:dex`。否则报 `Hostname/IP does not match certificate's altnames`。
- **5557 端口只绑定 `127.0.0.1`。** 生产环境中它绝不能出现在反向代理或公网上。
- **issuer 一字不差。** `http://localhost:5556/dex` 和 `http://127.0.0.1:5556/dex` 是两个不同的 issuer，Outline 校验 `id_token` 时会失败。

---

## 第 1 步 —— 只改配置接入登录

这一步不写代码。在 `.env.development`（或你的 `.env.local`）中加入：

```ini
OIDC_CLIENT_ID=outline
OIDC_CLIENT_SECRET=outline-dev-secret
OIDC_ISSUER_URL=http://localhost:5556/dex
OIDC_DISPLAY_NAME=Dex
OIDC_SCOPES=openid profile email
```

`plugins/oidc/server/auth/oidc.ts` 在启动时请求 `/.well-known/openid-configuration`，自动得到授权、token、userinfo 和登出地址，并因为 Dex 声明了 `S256` 而启用 PKCE。`fetchOIDCConfiguration()` 传了 `allowPrivateIPAddress: true`，所以开发时访问 `localhost` 不会被 SSRF 保护拦截。

此时还没有任何 Dex 账号，登录会显示「Invalid Email Address and password」。这是正常的，第 7 步之后才能真正登录。

在 `.env.sample` 的「Generic OIDC provider」一节之后，加入下一步要用的变量说明：

```ini
# Dex account management (plugins/dex). Admins create members inside Outline
# and hand out one-time setup links; no email is sent. Requires Dex's gRPC API
# with mutual TLS. Never expose the gRPC port publicly.
DEX_GRPC_ADDR=
DEX_GRPC_CA=
DEX_GRPC_CERT=
DEX_GRPC_KEY=
DEX_PASSWORD_MIN_LENGTH=12
DEX_SETUP_LINK_TTL_HOURS=72
DEX_RESET_LINK_TTL_HOURS=24
```

并在 `.env.development` 中填好本地值：

```ini
DEX_GRPC_ADDR=localhost:5557
DEX_GRPC_CA=./dev/dex/grpc/ca.crt
DEX_GRPC_CERT=./dev/dex/grpc/outline.crt
DEX_GRPC_KEY=./dev/dex/grpc/outline.key
```

---

## 第 2 步 —— 插件骨架与环境变量

### `plugins/dex/plugin.json`

```json
{
  "id": "dex",
  "name": "Dex",
  "priority": 10,
  "description": "Lets admins create Dex password logins for members, without email."
}
```

### `plugins/dex/server/env.ts`

```ts
import { IsInt, IsOptional, Max, Min } from "class-validator";
import { Environment } from "@server/env";
import { Public } from "@server/utils/decorators/Public";
import environment from "@server/utils/environment";
import { CannotUseWithout } from "@server/utils/validators";

class DexPluginEnvironment extends Environment {
  /**
   * The address of Dex's gRPC API, eg "dex:5557". Setting it, together with
   * the three certificate paths, enables the plugin.
   */
  @IsOptional()
  @CannotUseWithout("DEX_GRPC_CA")
  @CannotUseWithout("DEX_GRPC_CERT")
  @CannotUseWithout("DEX_GRPC_KEY")
  public DEX_GRPC_ADDR = this.toOptionalString(environment.DEX_GRPC_ADDR);

  /**
   * Path to the CA certificate that signed Dex's gRPC server certificate.
   */
  @IsOptional()
  @CannotUseWithout("DEX_GRPC_ADDR")
  public DEX_GRPC_CA = this.toOptionalString(environment.DEX_GRPC_CA);

  /**
   * Path to Outline's client certificate for mutual TLS.
   */
  @IsOptional()
  @CannotUseWithout("DEX_GRPC_ADDR")
  public DEX_GRPC_CERT = this.toOptionalString(environment.DEX_GRPC_CERT);

  /**
   * Path to the private key of Outline's client certificate.
   */
  @IsOptional()
  @CannotUseWithout("DEX_GRPC_ADDR")
  public DEX_GRPC_KEY = this.toOptionalString(environment.DEX_GRPC_KEY);

  /**
   * The minimum length of a password chosen on the setup page.
   */
  @IsInt()
  @Min(8)
  @Max(64)
  public DEX_PASSWORD_MIN_LENGTH =
    this.toOptionalNumber(environment.DEX_PASSWORD_MIN_LENGTH) ?? 12;

  /**
   * How long a link for a new member stays valid, in hours.
   */
  @IsInt()
  @Min(1)
  @Max(720)
  public DEX_SETUP_LINK_TTL_HOURS =
    this.toOptionalNumber(environment.DEX_SETUP_LINK_TTL_HOURS) ?? 72;

  /**
   * How long a password reset link stays valid, in hours.
   */
  @IsInt()
  @Min(1)
  @Max(720)
  public DEX_RESET_LINK_TTL_HOURS =
    this.toOptionalNumber(environment.DEX_RESET_LINK_TTL_HOURS) ?? 24;

  /**
   * Whether account management through Dex is enabled. Exposed to the client
   * so it can replace the invite dialog.
   */
  @Public
  public DEX_ENABLED = !!this.DEX_GRPC_ADDR;
}

export default new DexPluginEnvironment();
```

`@Public` 让这个值出现在前端的 `env` 中（`app/env.ts` 从 `window.env` 读取），与 `plugins/oidc/server/env.ts` 中的 `OIDC_DISABLE_REDIRECT` 同理。

### `plugins/dex/server/index.ts`

```ts
import { PluginManager, Hook } from "@server/utils/PluginManager";
import config from "../plugin.json";
import api from "./api/dex";
import { DexAccountProcessor } from "./processors/DexAccountProcessor";

PluginManager.add([
  {
    ...config,
    type: Hook.API,
    value: api,
  },
  {
    type: Hook.Processor,
    value: DexAccountProcessor,
  },
]);
```

### 设计说明

- **始终注册，在运行时判断是否启用。** 与 `plugins/passkeys` 相同，路由和处理器总是注册；未配置 Dex 时，路由返回「Dex is not configured」（第 6 步的 `dexEnabled()`），处理器直接返回。这样测试只需在 `beforeEach` 中把 `env.DEX_ENABLED` 设为 `true`，不必在导入前改环境变量。
- **不注册 `Hook.AuthProvider`。** 登录完全交给 `plugins/oidc`。这个插件只管账号，所以 `AuthenticationProvider` 表里看到的仍是 `oidc`。

---

## 第 3 步 —— Dex gRPC 客户端

### 构建时复制 `.proto`

`build.js` 只用 swc 编译 `.ts`，不会复制 `.proto`。在「Copy static files」的 `Promise.all([...])` 中加一项：

```js
    execAsync(
      "mkdir -p ./build/plugins/dex/server/proto && cp ./plugins/dex/server/proto/*.proto ./build/plugins/dex/server/proto/"
    ),
```

开发（`yarn dev:backend`）和生产（`yarn build`）都从 `build/` 运行，都需要这一步；测试直接运行 `.ts`，`__dirname` 指向源码目录，不受影响。

### `plugins/dex/server/DexClient.ts`

```ts
import { readFileSync } from "node:fs";
import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { InternalError } from "@server/errors";
import Logger from "@server/logging/Logger";
import env from "./env";

/** A local Dex login, as returned by the gRPC API. */
export interface DexPassword {
  email: string;
  username: string;
  userId: string;
}

type Callback<T> = (err: grpc.ServiceError | null, res?: T) => void;

type Unary<Req, Res> = (
  req: Req,
  options: grpc.CallOptions,
  callback: Callback<Res>
) => grpc.ClientUnaryCall;

/** The subset of Dex's gRPC service that this plugin uses. */
interface DexService extends grpc.Client {
  CreatePassword: Unary<
    {
      password: {
        email: string;
        hash: Buffer;
        username: string;
        userId: string;
      };
    },
    { alreadyExists: boolean }
  >;
  UpdatePassword: Unary<
    { email: string; newHash: Buffer },
    { notFound: boolean }
  >;
  DeletePassword: Unary<{ email: string }, { notFound: boolean }>;
  ListPasswords: Unary<Record<string, never>, { passwords: DexPassword[] }>;
}

interface DexPackage {
  api: {
    Dex: new (
      address: string,
      credentials: grpc.ChannelCredentials
    ) => DexService;
  };
}

const PROTO_PATH = path.join(__dirname, "proto", "api.proto");

/** Calls taking longer than this fail, so a request never hangs on Dex. */
const TIMEOUT_MS = 5000;

/**
 * A client for Dex's gRPC admin API, used to manage local password logins.
 * The connection is created on first use and requires mutual TLS.
 */
class DexClient {
  /**
   * Creates a login. Returns "exists" when a login with this email exists.
   *
   * @param login - the login to create.
   * @param hash - the bcrypt hash of the password.
   * @returns whether the login was created or already existed.
   */
  public async createPassword(
    login: DexPassword,
    hash: string
  ): Promise<"created" | "exists"> {
    const service = this.service;
    const res = await this.call(service.CreatePassword.bind(service), {
      password: {
        email: login.email,
        hash: Buffer.from(hash),
        username: login.username,
        userId: login.userId,
      },
    });
    return res.alreadyExists ? "exists" : "created";
  }

  /**
   * Replaces the password of an existing login.
   *
   * @param email - the email of the login.
   * @param hash - the bcrypt hash of the new password.
   * @returns false if no login has this email.
   */
  public async updatePassword(email: string, hash: string): Promise<boolean> {
    const service = this.service;
    const res = await this.call(service.UpdatePassword.bind(service), {
      email,
      newHash: Buffer.from(hash),
    });
    return !res.notFound;
  }

  /**
   * Deletes a login.
   *
   * @param email - the email of the login.
   * @returns false if no login has this email.
   */
  public async deletePassword(email: string): Promise<boolean> {
    const service = this.service;
    const res = await this.call(service.DeletePassword.bind(service), {
      email,
    });
    return !res.notFound;
  }

  /**
   * Lists all logins.
   *
   * @returns every local login stored in Dex.
   */
  public async listPasswords(): Promise<DexPassword[]> {
    const service = this.service;
    const res = await this.call(service.ListPasswords.bind(service), {});
    return res.passwords;
  }

  /**
   * Finds the login created for an Outline user.
   *
   * @param userId - the Outline user id, stored as the Dex user_id.
   * @returns the login, or undefined.
   */
  public async findByUserId(userId: string): Promise<DexPassword | undefined> {
    const logins = await this.listPasswords();
    return logins.find((login) => login.userId === userId);
  }

  private client?: DexService;

  private get service(): DexService {
    if (this.client) {
      return this.client;
    }
    if (
      !env.DEX_GRPC_ADDR ||
      !env.DEX_GRPC_CA ||
      !env.DEX_GRPC_CERT ||
      !env.DEX_GRPC_KEY
    ) {
      throw InternalError("Dex gRPC API is not configured");
    }

    const definition = protoLoader.loadSync(PROTO_PATH, {
      keepCase: false,
      defaults: true,
    });

    // The package shape comes from api.proto at runtime, so it cannot be
    // inferred; DexService above mirrors the methods that are used.
    const pkg = grpc.loadPackageDefinition(definition) as unknown as DexPackage;

    this.client = new pkg.api.Dex(
      env.DEX_GRPC_ADDR,
      grpc.credentials.createSsl(
        readFileSync(env.DEX_GRPC_CA),
        readFileSync(env.DEX_GRPC_KEY),
        readFileSync(env.DEX_GRPC_CERT)
      )
    );
    return this.client;
  }

  private call<Req, Res>(method: Unary<Req, Res>, req: Req): Promise<Res> {
    return new Promise((resolve, reject) => {
      method(req, { deadline: Date.now() + TIMEOUT_MS }, (err, res) => {
        if (err || !res) {
          Logger.error("Dex gRPC call failed", err ?? new Error("No response"));
          reject(InternalError("The login service is unavailable"));
          return;
        }
        resolve(res);
      });
    });
  }
}

export default new DexClient();
```

### 设计说明

- **`keepCase: false`。** proto 中的 `user_id`、`already_exists`、`new_hash`、`not_found` 会变成 `userId`、`alreadyExists`、`newHash`、`notFound`；`defaults: true` 让未设置的 `bool` 字段为 `false` 而不是 `undefined`。方法名保持 proto 原名（`CreatePassword`）。
- **哈希按字节发送。** proto 中 `hash` 是 `bytes`，Dex 保存的是 bcrypt 哈希**字符串本身的字节**（`$2b$12$...`），登录时用 `bcrypt.CompareHashAndPassword` 比对，所以是 `Buffer.from(hash)`，不是解码后的二进制。
- **只有一处类型断言。** `loadPackageDefinition()` 的结果在运行时由 proto 决定，TypeScript 无法推断；`DexService` 手写了用到的四个方法。若想完全去掉断言，可以改用 `@grpc/proto-loader` 自带的 `proto-loader-gen-types` 生成类型，代价是多一组生成文件。
- **超时。** gRPC 默认没有 deadline，Dex 不可达时请求会一直挂起；5 秒后失败，API 返回 500，用户可以重试。
- **错误信息不外泄。** gRPC 错误可能包含内部地址，只写进日志；返回给前端的是统一的「The login service is unavailable」。

### 容易出错的地方

- **`createSsl` 的参数顺序是 CA、私钥、证书**，不是 CA、证书、私钥。顺序错了 TLS 握手会失败，调用报 `14 UNAVAILABLE`。
- **Dex 要求 bcrypt cost 在 10 到 16 之间**（`server/passwords/passwords.go` 的 `CheckCost`），否则 `CreatePassword` 返回 `given hash cost = 4 does not meet minimum cost requirement = 10`。测试里也不能为了速度把 cost 调到 4。
- **`user_id` 不能为空。** `CreatePassword` 在 `UserId == ""` 时直接报错 `no user ID supplied`。

---

## 第 4 步 —— 一次性链接令牌

链接的格式是 `https://<Outline>/dex/setup#token=<JWT>`。要求：

1. 只能使用一次；
2. 会过期（设置 72 小时 / 重置 24 小时）；
3. 为同一成员生成新链接后，旧链接立即失效；
4. 成员被停用或删除后失效；
5. 不能伪造。

做法与 `server/utils/jwt.ts` 中的 `getUserForEmailSigninToken()` 一致：JWT 用**该用户的 `jwtSecret`** 签名（第 5 条），Redis 中为每个用户只保存**一个**有效的链接 id（`jti`）。新链接覆盖它（第 3 条），使用时原子地比对并删除（第 1 条）。

新建 `plugins/dex/server/utils/linkToken.ts`：

```ts
import { randomUUID } from "node:crypto";
import { addHours } from "date-fns";
import JWT from "jsonwebtoken";
import { Minute } from "@shared/utils/time";
import { ValidationError } from "@server/errors";
import { User } from "@server/models";
import Redis from "@server/storage/redis";
import { getJWTPayload } from "@server/utils/jwt";
import env from "../env";

export enum LinkPurpose {
  /** For a new member who has no Dex login yet. */
  Setup = "setup",
  /** For a member who forgot their password. */
  Reset = "reset",
}

/** A link that has been checked but not yet used. */
export interface VerifiedLink {
  user: User;
  email: string;
  purpose: LinkPurpose;
  jti: string;
  expiresAt: Date;
}

const TOKEN_TYPE = "dex-link";

const INVALID = "This link is not valid, ask your admin for a new one";

/**
 * Deletes the key only if it still holds the given link id, so a link that
 * was replaced in the meantime can never be redeemed.
 */
const CLAIM_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

/**
 * The Redis key holding the id of the only valid link for a user.
 *
 * @param userId - the user the link was made for.
 * @returns the cache key string.
 */
const linkKey = (userId: string) => `dex:link:${userId}`;

/**
 * Creates a one-time link that lets a user set their Dex password. Any
 * earlier link for the same user stops working.
 *
 * @param user - the user the link is for.
 * @param purpose - whether the user is new or resetting a password.
 * @returns the link and when it expires.
 */
export async function createLink(user: User, purpose: LinkPurpose) {
  const hours =
    purpose === LinkPurpose.Reset
      ? env.DEX_RESET_LINK_TTL_HOURS
      : env.DEX_SETUP_LINK_TTL_HOURS;
  const jti = randomUUID();
  const expiresAt = addHours(new Date(), hours);

  const token = JWT.sign(
    {
      id: user.id,
      type: TOKEN_TYPE,
      purpose,
      jti,
      expiresAt: expiresAt.toISOString(),
    },
    user.jwtSecret
  );

  // Overwriting the previous id cancels the previous link.
  await Redis.defaultClient.set(
    linkKey(user.id),
    jti,
    "PX",
    hours * 60 * Minute.ms
  );

  // The token is in the fragment, so it is never sent to the server in a
  // GET request and does not end up in access logs or referrers.
  return { url: `${env.URL}/dex/setup#token=${token}`, expiresAt };
}

/**
 * Checks a link without using it up.
 *
 * @param token - the token from the link.
 * @returns the user and link details.
 * @throws ValidationError if the link is invalid, expired, used or replaced.
 */
export async function verifyLink(token: string): Promise<VerifiedLink> {
  let payload;
  try {
    payload = getJWTPayload(token);
  } catch (_err) {
    throw ValidationError(INVALID);
  }

  if (payload.type !== TOKEN_TYPE || typeof payload.jti !== "string") {
    throw ValidationError(INVALID);
  }

  const expiresAt = new Date(payload.expiresAt);
  if (!(expiresAt > new Date())) {
    throw ValidationError("This link has expired, ask your admin for a new one");
  }

  const user = await User.scope("withTeam").findByPk(payload.id);
  if (!user || user.isSuspended || !user.email) {
    throw ValidationError(INVALID);
  }

  try {
    JWT.verify(token, user.jwtSecret);
  } catch (_err) {
    throw ValidationError(INVALID);
  }

  if ((await Redis.defaultClient.get(linkKey(user.id))) !== payload.jti) {
    throw ValidationError(
      "This link has already been used or replaced, ask your admin for a new one"
    );
  }

  return {
    user,
    email: user.email,
    purpose:
      payload.purpose === LinkPurpose.Reset
        ? LinkPurpose.Reset
        : LinkPurpose.Setup,
    jti: payload.jti,
    expiresAt,
  };
}

/**
 * Uses up a verified link. Only one of several concurrent requests succeeds.
 *
 * @param link - a link returned by verifyLink.
 * @returns a function that makes the link usable again, for when saving the
 *   password fails afterwards.
 * @throws ValidationError if the link was used or replaced in the meantime.
 */
export async function claimLink(link: VerifiedLink) {
  const key = linkKey(link.user.id);
  const removed = await Redis.defaultClient.eval(CLAIM_SCRIPT, 1, key, link.jti);
  if (removed !== 1) {
    throw ValidationError(
      "This link has already been used or replaced, ask your admin for a new one"
    );
  }

  return async function release() {
    const remaining = link.expiresAt.getTime() - Date.now();
    if (remaining > 0) {
      await Redis.defaultClient.set(key, link.jti, "PX", remaining, "NX");
    }
  };
}

/**
 * Cancels any open link for a user, eg when they are suspended or deleted.
 *
 * @param userId - the user whose link should stop working.
 */
export async function revokeLink(userId: string) {
  await Redis.defaultClient.del(linkKey(userId));
}
```

### 设计说明

- **为什么用 `jwtSecret` 签名而不是全局密钥。** 与 Outline 其他一次性令牌（`getEmailSigninToken`、`getEmailUpdateToken`）一致；如果某个用户的 `jwtSecret` 被轮换（例如管理员让其所有会话失效），他的旧链接也随之失效。
- **为什么校验和使用分两步。** `dex.setup` 先 `verifyLink()`、再检查密码强度、最后 `claimLink()`。如果顺序反过来，用户输入一个太短的密码就会把链接用掉。
- **为什么用 Lua 脚本。** 「比对 jti 再删除」必须是原子的：如果先 `GET` 再 `DEL`，中间管理员恰好生成了新链接，`DEL` 会把新链接删掉、旧链接却成功了。`ioredis-mock`（`server/test/setupMocks.ts`）支持 `EVAL`，测试中可以照常运行。
- **为什么令牌放在 `#` 之后。** 浏览器不会把片段发给服务器，所以令牌不会出现在反向代理的访问日志、`Referer` 头里。聊天工具的链接预览也拿不到可用的令牌。即使拿到，打开页面也不会消耗链接，只有提交密码才会。
- **报错用 `ValidationError`（400），不用 `AuthenticationError`（401）。** `app/utils/ApiClient.ts` 遇到 401 会按「会话失效」处理，在这个未登录的页面上会造成跳转。

### 容易出错的地方

- **`User.findByPk` 默认排除已删除的用户**（`User` 是 `ParanoidModel`），所以删除后的链接自然失效，不用额外判断 `deletedAt`。
- **删除用户时 `email` 会被清空**（`server/models/User.ts` 的 `@BeforeDestroy` 中 `model.email = null`）。因此第 8 步不能按邮箱找 Dex 账号，只能按 `user_id`。
- **TTL 单位。** `set(..., "PX", ms)` 是毫秒；写成 `"EX"` 时数值要换成秒。

---

## 第 5 步 —— 密码规则与哈希

新建 `plugins/dex/server/utils/password.ts`：

```ts
import bcrypt from "bcryptjs";
import { ValidationError } from "@server/errors";

/** Dex accepts costs from 10 to 16 and recommends 12. */
export const BCRYPT_COST = 12;

/** bcrypt ignores everything after 72 bytes, so longer passwords are refused. */
const MAX_PASSWORD_BYTES = 72;

/** A short deny list; extend it as needed. */
const COMMON_PASSWORDS = new Set([
  "password",
  "password123",
  "passw0rd123",
  "12345678",
  "123456789",
  "1234567890",
  "123456789012",
  "qwertyuiop",
  "qwerty123456",
  "iloveyou",
  "admin123456",
  "welcome12345",
]);

/**
 * Checks that a password is acceptable.
 *
 * @param password - the password to check.
 * @param options.email - the user's email; the password may not contain its
 *   local part.
 * @param options.minLength - the minimum number of characters.
 * @throws ValidationError describing the first problem found.
 */
export function validatePassword(
  password: string,
  options: { email: string; minLength: number }
) {
  if (password.length < options.minLength) {
    throw ValidationError(
      `Password must be at least ${options.minLength} characters`
    );
  }

  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    throw ValidationError("Password is too long");
  }

  const lower = password.toLowerCase();
  const localPart = options.email.split("@")[0].toLowerCase();

  if (
    COMMON_PASSWORDS.has(lower) ||
    new Set(lower).size < 4 ||
    (localPart.length >= 3 && lower.includes(localPart))
  ) {
    throw ValidationError("Password is too easy to guess");
  }
}

/**
 * Hashes a password in the format Dex expects.
 *
 * @param password - the plain text password.
 * @returns the bcrypt hash, eg "$2b$12$…".
 */
export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}
```

### 设计说明

- **72 字节上限按字节算，不按字符。** 一个汉字在 UTF-8 中占 3 字节，24 个汉字就到上限。超过的部分 bcrypt 会静默丢弃，两个前 72 字节相同的密码会被视为相同，所以直接拒绝。
- **`$2b$` 前缀。** `bcryptjs` 3.x 生成 `$2b$`，Dex 使用的 Go `golang.org/x/crypto/bcrypt` 可以校验。
- **哈希在 `claimLink()` 之前做。** cost 12 大约需要 200–300 ms；放在前面可以缩短链接被「占用」但尚未写入 Dex 的时间窗口。

---

## 第 6 步 —— API 路由

### `plugins/dex/server/middlewares/dexEnabled.ts`

```ts
import type { Next } from "koa";
import { ValidationError } from "@server/errors";
import type { APIContext } from "@server/types";
import env from "../env";

/**
 * Rejects the request when Dex account management is not configured.
 *
 * @returns the middleware.
 */
export function dexEnabled() {
  return async function dexEnabledMiddleware(_ctx: APIContext, next: Next) {
    if (!env.DEX_ENABLED) {
      throw ValidationError("Dex is not configured");
    }
    return next();
  };
}
```

### `plugins/dex/server/api/schema.ts`

```ts
import { z } from "zod";
import { UserRole } from "@shared/types";
import { BaseSchema } from "@server/routes/api/schema";
import { LinkPurpose } from "../utils/linkToken";

export const DexAddMemberSchema = BaseSchema.extend({
  body: z.object({
    email: z.email().transform((email) => email.toLowerCase()),
    name: z.string().trim().min(1),
    role: z.enum(UserRole),
  }),
});

export type DexAddMemberReq = z.infer<typeof DexAddMemberSchema>;

export const DexCreateLinkSchema = BaseSchema.extend({
  body: z.object({
    id: z.uuid(),
    purpose: z.enum(LinkPurpose),
  }),
});

export type DexCreateLinkReq = z.infer<typeof DexCreateLinkSchema>;

export const DexSetupSchema = BaseSchema.extend({
  body: z.object({
    token: z.string().min(1),
    password: z.string().min(1).max(256),
  }),
});

export type DexSetupReq = z.infer<typeof DexSetupSchema>;

export const DexCreatePendingLinksSchema = BaseSchema.extend({
  body: z.object({}),
});

export type DexCreatePendingLinksReq = z.infer<
  typeof DexCreatePendingLinksSchema
>;
```

### `plugins/dex/server/api/dex.ts`

```ts
import Router from "@koa/router";
import { UserRole } from "@shared/types";
import userInviter from "@server/commands/userInviter";
import { ValidationError } from "@server/errors";
import auth from "@server/middlewares/authentication";
import { rateLimiter } from "@server/middlewares/rateLimiter";
import { transaction } from "@server/middlewares/transaction";
import validate from "@server/middlewares/validate";
import { Event, User } from "@server/models";
import { authorize } from "@server/policies";
import { presentUser } from "@server/presenters";
import type { APIContext } from "@server/types";
import { RateLimiterStrategy } from "@server/utils/RateLimiter";
import type { DexPassword } from "../DexClient";
import DexClient from "../DexClient";
import env from "../env";
import { dexEnabled } from "../middlewares/dexEnabled";
import {
  LinkPurpose,
  claimLink,
  createLink,
  verifyLink,
} from "../utils/linkToken";
import { hashPassword, validatePassword } from "../utils/password";
import * as T from "./schema";

const router = new Router();

router.post(
  "dex.addMember",
  rateLimiter(RateLimiterStrategy.FiftyPerHour),
  auth({ role: UserRole.Admin }),
  dexEnabled(),
  validate(T.DexAddMemberSchema),
  transaction(),
  async (ctx: APIContext<T.DexAddMemberReq>) => {
    const { email, name, role } = ctx.input.body;
    const { user: actor } = ctx.state.auth;
    authorize(actor, "inviteUser", actor.team);

    // Creates an invited member exactly like users.invite, without the email.
    const { users } = await userInviter(ctx, {
      invites: [{ email, name, role }],
      suppressEmail: true,
    });
    if (users.length === 0) {
      throw ValidationError("A member with this email already exists");
    }

    const [user] = users;
    const link = await createLink(user, LinkPurpose.Setup);
    await Event.createFromContext(ctx, {
      name: "dex.link_created",
      userId: user.id,
      data: { purpose: LinkPurpose.Setup },
    });

    ctx.body = {
      data: {
        user: presentUser(user, { includeEmail: true }),
        ...link,
      },
    };
  }
);

router.post(
  "dex.createLink",
  rateLimiter(RateLimiterStrategy.FiftyPerHour),
  auth({ role: UserRole.Admin }),
  dexEnabled(),
  validate(T.DexCreateLinkSchema),
  async (ctx: APIContext<T.DexCreateLinkReq>) => {
    const { id, purpose } = ctx.input.body;
    const { user: actor } = ctx.state.auth;

    const user = await User.findByPk(id, { rejectOnEmpty: true });
    authorize(actor, "update", user);

    if (user.isSuspended) {
      throw ValidationError("Activate this member before creating a link");
    }

    const link = await createLink(user, purpose);
    await Event.createFromContext(ctx, {
      name: "dex.link_created",
      userId: user.id,
      data: { purpose },
    });

    ctx.body = { data: link };
  }
);

router.post(
  "dex.setup",
  rateLimiter(RateLimiterStrategy.TenPerMinute),
  dexEnabled(),
  validate(T.DexSetupSchema),
  async (ctx: APIContext<T.DexSetupReq>) => {
    const { token, password } = ctx.input.body;

    // Check everything before using up the link, so a rejected password can
    // simply be corrected and submitted again.
    const link = await verifyLink(token);
    validatePassword(password, {
      email: link.email,
      minLength: env.DEX_PASSWORD_MIN_LENGTH,
    });
    const hash = await hashPassword(password);

    const release = await claimLink(link);
    try {
      await saveLogin(
        { email: link.email, username: link.user.name, userId: link.user.id },
        hash
      );
    } catch (err) {
      await release();
      throw err;
    }

    await Event.createFromContext(
      ctx,
      {
        name:
          link.purpose === LinkPurpose.Reset
            ? "dex.password_reset"
            : "dex.password_set",
        userId: link.user.id,
      },
      { teamId: link.user.teamId, actorId: link.user.id }
    );

    ctx.body = { success: true };
  }
);

router.post(
  "dex.createPendingLinks",
  rateLimiter(RateLimiterStrategy.FivePerHour),
  auth({ role: UserRole.Admin }),
  dexEnabled(),
  validate(T.DexCreatePendingLinksSchema),
  async (ctx: APIContext<T.DexCreatePendingLinksReq>) => {
    const { user: actor } = ctx.state.auth;

    const logins = await DexClient.listPasswords();
    const userIds = new Set(logins.map((login) => login.userId));
    const emails = new Set(logins.map((login) => login.email));

    const users = await User.findAll({
      where: { teamId: actor.teamId, suspendedAt: null },
      order: [["name", "ASC"]],
    });

    const data = [];
    for (const user of users) {
      if (!user.email || userIds.has(user.id) || emails.has(user.email)) {
        continue;
      }
      const link = await createLink(user, LinkPurpose.Setup);
      data.push({ id: user.id, name: user.name, email: user.email, ...link });
    }

    await Event.createFromContext(ctx, {
      name: "dex.links_bulk_created",
      data: { count: data.length },
    });

    ctx.body = { data };
  }
);

/**
 * Stores a password in Dex, replacing any existing login with the same email.
 *
 * @param login - the login details.
 * @param hash - the bcrypt hash of the password.
 */
async function saveLogin(login: DexPassword, hash: string) {
  if ((await DexClient.createPassword(login, hash)) === "created") {
    return;
  }

  // Recreate rather than update, so the Dex user_id always matches the
  // Outline user, including logins made by the bootstrap script.
  await DexClient.deletePassword(login.email);
  await DexClient.createPassword(login, hash);
}

export default router;
```

### 四个接口

| 接口 | 谁可以调用 | 作用 |
|---|---|---|
| `dex.addMember` | 管理员 | 以 `suppressEmail: true` 创建「已邀请」成员，并返回设置链接 |
| `dex.createLink` | 管理员 | 为已有成员生成设置或重置链接，旧链接失效 |
| `dex.setup` | 任何人（凭链接） | 校验链接和密码，写入 Dex |
| `dex.createPendingLinks` | 管理员 | 为所有还没有 Dex 账号的在职成员生成设置链接（迁移用，第 12 步） |

### 设计说明

- **复用 `userInviter`，而不是自己 `User.create`。** 它会检查团队策略、角色上限（非管理员不能邀请管理员）、重复邮箱，并记录 `users.invite` 事件，与「邀请成员」完全一致。`suppressEmail: true` 时它不发邮件，也不设置 `UserFlag.InviteSent`。
- **`authorize(actor, "update", user)`。** `server/policies/user.ts` 中 `update` 允许本团队管理员或本人；配合 `auth({ role: UserRole.Admin })`，结果是「本团队管理员」，同时防止跨团队生成链接。管理员也可以为自己生成重置链接，第 12 步会用到。
- **`dex.setup` 没有 `auth()`。** 页面打开时用户还没有 Outline 会话；身份完全由链接证明。所以 `Event.createFromContext` 的第三个参数要手动给出 `teamId` 和 `actorId`。
- **删除再创建。** Dex 的 `UpdatePassword` 不能修改 `user_id`；而第 8 步按 `user_id` 查找账号，所以已有账号时删除后重建。如果删除成功、重建失败，`release()` 让链接恢复可用，用户重试即可。
- **Dex 的用户名是 Outline 的显示名。** 它只出现在 Dex 的 `id_token` 的 `name` 中；Outline 首次登录时匹配的是已邀请的记录，显示名以 Outline 为准。

### 容易出错的地方

- **中间件顺序。** `rateLimiter` 要在 `auth` 之前，被拒绝的请求也要计数；`transaction()` 放在 `validate()` 之后，与 `users.invite` 相同。
- **不要把密码或令牌写进 `Event.data`。** 审计事件会显示在管理界面里，`data` 只放 `purpose`、`count`。
- **事件名。** `Event.name` 是普通字符串，新名字不需要改 `server/types.ts`；但只有在 `applicableEvents` 中列出的处理器才会收到它们。

---

## 第 7 步 —— 初始化脚本与第一次真正登录

到这里服务端已经完整了，但还有一个「先有鸡还是先有蛋」的问题：只有管理员能生成链接，而第一个管理员还没有 Dex 账号。第 0 步说过不能用 `staticPasswords`，所以写一个只运行一次的脚本，直接通过 gRPC 创建第一个账号。

新建 `plugins/dex/server/scripts/bootstrapAdmin.ts`：

```ts
import { randomBytes, randomUUID } from "node:crypto";
import DexClient from "../DexClient";
import { hashPassword } from "../utils/password";

/**
 * Creates the first Dex login, before any admin exists in Outline. Prints a
 * random temporary password once.
 *
 * Usage: node build/plugins/dex/server/scripts/bootstrapAdmin.js <email> <name>
 */
async function main() {
  const [email, ...nameParts] = process.argv.slice(2);
  if (!email) {
    // oxlint-disable-next-line no-console
    console.error(
      "Usage: node build/plugins/dex/server/scripts/bootstrapAdmin.js <email> <name>"
    );
    process.exitCode = 1;
    return;
  }

  const password = randomBytes(18).toString("base64url");
  const result = await DexClient.createPassword(
    {
      email: email.toLowerCase(),
      username: nameParts.join(" ") || email,
      userId: randomUUID(),
    },
    await hashPassword(password)
  );

  if (result === "exists") {
    // oxlint-disable-next-line no-console
    console.error(`A Dex login for ${email} already exists`);
    process.exitCode = 1;
    return;
  }

  // oxlint-disable-next-line no-console
  console.log(
    `Created a Dex login for ${email}. Temporary password, shown once: ${password}`
  );
}

void main().finally(() => process.exit());
```

运行（在仓库根目录，脚本会和服务端一样读取 `.env` 等文件）：

```bash
yarn build:server
node build/plugins/dex/server/scripts/bootstrapAdmin.js you@example.com "Your Name"
```

打开 `https://local.outline.dev:3000`，Outline 自动跳到 Dex；用这个邮箱和临时密码登录。

- **本地数据库里还没有团队：** Outline 创建团队，你成为管理员。
- **已有团队：** 用已有管理员的邮箱运行脚本；或者先在「设置 → 安全」中暂时关闭「需要邀请」。

登录后**立刻**在成员菜单中为自己「生成密码重置链接」（第 9 步）并设置自己的密码。这一步有两个作用：换掉打印在终端里的临时密码；并且让 Dex 账号的 `user_id` 变成你的 Outline 用户 id（脚本用的是随机 UUID，第 6 步的 `saveLogin()` 会删除重建），否则以后删除这个成员时，第 8 步找不到对应的 Dex 账号。

### 容易出错的地方

- **`process.exit()` 不能省。** gRPC 通道会让 Node 进程一直不退出。
- **脚本只能在内网运行。** 它需要 gRPC 证书，和 Outline 服务端放在同一个容器或主机上运行即可，例如 `docker compose exec outline node build/plugins/dex/server/scripts/bootstrapAdmin.js …`。
- **Dex 中 `sub` 会变化。** 重建账号后 Dex 签发的 `sub`（由 `user_id` 和连接器 id 编码而成）不同，Outline 在 `server/commands/userProvisioner.ts` 中找不到旧的 `UserAuthentication` 时会按邮箱匹配（Dex 给出 `email_verified: true`），然后更新记录，不会产生重复账号。

---

## 第 8 步 —— 事件处理器：删除与停用

新建 `plugins/dex/server/processors/DexAccountProcessor.ts`：

```ts
import type { Event, UserEvent } from "@server/types";
import BaseProcessor from "@server/queues/processors/BaseProcessor";
import DexClient from "../DexClient";
import env from "../env";
import { revokeLink } from "../utils/linkToken";

/**
 * Keeps Dex in step with Outline: open links stop working when a member is
 * suspended or deleted, and the Dex login is removed when they are deleted.
 */
export class DexAccountProcessor extends BaseProcessor {
  static applicableEvents: Event["name"][] = ["users.suspend", "users.delete"];

  async perform(event: UserEvent) {
    if (!env.DEX_ENABLED) {
      return;
    }

    await revokeLink(event.userId);

    if (event.name !== "users.delete") {
      return;
    }

    // The email is cleared when a user is deleted, so look the login up by
    // the Outline user id stored as the Dex user_id.
    const login = await DexClient.findByUserId(event.userId);
    if (login) {
      await DexClient.deletePassword(login.email);
    }
  }
}
```

### 设计说明

- **停用时不删除 Dex 账号。** `server/middlewares/passport.ts` 在 OIDC 回调中检查 `result.user.isSuspended`，被停用的成员即使通过了 Dex 也进不了 Outline。重新启用后可用原密码登录，管理员不用重新发链接。
- **撤销邀请也会触发。** 成员菜单中的「撤销邀请」调用的是 `users.delete`，所以未使用的设置链接同样失效。
- **失败会重试。** `server/queues/index.ts` 中处理器队列配置了 `attempts: 5` 和退避；Dex 暂时不可达时，`deletePassword` 抛出的错误会让任务稍后重试。
- **`findByUserId` 每次列出全部账号。** 对几百个账号完全够用；Dex 的 API 没有按 `user_id` 查询的接口。

---

## 第 9 步 —— 管理界面：添加成员与生成链接

前端插件钩子无法注入成员菜单，所以这一步要改两个核心文件；对话框组件本身放在插件里。

### 让前端能导入 `plugins/…`

`tsconfig.json` 已经有 `"plugins/*": ["./plugins/*"]`，服务端也已经这样导入（`server/models/AuthenticationProvider.ts` 导入 `plugins/oidc/server/oidc`），但 `vite.config.ts` 的 `resolve.alias` 只有 `~` 和 `@shared`。加一行：

```ts
      alias: {
        "~": path.resolve(__dirname, "./app"),
        "@shared": path.resolve(__dirname, "./shared"),
        plugins: path.resolve(__dirname, "./plugins"),
      },
```

### `plugins/dex/client/types.ts`

```ts
/** A one-time link returned by the dex.* API. */
export interface DexLink {
  url: string;
  expiresAt: string;
}

/** Mirrors LinkPurpose in plugins/dex/server/utils/linkToken.ts. */
export type DexLinkPurpose = "setup" | "reset";
```

### `plugins/dex/client/LinkResult.tsx` —— 显示一次性链接

```tsx
import { CopyIcon } from "outline-icons";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import Button from "~/components/Button";
import CopyToClipboard from "~/components/CopyToClipboard";
import Flex from "~/components/Flex";
import Input from "~/components/Input";
import Notice from "~/components/Notice";
import Text from "~/components/Text";
import type { DexLink } from "./types";

type Props = {
  /** The name of the member the link is for. */
  name: string;
  link: DexLink;
  onDone: () => void;
};

/**
 * Shows a one-time link once, with a button to copy it.
 */
export default function LinkResult({ name, link, onDone }: Props) {
  const { t } = useTranslation();
  const handleCopied = React.useCallback(() => {
    toast.success(t("Link copied"));
  }, [t]);

  return (
    <Flex gap={12} column>
      <Text as="p" type="secondary">
        {t(
          "Send this link to {{ name }} in a private message. Whoever opens it first can set the password for this account.",
          { name }
        )}
      </Text>
      <Input label={t("Link")} value={link.url} readOnly />
      <Notice>
        {t("Valid until {{ date }}. It works once and is only shown now.", {
          date: new Date(link.expiresAt).toLocaleString(),
        })}
      </Notice>
      <Flex justify="flex-end" gap={8}>
        <CopyToClipboard text={link.url} onCopy={handleCopied}>
          <Button type="button" icon={<CopyIcon />} neutral>
            {t("Copy link")}
          </Button>
        </CopyToClipboard>
        <Button type="button" onClick={onDone}>
          {t("Done")}
        </Button>
      </Flex>
    </Flex>
  );
}
```

### `plugins/dex/client/AddMemberDialog.tsx` —— 取代「邀请成员」

```tsx
import * as React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { UserRole } from "@shared/types";
import { errToString } from "@shared/utils/error";
import Button from "~/components/Button";
import Flex from "~/components/Flex";
import Input from "~/components/Input";
import type { Option } from "~/components/InputSelect";
import { InputSelect } from "~/components/InputSelect";
import Text from "~/components/Text";
import useStores from "~/hooks/useStores";
import { client } from "~/utils/ApiClient";
import LinkResult from "./LinkResult";
import type { DexLink } from "./types";

type Props = {
  onSubmit: () => void;
};

/**
 * Adds a member without sending email and shows their one-time setup link.
 */
export default function AddMemberDialog({ onSubmit }: Props) {
  const { t } = useTranslation();
  const { users } = useStores();
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [role, setRole] = React.useState<UserRole>(UserRole.Member);
  const [isSaving, setIsSaving] = React.useState(false);
  const [link, setLink] = React.useState<DexLink>();

  const options = React.useMemo<Option[]>(
    () => [
      {
        type: "item",
        label: t("Admin"),
        description: t("Can manage all workspace settings"),
        value: UserRole.Admin,
      },
      {
        type: "item",
        label: t("Editor"),
        description: t("Can create, edit, and delete documents"),
        value: UserRole.Member,
      },
      {
        type: "item",
        label: t("Viewer"),
        description: t("Can view and comment"),
        value: UserRole.Viewer,
      },
    ],
    [t]
  );

  const handleRoleChange = React.useCallback((value: string) => {
    const next = Object.values(UserRole).find((r) => r === value);
    if (next) {
      setRole(next);
    }
  }, []);

  const handleSubmit = React.useCallback(
    async (ev: React.FormEvent) => {
      ev.preventDefault();
      setIsSaving(true);

      try {
        const res = await client.post("/dex.addMember", { email, name, role });
        users.add(res.data.user);
        setLink({ url: res.data.url, expiresAt: res.data.expiresAt });
      } catch (err) {
        toast.error(errToString(err));
      } finally {
        setIsSaving(false);
      }
    },
    [email, name, role, users]
  );

  if (link) {
    return <LinkResult name={name} link={link} onDone={onSubmit} />;
  }

  return (
    <form onSubmit={handleSubmit}>
      <Flex gap={12} column>
        <Text as="p" type="secondary">
          {t(
            "The new member gets a one-time link to set their password. No email is sent."
          )}
        </Text>
        <InputSelect
          options={options}
          value={role}
          onChange={handleRoleChange}
          label={t("Role")}
        />
        <Input
          type="email"
          label={t("Email")}
          value={email}
          onChange={(ev) => setEmail(ev.target.value)}
          autoComplete="off"
          required
          autoFocus
        />
        <Input
          label={t("Name")}
          value={name}
          onChange={(ev) => setName(ev.target.value)}
          autoComplete="off"
          required
        />
        <Flex justify="flex-end">
          <Button type="submit" disabled={isSaving || !email || !name}>
            {isSaving ? `${t("Adding")}…` : t("Add")}
          </Button>
        </Flex>
      </Flex>
    </form>
  );
}
```

### `plugins/dex/client/CreateLinkDialog.tsx` —— 为已有成员生成链接

```tsx
import * as React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { errToString } from "@shared/utils/error";
import Button from "~/components/Button";
import Flex from "~/components/Flex";
import Text from "~/components/Text";
import type User from "~/models/User";
import { client } from "~/utils/ApiClient";
import LinkResult from "./LinkResult";
import type { DexLink, DexLinkPurpose } from "./types";

type Props = {
  user: User;
  purpose: DexLinkPurpose;
  onSubmit: () => void;
};

/**
 * Creates a setup or reset link for a member after the admin confirms,
 * because doing so cancels any earlier link.
 */
export default function CreateLinkDialog({ user, purpose, onSubmit }: Props) {
  const { t } = useTranslation();
  const [isSaving, setIsSaving] = React.useState(false);
  const [link, setLink] = React.useState<DexLink>();

  const handleCreate = React.useCallback(async () => {
    setIsSaving(true);
    try {
      const res = await client.post("/dex.createLink", { id: user.id, purpose });
      setLink(res.data);
    } catch (err) {
      toast.error(errToString(err));
    } finally {
      setIsSaving(false);
    }
  }, [user, purpose]);

  if (link) {
    return <LinkResult name={user.name} link={link} onDone={onSubmit} />;
  }

  return (
    <Flex gap={12} column>
      <Text as="p" type="secondary">
        {purpose === "reset"
          ? t(
              "{{ name }} will choose a new password with this link. Their current password keeps working until then.",
              { name: user.name }
            )
          : t("{{ name }} will set up their login with this link.", {
              name: user.name,
            })}{" "}
        {t("Any earlier link for this member stops working.")}
      </Text>
      <Flex justify="flex-end">
        <Button type="button" onClick={handleCreate} disabled={isSaving}>
          {isSaving ? `${t("Creating")}…` : t("Create link")}
        </Button>
      </Flex>
    </Flex>
  );
}
```

### 修改 `app/actions/definitions/users.tsx`

在文件顶部的导入中加入：

```tsx
import { LinkIcon } from "outline-icons";
import env from "~/env";
import AddMemberDialog from "plugins/dex/client/AddMemberDialog";
import CreateLinkDialog from "plugins/dex/client/CreateLinkDialog";
```

（`LinkIcon` 合并进已有的 `outline-icons` 导入。）

**1. 「邀请成员」改为「添加成员」。** 修改 `inviteUser` 的三个字段：

```tsx
export const inviteUser = dialogActionFactory({
  analyticsName: "Invite people",
  section: UserSection,
  name: (t) =>
    env.DEX_ENABLED ? `${t("Add member")}…` : `${t("Invite people")}…`,
  title: (t) =>
    env.DEX_ENABLED ? t("Add member") : t("Invite to workspace"),
  content: (onSubmit) =>
    env.DEX_ENABLED ? (
      <AddMemberDialog onSubmit={onSubmit} />
    ) : (
      <Invite onSubmit={onSubmit} />
    ),
  icon: <PlusIcon />,
  keywords: "team member workspace user",
  width: "500px",
  visible: () =>
    stores.policies.abilities(stores.auth.team?.id || "").inviteUser,
});
```

**2. 隐藏「重新发送邀请」**，它会发邮件。在 `resendInvite` 的 `visible` 开头加条件：

```tsx
  visible: (context) =>
    !env.DEX_ENABLED &&
    everyActiveModel(
      context,
      User,
      (user) => context.stores.policies.abilities(user.id).resendInvite
    ),
```

**3. 新增两个菜单项**，放在 `revokeInvite` 之前：

```tsx
export const createDexSetupLink = dialogActionFactory({
  analyticsName: "Create Dex setup link",
  section: UserSection,
  name: (t) => `${t("Create setup link")}…`,
  title: (t) => t("Create setup link"),
  content: (onSubmit, context) => {
    const user = singleActiveUser(context);
    return user ? (
      <CreateLinkDialog user={user} purpose="setup" onSubmit={onSubmit} />
    ) : null;
  },
  icon: <LinkIcon />,
  iconInContextMenu: false,
  visible: (context) => {
    const user = singleActiveUser(context);
    return (
      !!env.DEX_ENABLED &&
      !!user?.isInvited &&
      canUpdateSingleUser(context)
    );
  },
});

export const createDexResetLink = dialogActionFactory({
  analyticsName: "Create Dex password reset link",
  section: UserSection,
  name: (t) => `${t("Create password reset link")}…`,
  title: (t) => t("Create password reset link"),
  content: (onSubmit, context) => {
    const user = singleActiveUser(context);
    return user ? (
      <CreateLinkDialog user={user} purpose="reset" onSubmit={onSubmit} />
    ) : null;
  },
  icon: <LinkIcon />,
  iconInContextMenu: false,
  visible: (context) => {
    const user = singleActiveUser(context);
    return (
      !!env.DEX_ENABLED &&
      !!user &&
      !user.isInvited &&
      !user.isSuspended &&
      canUpdateSingleUser(context)
    );
  },
});
```

`singleActiveUser` 和 `canUpdateSingleUser` 定义在文件末尾；它们只在 `visible` / `content` 被调用时才执行，此时模块已加载完，所以不受定义顺序影响（`changeUserName` 也是这样用的）。

### 修改 `app/hooks/useUserMenuActions.tsx`

导入并加入菜单，放在 `resendInvite` 之后：

```tsx
import {
  activateUser,
  changeUserAvatar,
  changeUserEmail,
  changeUserName,
  changeUserRole,
  createDexResetLink,
  createDexSetupLink,
  deleteUser,
  resendInvite,
  revokeInvite,
  suspendUser,
} from "~/actions/definitions/users";

// …
      changeUserEmail,
      resendInvite,
      createDexSetupLink,
      createDexResetLink,
      ActionSeparator,
```

### 设计说明

- **为什么改核心而不是新增钩子。** 给 `app/utils/PluginManager.ts` 增加一种「成员菜单」钩子是更干净的做法，但它要改动菜单的构建方式，范围更大。如果打算提交到上游，可以和维护者讨论加钩子；在 fork 中，三处 `env.DEX_ENABLED` 判断就够了。
- **为什么只对单个成员显示。** 这两个菜单项会生成密码等价的链接，一次只为一个人生成，可以避免误操作；批量生成放在第 12 步的设置页面，并且需要明确点击。
- **「修改邮箱」。** `users.updateEmail` 在 `env.EMAIL_ENABLED` 为假时直接报错（`server/routes/api/users/users.ts`），而生产环境不配 SMTP 时它就是假，所以不发邮件的部署里管理员无法修改成员邮箱。需要改邮箱时，删除该成员后重新添加。注意：开发环境 `EMAIL_ENABLED` 恒为真（`server/env.ts` 中 `|| this.isDevelopment`），本地看不出这个限制。

---

## 第 10 步 —— 设置密码页面

### `plugins/dex/client/SetupPassword.tsx`

```tsx
import * as React from "react";
import { useTranslation } from "react-i18next";
import { errToString } from "@shared/utils/error";
import Button from "~/components/Button";
import Flex from "~/components/Flex";
import Heading from "~/components/Heading";
import Input from "~/components/Input";
import PageTitle from "~/components/PageTitle";
import Text from "~/components/Text";
import { Background } from "~/scenes/Login/components/Background";
import { Centered } from "~/scenes/Login/components/Centered";
import { client } from "~/utils/ApiClient";

/**
 * Reads the token from the URL fragment once, then removes it from the
 * address bar so it is not left in the browser history.
 *
 * @returns the token, or an empty string.
 */
function useLinkToken() {
  const [token] = React.useState(
    () => new URLSearchParams(window.location.hash.slice(1)).get("token") ?? ""
  );

  React.useEffect(() => {
    if (window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  return token;
}

/**
 * The page opened from a one-time link, where a member sets their password.
 */
export default function SetupPassword() {
  const { t } = useTranslation();
  const token = useLinkToken();
  const [password, setPassword] = React.useState("");
  const [confirmation, setConfirmation] = React.useState("");
  const [error, setError] = React.useState<string>();
  const [isSaving, setIsSaving] = React.useState(false);

  const handleSubmit = React.useCallback(
    async (ev: React.FormEvent) => {
      ev.preventDefault();

      if (password !== confirmation) {
        setError(t("The passwords do not match"));
        return;
      }

      setIsSaving(true);
      setError(undefined);
      try {
        await client.post("/dex.setup", { token, password });
        window.location.assign("/auth/oidc");
      } catch (err) {
        setError(errToString(err));
        setIsSaving(false);
      }
    },
    [token, password, confirmation, t]
  );

  return (
    <Background>
      <PageTitle title={t("Set your password")} />
      <Centered gap={12}>
        <Heading>{t("Set your password")}</Heading>
        {token ? (
          <form onSubmit={handleSubmit} style={{ width: "100%" }}>
            <Flex gap={12} column>
              <Input
                type="password"
                label={t("New password")}
                value={password}
                onChange={(ev) => setPassword(ev.target.value)}
                autoComplete="new-password"
                required
                autoFocus
              />
              <Input
                type="password"
                label={t("Repeat password")}
                value={confirmation}
                onChange={(ev) => setConfirmation(ev.target.value)}
                autoComplete="new-password"
                error={error}
                required
              />
              <Button type="submit" disabled={isSaving} fullwidth>
                {isSaving ? `${t("Saving")}…` : t("Set password")}
              </Button>
            </Flex>
          </form>
        ) : (
          <Text as="p" type="secondary">
            {t("This link is not valid, ask your admin for a new one.")}
          </Text>
        )}
      </Centered>
    </Background>
  );
}
```

### 注册路由 —— `app/routes/index.tsx`

页面必须在 `<Authenticated>` 之外，否则未登录的用户会被带回登录页：

```tsx
const OAuthAuthorize = lazy(() => import("~/scenes/Login/OAuthAuthorize"));
const DexSetupPassword = lazy(
  () => import("plugins/dex/client/SetupPassword")
);

// …
          <Route exact path="/oauth/authorize" component={OAuthAuthorize} />
          <Route exact path="/dex/setup" component={DexSetupPassword} />
```

服务端不需要改：`server/routes/index.ts` 最后的 `router.get("{/*path}", …)` 对任何路径都返回前端应用。

### 设计说明

- **成功后跳到 `/auth/oidc`，而不是 `/`。** `/auth/oidc` 直接开始 OIDC 流程，用户落在 Dex 登录页并输入刚设置的密码。跳到 `/` 也行（只有一种登录方式时 `Login.tsx` 会自动跳转），但会多一次页面加载；如果设置了 `OIDC_DISABLE_REDIRECT`，用户还得再点一次按钮。
- **令牌存在组件状态里。** `replaceState` 去掉地址栏中的 `#token=…` 之后，刷新页面就拿不到令牌了，会显示「链接无效」。这是有意的：刷新等于放弃本次设置，用户重新打开聊天里的链接即可，链接在提交前不会被消耗。
- **前端不重复校验密码强度。** 规则只在服务端（第 5 步）维护一份；错误信息原样显示在第二个输入框下面。只有「两次输入不一致」在前端检查。

### 容易出错的地方

- **懒加载。** 用 `lazy(() => import(...))`，不要静态导入；这个页面只有拿到链接的人才会打开。
- **不要在页面加载时调用 API。** 例如「先检查链接是否有效」看起来友好，但它让聊天工具的链接预览也能探测链接状态。当前做法只有提交时才访问服务端。

---

## 第 11 步 —— Dex 登录页：「忘记密码」提示

第 0 步已经把 Dex 的 `web/` 复制到 `dev/dex/web/`，并挂载为 `/srv/dex/web`。编辑 `dev/dex/web/templates/password.html`，在 `</form>` 之后、`{{ if .BackLink }}` 之前加入：

```html
  <div class="theme-link-back">
    <p class="dex-subtle-text">忘记密码？请联系 Outline 管理员生成重置链接。</p>
  </div>
```

需要英文时写成「Forgot your password? Ask your Outline admin for a reset link.」。Dex 的模板没有多语言机制，只能选一种语言，或者两种都写。

可选：把 `dev/dex/web/themes/light/logo.png` 换成你们的 logo；`config.yaml` 中的 `frontend.issuer` 决定页面标题。

重启 Dex 生效：`docker compose restart dex`。生产环境用同样的 `web/` 目录挂载即可。

### 容易出错的地方

- **升级 Dex 时同步模板。** 自定义模板会覆盖镜像中的版本；升级 Dex 后先对比上游 `web/templates/` 的变化，否则可能缺少新功能需要的字段。

---

## 第 12 步 —— 为现有成员批量生成链接

已经在使用 Outline 的成员没有 Dex 账号。第 6 步的 `dex.createPendingLinks` 为他们批量生成链接；这一步给它一个界面。这里可以用插件的 `Hook.Settings`，不用改核心。

### `plugins/dex/client/index.tsx`

```tsx
import { LinkIcon } from "outline-icons";
import { createLazyComponent } from "~/components/LazyLoad";
import env from "~/env";
import { Hook, PluginManager } from "~/utils/PluginManager";
import config from "../plugin.json";

PluginManager.add([
  {
    ...config,
    type: Hook.Settings,
    value: {
      group: "Workspace",
      after: "Authentication",
      icon: LinkIcon,
      description:
        "Create one-time links so members can set up their Dex login.",
      component: createLazyComponent(() => import("./Settings")),
      enabled: (_team, user) => !!env.DEX_ENABLED && user.isAdmin,
    },
  },
]);
```

### `plugins/dex/client/Settings.tsx`

```tsx
import { LinkIcon } from "outline-icons";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { errToString } from "@shared/utils/error";
import Button from "~/components/Button";
import Heading from "~/components/Heading";
import Notice from "~/components/Notice";
import Scene from "~/components/Scene";
import Text from "~/components/Text";
import { client } from "~/utils/ApiClient";

interface PendingLink {
  id: string;
  name: string;
  email: string;
  url: string;
  expiresAt: string;
}

/**
 * Quotes a CSV cell, and stops spreadsheet apps from treating names such as
 * "=cmd()" as formulas.
 *
 * @param value - the cell value.
 * @returns the escaped cell.
 */
function csvCell(value: string) {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Admin page that creates setup links for every active member without a Dex
 * login, for moving an existing workspace to Dex.
 */
export default function DexSettings() {
  const { t } = useTranslation();
  const [links, setLinks] = React.useState<PendingLink[]>();
  const [isLoading, setIsLoading] = React.useState(false);

  const handleCreate = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await client.post("/dex.createPendingLinks", {});
      setLinks(res.data);
    } catch (err) {
      toast.error(errToString(err));
    } finally {
      setIsLoading(false);
    }
  }, []);

  const handleDownload = React.useCallback(() => {
    if (!links) {
      return;
    }
    const rows = links.map((link) =>
      [link.name, link.email, link.url, link.expiresAt].map(csvCell).join(",")
    );
    const csv = ["name,email,url,expiresAt", ...rows].join("\n");
    const href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = "dex-setup-links.csv";
    anchor.click();
    URL.revokeObjectURL(href);
  }, [links]);

  return (
    <Scene title={t("Dex")} icon={<LinkIcon />}>
      <Heading>{t("Dex logins")}</Heading>
      <Text as="p" type="secondary">
        {t(
          "Create a one-time setup link for every active member who does not have a Dex login yet. Links for invited members are replaced."
        )}
      </Text>
      {links ? (
        <>
          <Notice>
            {t(
              "These links are shown only once. Send each one privately, then delete the downloaded file."
            )}
          </Notice>
          <Text as="p">
            {t("{{ count }} links created", { count: links.length })}
          </Text>
          {links.length > 0 && (
            <Button onClick={handleDownload} neutral>
              {t("Download as CSV")}
            </Button>
          )}
        </>
      ) : (
        <Button onClick={handleCreate} disabled={isLoading}>
          {isLoading ? `${t("Creating")}…` : t("Create setup links")}
        </Button>
      )}
    </Scene>
  );
}
```

### 生产环境切换步骤

1. 部署 Dex（生产配置见 `docs/DEX_AUTH_PLAN.md` 附录 A），部署带插件的 Outline；此时**保留**原有的登录方式。
2. 用第 7 步的脚本为一位现有管理员创建 Dex 账号，用它登录，并为自己生成重置链接、设置密码。
3. 打开「设置 → Dex」，生成链接，下载 CSV，逐个私下发给成员。
4. 用 `dex.createPendingLinks` 再生成一次可以看到还剩谁没有完成（已完成的人不会再出现在结果里）。注意每次生成都会让这些人之前的链接失效。
5. 所有人完成后，在「设置 → 安全」中关闭邮箱登录等其他方式，开启「需要邀请」。
6. 删除下载的 CSV。

---

## 第 13 步 —— 测试

服务端测试需要 Postgres 和测试数据库（`.env.test` 中的 `outline-test`）。第一次运行前：

```bash
docker compose up -d postgres redis
NODE_ENV=test yarn sequelize db:create
NODE_ENV=test yarn sequelize db:migrate
```

（这就是 `make test` 的前几步。）Redis 在测试中由 `ioredis-mock` 代替（`server/test/setupMocks.ts`），不需要真的连接；Dex 用 `vi.mock` 代替，测试不需要运行 Dex。

### 密码规则 —— `plugins/dex/server/utils/password.test.ts`

```ts
import { validatePassword } from "./password";

const options = { email: "jane.doe@example.com", minLength: 12 };

describe("validatePassword", () => {
  it("accepts a long, varied password", () => {
    expect(() => validatePassword("violet-harbor-lamp-42", options)).not.toThrow();
  });

  it("rejects short passwords", () => {
    expect(() => validatePassword("short-pass", options)).toThrow(
      "at least 12 characters"
    );
  });

  it("counts UTF-8 bytes against the 72 byte limit", () => {
    // 25 characters, 75 bytes.
    expect(() => validatePassword("密".repeat(25), options)).toThrow(
      "too long"
    );
  });

  it("rejects common passwords, repeated characters and the email name", () => {
    for (const password of [
      "qwerty123456",
      "aaaaaaaaaaaaaaaa",
      "jane.doe-2026-spring",
    ]) {
      expect(() => validatePassword(password, options)).toThrow(
        "too easy to guess"
      );
    }
  });
});
```

### 链接令牌 —— `plugins/dex/server/utils/linkToken.test.ts`

```ts
import { addHours } from "date-fns";
import { vi } from "vitest";
import { buildUser } from "@server/test/factories";
import {
  LinkPurpose,
  claimLink,
  createLink,
  revokeLink,
  verifyLink,
} from "./linkToken";

const tokenFrom = (url: string) => new URL(url).hash.replace("#token=", "");

describe("linkToken", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("can be used only once", async () => {
    const user = await buildUser();
    const { url } = await createLink(user, LinkPurpose.Setup);

    await claimLink(await verifyLink(tokenFrom(url)));
    await expect(verifyLink(tokenFrom(url))).rejects.toThrow(
      "already been used"
    );
  });

  it("is cancelled by a newer link", async () => {
    const user = await buildUser();
    const first = await createLink(user, LinkPurpose.Setup);
    const second = await createLink(user, LinkPurpose.Reset);

    await expect(verifyLink(tokenFrom(first.url))).rejects.toThrow();
    const link = await verifyLink(tokenFrom(second.url));
    expect(link.purpose).toBe(LinkPurpose.Reset);
  });

  it("does not let a replaced link be claimed", async () => {
    const user = await buildUser();
    const first = await createLink(user, LinkPurpose.Setup);
    const verified = await verifyLink(tokenFrom(first.url));

    // An admin creates a new link between verify and claim.
    await createLink(user, LinkPurpose.Setup);
    await expect(claimLink(verified)).rejects.toThrow();
  });

  it("can be released after a failed save", async () => {
    const user = await buildUser();
    const { url } = await createLink(user, LinkPurpose.Setup);

    const release = await claimLink(await verifyLink(tokenFrom(url)));
    await release();
    await expect(verifyLink(tokenFrom(url))).resolves.toBeTruthy();
  });

  it("expires", async () => {
    const user = await buildUser();
    const { url } = await createLink(user, LinkPurpose.Setup);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(addHours(new Date(), 73));
    await expect(verifyLink(tokenFrom(url))).rejects.toThrow("expired");
  });

  it("rejects suspended members and revoked links", async () => {
    const suspended = await buildUser({ suspendedAt: new Date() });
    const a = await createLink(suspended, LinkPurpose.Setup);
    await expect(verifyLink(tokenFrom(a.url))).rejects.toThrow("not valid");

    const user = await buildUser();
    const b = await createLink(user, LinkPurpose.Setup);
    await revokeLink(user.id);
    await expect(verifyLink(tokenFrom(b.url))).rejects.toThrow();
  });
});
```

### API —— `plugins/dex/server/api/dex.test.ts`

```ts
import { vi } from "vitest";
import { InternalError } from "@server/errors";
import { User } from "@server/models";
import { buildAdmin, buildUser } from "@server/test/factories";
import { getTestServer } from "@server/test/support";
import DexClient from "../DexClient";
import env from "../env";

vi.mock("../DexClient", () => ({
  default: {
    createPassword: vi.fn(),
    deletePassword: vi.fn(),
    listPasswords: vi.fn(),
    findByUserId: vi.fn(),
  },
}));

const server = getTestServer();
const tokenFrom = (url: string) => new URL(url).hash.replace("#token=", "");
const password = "violet-harbor-lamp-42";

/** Adds a member through the API and returns their setup token. */
async function addMember() {
  const admin = await buildAdmin();
  const res = await server.post("/api/dex.addMember", admin, {
    body: { email: "Jane@Example.com", name: "Jane", role: "member" },
  });
  const body = await res.json();
  return { admin, userId: body.data.user.id, token: tokenFrom(body.data.url) };
}

beforeEach(() => {
  env.DEX_ENABLED = true;
  vi.mocked(DexClient.createPassword).mockResolvedValue("created");
  vi.mocked(DexClient.deletePassword).mockResolvedValue(true);
  vi.mocked(DexClient.listPasswords).mockResolvedValue([]);
});

afterEach(() => {
  env.DEX_ENABLED = false;
  vi.clearAllMocks();
});

describe("#dex.addMember", () => {
  it("creates an invited member without email and returns a link", async () => {
    const { userId, token } = await addMember();
    const user = await User.findByPk(userId, { rejectOnEmpty: true });

    expect(user.email).toEqual("jane@example.com");
    expect(user.isInvited).toBe(true);
    expect(token.length).toBeGreaterThan(0);
  });

  it("requires an admin", async () => {
    const user = await buildUser();
    const res = await server.post("/api/dex.addMember", user, {
      body: { email: "a@example.com", name: "A", role: "member" },
    });
    expect(res.status).toEqual(403);
  });

  it("is unavailable when Dex is not configured", async () => {
    env.DEX_ENABLED = false;
    const admin = await buildAdmin();
    const res = await server.post("/api/dex.addMember", admin, {
      body: { email: "a@example.com", name: "A", role: "member" },
    });
    expect(res.status).toEqual(400);
  });
});

describe("#dex.setup", () => {
  it("stores the password in Dex once", async () => {
    const { userId, token } = await addMember();

    const res = await server.post("/api/dex.setup", {
      body: { token, password },
    });
    expect(res.status).toEqual(200);
    expect(DexClient.createPassword).toHaveBeenCalledWith(
      { email: "jane@example.com", username: "Jane", userId },
      expect.stringMatching(/^\$2[aby]\$12\$/)
    );

    const again = await server.post("/api/dex.setup", {
      body: { token, password },
    });
    expect(again.status).toEqual(400);
  });

  it("keeps the link usable after a rejected password", async () => {
    const { token } = await addMember();

    const weak = await server.post("/api/dex.setup", {
      body: { token, password: "short" },
    });
    expect(weak.status).toEqual(400);

    const res = await server.post("/api/dex.setup", {
      body: { token, password },
    });
    expect(res.status).toEqual(200);
  });

  it("keeps the link usable when Dex is unavailable", async () => {
    const { token } = await addMember();
    vi.mocked(DexClient.createPassword).mockRejectedValueOnce(
      InternalError("The login service is unavailable")
    );

    const failed = await server.post("/api/dex.setup", {
      body: { token, password },
    });
    expect(failed.status).toEqual(500);

    const res = await server.post("/api/dex.setup", {
      body: { token, password },
    });
    expect(res.status).toEqual(200);
  });

  it("recreates an existing login so user_id matches", async () => {
    const { userId, token } = await addMember();
    vi.mocked(DexClient.createPassword).mockResolvedValueOnce("exists");

    await server.post("/api/dex.setup", { body: { token, password } });

    expect(DexClient.deletePassword).toHaveBeenCalledWith("jane@example.com");
    expect(DexClient.createPassword).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId }),
      expect.any(String)
    );
  });
});

describe("#dex.createLink", () => {
  it("refuses suspended members", async () => {
    const admin = await buildAdmin();
    const user = await buildUser({
      teamId: admin.teamId,
      suspendedAt: new Date(),
    });

    const res = await server.post("/api/dex.createLink", admin, {
      body: { id: user.id, purpose: "reset" },
    });
    expect(res.status).toEqual(400);
  });

  it("refuses members of another team", async () => {
    const admin = await buildAdmin();
    const other = await buildUser();

    const res = await server.post("/api/dex.createLink", admin, {
      body: { id: other.id, purpose: "reset" },
    });
    expect(res.status).toEqual(403);
  });
});

describe("#dex.createPendingLinks", () => {
  it("skips members who already have a Dex login", async () => {
    const admin = await buildAdmin();
    const member = await buildUser({ teamId: admin.teamId });
    vi.mocked(DexClient.listPasswords).mockResolvedValue([
      { email: "someone@example.com", username: "Admin", userId: admin.id },
    ]);

    const res = await server.post("/api/dex.createPendingLinks", admin);
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.map((link: { id: string }) => link.id)).toEqual([
      member.id,
    ]);
  });
});
```

### 事件处理器 —— `plugins/dex/server/processors/DexAccountProcessor.test.ts`

```ts
import { vi } from "vitest";
import { buildUser } from "@server/test/factories";
import DexClient from "../DexClient";
import env from "../env";
import { LinkPurpose, createLink, verifyLink } from "../utils/linkToken";
import { DexAccountProcessor } from "./DexAccountProcessor";

vi.mock("../DexClient", () => ({
  default: { deletePassword: vi.fn(), findByUserId: vi.fn() },
}));

const ip = "127.0.0.1";
const tokenFrom = (url: string) => new URL(url).hash.replace("#token=", "");

describe("DexAccountProcessor", () => {
  beforeEach(() => {
    env.DEX_ENABLED = true;
  });

  afterEach(() => {
    env.DEX_ENABLED = false;
    vi.clearAllMocks();
  });

  it("deletes the Dex login of a deleted member", async () => {
    const user = await buildUser();
    vi.mocked(DexClient.findByUserId).mockResolvedValue({
      email: "jane@example.com",
      username: "Jane",
      userId: user.id,
    });

    await new DexAccountProcessor().perform({
      name: "users.delete",
      userId: user.id,
      actorId: user.id,
      teamId: user.teamId,
      ip,
    });

    expect(DexClient.deletePassword).toHaveBeenCalledWith("jane@example.com");
  });

  it("only cancels open links when a member is suspended", async () => {
    const user = await buildUser();
    const { url } = await createLink(user, LinkPurpose.Setup);

    await new DexAccountProcessor().perform({
      name: "users.suspend",
      userId: user.id,
      actorId: user.id,
      teamId: user.teamId,
      ip,
    });

    expect(DexClient.deletePassword).not.toHaveBeenCalled();
    await expect(verifyLink(tokenFrom(url))).rejects.toThrow();
  });
});
```

运行：

```bash
yarn test plugins/dex
yarn lint
yarn tsc --noEmit
```

### 手动端到端测试

在 `https://local.outline.dev:3000` 上逐项确认：

**登录**
- [ ] 打开首页自动跳到 Dex，登录后回到 Outline
- [ ] Dex 登录页显示「忘记密码？请联系 Outline 管理员…」
- [ ] 第 7 步的脚本能创建第一个账号；为自己生成重置链接后，用新密码能登录、旧的临时密码不能

**添加成员**
- [ ] 「设置 → 成员」中按钮显示为「添加成员」，对话框里没有「再添加一个」，提交后显示链接
- [ ] 本地没有任何邮件被发出（终端里没有 `email` 日志）
- [ ] 无痕窗口打开链接，地址栏中的 `#token=…` 立即消失
- [ ] 两次密码不一致、密码太短，都给出提示且链接仍可使用
- [ ] 设置成功后跳到 Dex，登录后进入 Outline，成员列表中「已邀请」消失
- [ ] 再次打开同一链接，提交时提示「已使用或已被替换」

**成员菜单**
- [ ] 已邀请的成员显示「生成设置链接」；已激活的成员显示「生成密码重置链接」；被停用的成员两者都不显示
- [ ] 「重新发送邀请」不再出现
- [ ] 生成新链接后，旧链接失效
- [ ] 停用成员后，他未使用的链接失效；他用已有密码登录 Dex 后，被 Outline 拒绝
- [ ] 删除成员后，其 Dex 账号已删除。用 [grpcurl](https://github.com/fullstorydev/grpcurl) 列出全部账号确认：

  ```bash
  grpcurl -cacert dev/dex/grpc/ca.crt -cert dev/dex/grpc/outline.crt \
    -key dev/dex/grpc/outline.key -import-path plugins/dex/server/proto \
    -proto api.proto localhost:5557 api.Dex/ListPasswords
  ```

**安全**
- [ ] 非管理员调用 `dex.addMember`、`dex.createLink` 返回 403
- [ ] 连续提交 `dex.setup` 超过每分钟 10 次被限流（429）
- [ ] 日志、审计事件中没有密码或令牌
- [ ] 5557 端口只在本机或内网可达

**生产构建**
- [ ] `yarn build && yarn start` 后，`build/plugins/dex/server/proto/api.proto` 存在，以上流程全部正常

---

## 完成的标准

- [ ] `yarn lint`、`yarn tsc --noEmit` 和第 13 步的 `yarn test plugins/dex` 全部通过
- [ ] 导出的函数和类都有 JSDoc；所有面向用户的文字都使用 `t()`
- [ ] Dex 的 gRPC 端口使用 mTLS，且不对公网开放
- [ ] 证书、私钥和下载的链接 CSV 都没有提交到仓库
- [ ] 链接只能使用一次、会过期、可被新链接取消、成员停用或删除后失效
- [ ] 密码明文只在 `dex.setup` 的一次请求中出现，不进日志、事件或错误报告
- [ ] 第 13 步的手动检查全部完成，包括生产构建
- [ ] 提交到上游时：已在 issue 中与维护者达成一致，并签署 CLA

---

## 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 启动时 `Failed to fetch OIDC configuration` | Dex 没有运行，或 `OIDC_ISSUER_URL` 与 Dex 的 `issuer` 不一致 | `docker compose up -d dex`；两处地址一字不差 |
| 调用报 `14 UNAVAILABLE` | Dex gRPC 不可达，或 TLS 握手失败 | 检查 `DEX_GRPC_ADDR`、端口映射；`createSsl` 参数顺序（第 3 步） |
| `Hostname/IP does not match certificate's altnames` | 服务端证书 SAN 不含连接用的主机名 | 重新签发证书，SAN 包含 `localhost` 或 `dex`（第 0 步） |
| `given hash cost = … does not meet minimum cost requirement` | bcrypt cost 小于 10 | 使用 `BCRYPT_COST = 12`，测试中也不要调低 |
| `static passwords: read-only cannot …` | 该邮箱在 Dex 的 `staticPasswords` 中 | 删除 `staticPasswords`，改用第 7 步的脚本 |
| `no user ID supplied` | `CreatePassword` 没传 `userId` | 传 Outline 用户 id |
| 设置页面一提交就跳回登录页 | 接口返回了 401 | 链接相关错误用 `ValidationError`（第 4 步） |
| 设置密码成功，但 Dex 提示邮箱或密码错误 | Dex 中保存的邮箱大小写与输入不同，或 Outline 中邮箱写错 | API 中统一转小写；邮箱写错时删除成员后重新添加 |
| 前端报 `Failed to resolve import "plugins/dex/…"` | Vite 没有 `plugins` 别名 | 第 9 步修改 `vite.config.ts` |
| 生产环境报 `ENOENT … api.proto` | 构建没有复制 `.proto` | 第 3 步修改 `build.js` |
| 测试中路由返回 400「Dex is not configured」 | 没有在 `beforeEach` 中设置 `env.DEX_ENABLED = true` | 见第 13 步 |
| 脚本运行后不退出 | gRPC 通道保持进程 | 保留 `process.exit()`（第 7 步） |
| 管理员无法修改成员邮箱 | 未配置 SMTP 时 `users.updateEmail` 被禁用 | 删除成员后用新邮箱重新添加（第 9 步） |

---

## 参考来源

- dexidp/dex v2.46.1（Apache-2.0）：`api/v2/api.proto`、`server/apiserver/passwords.go`、`server/passwords/passwords.go`、`storage/static.go`、`web/templates/password.html`、`Dockerfile`
- 本仓库提交 `4169e8256` 中的 `plugins/passkeys/server/`、`plugins/oidc/server/`、`server/utils/jwt.ts`、`server/commands/userInviter.ts`、`server/commands/userProvisioner.ts`、`server/policies/user.ts`、`app/actions/definitions/users.tsx`、`app/routes/index.tsx`
- 方案说明：`docs/DEX_AUTH_PLAN.md`
