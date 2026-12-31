---
title: "Nix 与 NixOS: 纯函数式包管理、声明式系统与 Yukino 的 flake 交付"
description: "Nix 的存储模型、flakes 与 NixOS 代际回滚，以及 Yukino 的 Node 和 Go CLI 如何共享浏览器资源、构建与验证"
local_path: "$HOME/github/yukino-code"
local_commit: "71c95ef339fe06ced3af2515f2c2938e6cf033eb"
---

:::note[事实基线]

工具链与 NixOS 部分按 Nix 2.x + flakes（`nix-command` / `flakes` 实验特性）的现行语义与 NixOS unstable `26.11` 快照撰写, 命令与目录约定均可在任何 NixOS 安装中核对; 仓库部分依据 `$HOME/github/yukino-code` 仓库根目录在 `71c95ef339f` 的 `flake.nix`、`flake.lock`、`nix/yukino.nix`、`nix/yukino-go.nix`、`nix/pnpm.nix`、`nix/README.md` 与 `README.md` 撰写, 文中引用的代码、哈希与平台列表都取自该检出。

源码入口 · [`flake.nix`](https://github.com/hangtiancheng/yukino-code/blob/main/flake.nix)、[`nix/yukino.nix`](https://github.com/hangtiancheng/yukino-code/blob/main/nix/yukino.nix)、[`nix/yukino-go.nix`](https://github.com/hangtiancheng/yukino-code/blob/main/nix/yukino-go.nix)、[`nix/pnpm.nix`](https://github.com/hangtiancheng/yukino-code/blob/main/nix/pnpm.nix)、[`nix/README.md`](https://github.com/hangtiancheng/yukino-code/blob/main/nix/README.md)

:::

Nix 常被当成「又一个包管理器」, 但它真正改变的是**软件从哪里来**: 每个包是一个纯函数调用的结果, 输入（源码、依赖、编译参数、甚至环境变量）决定输出, 输出落在只读的 `/nix/store` 里、路径由输入哈希命名。NixOS 则是把这套机制从「装软件」推到「装整台系统」的 Linux 发行版: 内核、systemd 单元、`/etc` 下的配置、引导项全部由一份声明生成, 每次变更产生一个可回滚的**代际**。

本文从 Nix 的存储模型和 NixOS 的模块系统讲到 Yukino 的实际构建。仓库根目录的 flake 提供 Node 和 Go 两个 CLI，默认运行 Node 版。即便只构建 Go 版，也会先构建 Node 版以取得浏览器资源。

```mermaid
flowchart TB
  A["输入: 源码 / 依赖 / 参数"] --> B["derivation (.drv)"]
  B --> C["构建 (纯环境, 无网络)"]
  C --> D["/nix/store: 哈希-名称-版本"]
  D --> E["闭包: 运行时引用图"]
  E --> F["GC root: profile / result / 系统代际"]
  G["flake.nix: inputs + outputs"] --> B
  H["flake.lock: rev + narHash"] --> G
  I["NixOS module 系统"] --> J["nixos-rebuild switch"]
  J --> K["新代际 /run/current-system"]
  K -->|不满意| L["rollback 到上一代"]
  D --> I
```

## 一、Nix 是什么

### 1.1 三种包管理器的差别

apt / brew / npm 的安装动作是「把文件写进系统里已有的目录」, 冲突靠版本号覆盖、依赖靠全局目录共享解决; Nix 的安装动作是「构建一个新的 store 路径, 把软链接指向它」。差别不在命令行, 而在副作用的位置。

| 维度       | apt / brew / npm                           | Nix                                          |
| ---------- | ------------------------------------------ | -------------------------------------------- |
| 安装位置   | 系统目录（`/usr`、`/opt`、`node_modules`） | 只读的 `/nix/store`, 每个版本一个独立路径    |
| 多版本共存 | 覆盖或靠版本管理器                         | 天然共存, 路径不同即可                       |
| 依赖隔离   | 共享、可能互相顶掉                         | 每个包引用自己那份依赖闭包                   |
| 升级与回滚 | 覆盖式, 回滚靠备份                         | 切换软链接, 回滚是切换回去                   |
| 可复现性   | 取决于仓库当时的快照                       | 锁定输入后可逐字节复现（除少数不可复现构建） |
| 卸载       | 删文件, 可能留下残留                       | 断开引用, 由 GC 回收                         |

### 1.2 可复现从哪里来

三条约束撑起「同样的输入得到同样的产物」:

- **纯构建**: 构建过程在受限环境里跑, 没有网络、`$HOME` 被清空、只暴露声明过的输入。任何「顺手从网上拉一个东西」的行为都会失败, 而不是悄悄让结果漂移。
- **输入寻址**: 产物路径由输入的哈希决定（`/nix/store/<hash>-<name>-<version>`）, 输入变了路径就变, 因此不会出现「同一个路径内容不同」。
- **显式依赖**: 每个 store 路径记录自己引用的其它路径（reference graph）, 运行时依赖必须声明, 不存在「碰巧系统里装了就能跑」。`nix path-info -S` 可以算出整个闭包占多大。

:::note

Nix 也支持**内容寻址**（content-addressed derivations, 产物哈希由内容决定）, 但它仍是实验特性; 日常使用的仍是输入寻址。本文不展开。

:::

## 二、存储模型: /nix/store 与闭包

- `/nix/store/<hash>-<name>-<version>`: 一个包实例。路径前缀为 32 个 Nix base32 字符, 编码 160 位的 store path 摘要. 具体输入取决于寻址方式, 不能直接拿源码的 SHA-256 来比较.
- `/nix/store/<hash>.drv`: 推导式本身, 一份描述「用什么、怎么构建」的 AST; `nix derivation show` 可以直接看。
- **闭包**（closure）: 从某个路径出发递归收集全部运行时引用。Node 版的包装脚本引用了 Node 和 Bash。pnpm 用于构建，运行时闭包可在构建后用 `nix path-info -r .#yukino` 查看。
- **GC root**: 垃圾回收从 root 出发标记。`result` 软链接、`nix profile` 的 profile 链接、`/nix/var/nix/profiles/system-<N>-link` 都是 root; 没有 root 指向的路径才会被回收。
- **NAR**: store 路径的序列化格式, `flake.lock` 里的 `narHash` 就是对输入树做 NAR 序列化后的哈希。

```bash
nix path-info -Sh ./result        # 闭包体积
nix-store -q --references ./result # 直接依赖
nix store gc                     # 回收无 root 的路径
```

删掉一个包不是 `rm`, 而是让它不再被 root 引用: 所以「卸载干净」是默认行为, 也是 Nix 与 FHS 发行版体感差别最大的地方。

## 三、Nix 语言速览

Nix 语言是一门**惰性、纯函数式**的配置语言, 只负责求值出推导式, 不负责执行构建。

### 3.1 值与函数

```nix
let
  name = "yukino";
  versions = [ "0.0.28" "0.0.31" ];
  describe = v: "${name}-${v}"; # 函数
in
{
  inherit name;                 # 简写: name = name;
  latest = describe (builtins.head versions);
  nested.attr = 1;              # 属性集可点路径赋值
  optional = if versions == [] then null else builtins.length versions;
}
```

- 只有属性集（attribute set）、列表、字符串、路径、函数、数字、布尔。没有循环, 递归靠函数实现。
- `with pkgs;` 把属性集展开进作用域; `inherit`、`//`（属性集合并）、`?`（判断属性存在）是日常写法。
- 惰性求值意味着可以写 `optionalAttrs condition { ... }` 这类「条件存在」的配置而不触发求值错误。

### 3.2 derivation 与 mkDerivation

推导式是「构建计划」: 输入、构建脚本、输出路径。`stdenv.mkDerivation` 是最常用的封装, 把构建拆成固定阶段:

| 阶段                | 默认行为                                    |
| ------------------- | ------------------------------------------- |
| `unpackPhase`       | 解包 `src`                                  |
| `patchPhase`        | 打补丁（若声明了 `patches`）                |
| `configurePhase`    | 运行 `./configure`（若存在）                |
| `buildPhase`        | 运行 `make`（若存在）                       |
| `checkPhase`        | 运行 `make check`（`doCheck` 为真时）       |
| `installPhase`      | 运行 `make install`, 产物必须落到 `$out`    |
| `installCheckPhase` | `doInstallCheck` 为真时执行安装后的冒烟测试 |

纯 Node、无原生编译的包通常用 `stdenvNoCC`（不带 C 编译器）并自己写 `buildPhase` / `installPhase`, Yukino 的 flake 就是这种写法。

### 3.3 callPackage 与文件集

- `callPackage ./foo.nix { arg = value; }` 读取 `foo.nix` 的函数形参, 从 `pkgs` 里自动补齐同名参数, 再叠加显式传入的值。这是 nixpkgs 里最常见的「依赖注入」方式, 好处是新增依赖只改函数形参。
- `lib.fileset` 用来精确声明「哪些文件算输入」: `lib.fileset.toSource { root = ./.; fileset = ...; }` 会把选中的文件复制成 store 路径。文件集以外的东西（文档、测试、其它包）改动不会改变哈希, 也就不会触发重建。

## 四、Flakes: 把输入与输出写进一个文件

flake 是 Nix 项目的**标准入口**: 一个 `flake.nix` 声明输入（其它 flake）与输出（packages、apps、devShells、nixosConfigurations 等）, 一个 `flake.lock` 钉死每个输入的具体版本。

### 4.1 结构

```nix
{
  description = "...";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs }: {
    packages.x86_64-linux.default = nixpkgs.legacyPackages.x86_64-linux.hello;
  };
}
```

- 输出是普通属性集, 按约定命名: `packages.<system>.<name>`、`apps.<system>.<name>`、`devShells`、`checks`、`formatter`、`nixosConfigurations`、`homeConfigurations`。
- 求值是**纯的**: 只能读 flake 输入与 flake 自身目录内的文件, 不能读环境变量、不能读目录外的路径。需要破例时用 `--impure` 并显式声明 `builtins.getEnv` 之类。
- 输入类型: `github:owner/repo`、`git+https://...`、`tarball+https://...`、`path:./local`、`flake:...`。`nix flake update` 刷新 lock, `nix flake lock --update-input nixpkgs` 只更新一个输入。

### 4.2 lock 与可复现

lock 里每个节点记录 `locked`（`rev` 或 `narHash`、`lastModified`）与 `original`（用户写的 URL）。两者分开是为了在 URL 漂移（例如分支前进）时仍能回到当时的快照。提交 `flake.lock` 就等于提交「这次构建用的全部上游版本」。

### 4.3 常用命令

| 命令                       | 作用                                                                   |
| -------------------------- | ---------------------------------------------------------------------- |
| `nix flake show`           | 列出 flake 的输出树                                                    |
| `nix flake check`          | 求值并检查输出（`checks` 会真正构建）                                  |
| `nix build .#yukino`       | 构建指定输出, 结果软链到 `./result`                                    |
| `nix build --no-link .`    | 构建但不建 `result` 软链                                               |
| `nix run .`                | 构建并运行 `apps.default`                                              |
| `nix profile add .#yukino` | 装进用户 profile（`install` 是旧名）                                   |
| `nix develop`              | 进 `devShells.default`（本 flake 未提供，回退到默认 package 构建环境） |
| `nix flake update`         | 按 `inputs` 重新解析并刷新 lock                                        |
| `nix flake metadata`       | 查看当前 lock 解析出的输入                                             |

本 flake 没有声明 `devShells`。`nix develop .` 回退到默认包的构建环境，其中包含 `nodejs-slim_24` 和 pnpm。`nix/README.md` 还给出了用 Docker 在干净的 Git 归档中验证两个 CLI 的步骤。

## 五、NixOS: 声明式整机

NixOS 不是「装了 Nix 的发行版」, 而是**用 Nix 构建整台系统**的发行版: 内核、initrd、systemd、`/etc` 内容、用户与组、防火墙规则都由模块声明生成, 结果是一个 store 路径（`/run/current-system` 指向它）。

### 5.1 与传统发行版的对比

| 维度     | Ubuntu / Debian                | NixOS                             |
| -------- | ------------------------------ | --------------------------------- |
| 系统配置 | 手改 `/etc`, 逐台漂移          | 一份声明, 可进 Git 审查           |
| 升级     | 包管理器原地升级               | 构建新代际, 切换原子生效          |
| 回滚     | 靠快照 / 重装                  | 引导菜单选上一代, 或 `--rollback` |
| 服务管理 | 手写 unit + `systemctl enable` | `services.*` 选项生成 unit 并接线 |
| 卸载残留 | 常见                           | 不存在: 配置里删掉即消失          |
| 学习成本 | 低                             | 高: 要理解 Nix 语言与模块选项     |

### 5.2 模块系统

一个 module 就是一个函数, 返回 `options` 与 `config`:

```nix
{ config, lib, pkgs, ... }:
{
  options.myApp.enable = lib.mkEnableOption "my app";

  config = lib.mkIf config.myApp.enable {
    environment.systemPackages = [ pkgs.hello ];
    systemd.services.hello = {
      wantedBy = [ "multi-user.target" ];
      serviceConfig.ExecStart = "${pkgs.hello}/bin/hello";
    };
  };
}
```

- `imports`: 组合其它模块; `mkIf` / `mkMerge` 做条件合并; `mkDefault` / `mkForce` 调整优先级（数值越小优先级越高, 冲突时给出可读的报错）。
- 选项是强类型的: 类型不符在求值期就失败, 不会带到运行时。
- 典型模块: `hardware-configuration.nix`（安装器生成, 声明文件系统与引导器）、`configuration.nix`（用户维护的主配置）, 以及 nixpkgs 里成百上千个 `services.*` / `programs.*` 模块。

### 5.3 nixos-rebuild 与代际

```bash
sudo nixos-rebuild switch   # 构建、切换、激活（并设为默认引导项）
sudo nixos-rebuild test     # 切换但不设为默认引导项
sudo nixos-rebuild boot     # 只设为下次启动项
sudo nixos-rebuild switch --rollback  # 回到上一个代际
```

- 每次 `switch` 生成一个新的 system profile（`/nix/var/nix/profiles/system-<N>-link`）, 引导菜单里就是一代。
- 回滚不需要重新构建: store 里的旧路径还在, 切软链接即可 —— 这也是为什么 `/nix` 分区通常建议留足空间。
- 旧代际由 `nix-collect-garbage -d` 清理; 系统侧可以声明 `nix.gc.automatic = true;` 定期清理。
- 排查: `systemctl status`、`journalctl -u <unit>`、`nixos-version`、`nix log <path>`。

### 5.4 flakes 化的 NixOS 与 home-manager

flake 化之后, 整机配置也是一个输出:

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs }: {
    nixosConfigurations.desktop = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [ ./configuration.nix ];
    };
  };
}
```

```bash
sudo nixos-rebuild switch --flake .#desktop
sudo nixos-rebuild switch --flake github:me/nixos-config#desktop
```

`home-manager` 把同一套模块机制下移到用户级（dotfiles、用户级 systemd 服务、按用户安装的包）; 它既可作为 NixOS 模块引入, 也可独立用于 macOS。

### 5.5 状态与可写目录

NixOS 并不阻止你往根分区写文件, 但系统状态不由那些文件决定: `/nix/store` 只读, `/etc` 是生成出来的软链集合, 手改会在下一次 `switch` 时被覆盖或提示冲突。需要跨代际保留的东西要显式放到可写位置 —— 对 Yukino 来说就是 `~/.yukino`（`config.yaml`、`yukino.db`、`sessions/`）。「根目录用 tmpfs + 只保留白名单路径」的临时化方案（impermanence）就建立在这个前提上。

## 六、Yukino 的 flake

### 6.1 三个平台与两个 CLI

`flake.nix` 用 `genAttrs` 为 `aarch64-linux`、`x86_64-linux`、`aarch64-darwin` 生成相同的输出。输入指向 `nixos-26.11pre1119549.d5cc68339997` 的 tarball，`flake.lock` 记录 URL 和 `narHash`。

| 输出（省略系统名）                    | 实际目标                                                           |
| ------------------------------------- | ------------------------------------------------------------------ |
| `packages.default`、`packages.yukino` | 由 `nix/yukino.nix` 构建的 Node CLI                                |
| `packages.yukino-go`                  | 由 `nix/yukino-go.nix` 构建的 Go CLI，接收上面的 `yukino` 作为输入 |
| `apps.default`、`apps.yukino-go`      | 分别运行对应包的 `bin/yukino`                                      |
| `checks.yukino-go`                    | 直接引用 Go 包，构建时也会验证它依赖的 Node 包                     |

### 6.2 nix/pnpm.nix: 自举固定版本的 pnpm

`yukino.nix` 从根 `package.json` 的 `packageManager` 字段取出 `pnpm@12.29.0`, 去掉前缀后传给 `pnpm.nix`; 后者直接从 npm registry 拉官方预编译单文件:

```nix
platforms = {
  aarch64-linux  = { suffix = "linux-arm64-musl"; hash = "sha512-..."; };
  x86_64-linux   = { suffix = "linux-x64-musl";   hash = "sha512-..."; };
  aarch64-darwin = { suffix = "darwin-arm64";     hash = "sha512-..."; };
};
```

- 包名是 `@pnpm/exe.<suffix>`, 用 `fetchurl` 抓 tarball 并按平台校验 `hash`, 因此 pnpm 版本与 lockfile 由同一份仓库元数据决定, 不受 nixpkgs 里 pnpm 版本漂移影响。
- `stdenvNoCC` + `dontStrip = true`: 这是已编译好的二进制, 再 strip 会破坏它。
- `install -Dm755 pnpm "$out/bin/pnpm"` 只装一个可执行文件; `passthru.nodejs-slim = nodejs-slim_24` 把配套 Node 暴露给 nixpkgs 的 pnpm 钩子。
- `meta.platforms = builtins.attrNames platforms`: Nix 包的平台清单从这里读取，需与 flake 的 `forSystems` 保持一致, `yukino.nix` 里 `meta.platforms = pnpm.meta.platforms` 复用它。

### 6.3 nix/yukino.nix: 从源码构建与包装

构建脚本分四步: **收窄源码 → 预取依赖 → 构建 → 安装并包装**。

```nix
src = lib.fileset.toSource {
  root = srcRoot;
  fileset = lib.fileset.unions [
    (srcRoot + "/.npmrc")
    (srcRoot + "/package.json")
    (srcRoot + "/pnpm-lock.yaml")
    (srcRoot + "/pnpm-workspace.yaml")
    (srcRoot + "/packages/yukino/package.json")
    (srcRoot + "/packages/yukino/src")
    (srcRoot + "/packages/yukino/tsconfig.build.json")
    (srcRoot + "/packages/yukino/tsconfig.json")
    (srcRoot + "/packages/yukino/tsup.config.ts")
  ];
};
```

- **收窄源码**: 这些路径组成 Node 包的源码输入。单独修改集合外的文档不会改变这个输入。
- **版本从源码读**: `lib.importJSON` 读 `packages/yukino/package.json` 的 `version`（当前 `0.0.31`）与 `description` / `homepage`, 版本号只有一处。
- **预取依赖**: `pnpmWorkspaces = [ "${packageJson.name}..." ]` 是 pnpm 的 filter 语法（该包及其依赖）, `fetchPnpmDeps` 据此把 lockfile 对应的 tarball 全部抓进 store, 用固定输出哈希 `sha256-fCVPMbminlDPWl8FEAGpQ/QKfQ+da6USxGSYIePLWJU=` 校验; `fetcherVersion = 5` 标记抓取器版本。构建阶段因此可以完全离线。
- **构建**: `pnpm --filter @yukino.js/yukino run build` 走仓库自己的 `tsup` 配置, 产出 `dist/`。`env.HUSKY = "0"` 关掉 husky 的 prepare 钩子（store 里没有 `.git`）, `pnpm_config_offline = "true"` 让任何漏抓的依赖立刻报错而不是联网。
- **安装**: 先删除根目录和 CLI 包的 `node_modules`, 再 `pnpm --filter ... install --offline --frozen-lockfile --ignore-scripts --prod` 只装生产依赖, 在 `$out/lib/yukino/` 下保留根 `node_modules` 和 `packages/yukino/{dist,package.json}`。若 CLI 目录有自己的 `node_modules`，也会一并复制。
- **包装**: 不依赖 shebang, 用 `nodejs-slim_24` 直接跑入口, 并把 `bash` 与 `node` 追加进 `PATH`:

```nix
makeWrapper ${lib.getExe nodejs-slim_24} "$out/bin/yukino" \
  --add-flags "$packageDir/${packageJson.bin.yukino}" \
  --suffix PATH : ${lib.makeBinPath [ bash nodejs-slim_24 ]}
```

安装后先检查 `--version` 和 `--help`，再从安装目录导入 `dist/lib/index.js`。自检将 `npm_config_arch` 设为 `missing` 并清空 `PATH`，验证 `GrepTool` 仍能搜索包名、`BashTool` 能执行含 `rg` 的管道、`processImage` 能将单像素 GIF 转成 1×1 PNG。

### 6.4 Go CLI 如何复用浏览器资源

`nix/yukino-go.nix` 用 `buildGoModule` 构建 `apps/yukino` 下的 `cmd/yukino`。版本从 `apps/yukino/LATEST` 读取，Go 依赖由 `vendorHash` 校验。两个包当前都报告 `0.0.31`，版本来源各自独立。

```mermaid
flowchart LR
    TS["packages/yukino"] --> Node["Node 包"]
    Node --> Web["dist/browser/dist"]
    Web --> Copy["postConfigure 替换 remote/browser/dist"]
    Go["apps/yukino"] --> Copy
    Copy --> Bin["构建 cmd/yukino"]
```

Go 包的 `postConfigure` 会先删除构建目录内的 `remote/browser/dist`，再复制 Node 包中的浏览器产物。因此修改浏览器前端会影响两种 CLI。Go 的 `checkPhase` 在 `./cmd/yukino` 和 `./remote` 中筛选 CLI、调用参数、更新参数、流式 JSON 契约和浏览器测试。安装后还会对照 `LATEST` 检查版本并运行 `--help`。

## 七、用法

### 7.1 运行与安装

从仓库根目录执行以下命令。版本检查无需配置模型凭据。

```bash
nix run . -- --version
nix run .#yukino-go -- --version
nix build --no-link -L .#yukino
nix build --no-link -L .#yukino-go
nix flake check --no-write-lock-file
```

两个包都提供 `bin/yukino`。在同一个 profile 中选择 `nix profile add .#yukino` 或 `nix profile add .#yukino-go` 其一。要检查安装后的可执行文件，可在仓库根目录按 `nix/README.md` 使用两个独立的 profile。以下检查无需模型凭据。

```sh
profile_dir=$(mktemp -d)
nix profile add --profile "$profile_dir/node" --no-write-lock-file .#yukino
nix profile add --profile "$profile_dir/go" --no-write-lock-file .#yukino-go
"$profile_dir/node/bin/yukino" --version
"$profile_dir/go/bin/yukino" --version
```

Go 包的构建还会使用 TypeScript 包提供的浏览器资源。因此检查 Go 版本的构建失败时，也需要查看前端资源的构建日志。

### 7.2 在 NixOS 上声明式安装

flake 的输出可以被 NixOS 配置直接引用, 安装从此写进系统声明:

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  inputs.yukino.url = "github:hangtiancheng/yukino-code";

  outputs = { self, nixpkgs, yukino, ... }: {
    nixosConfigurations.desktop = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        ({ pkgs, ... }: {
          environment.systemPackages = [ yukino.packages.${pkgs.system}.default ];
        })
      ];
    };
  };
}
```

需要 Go 版时，将示例中的 `yukino.packages.${pkgs.system}.default` 换成 `yukino.packages.${pkgs.system}.yukino-go`。使用 Home Manager 时，把选中的包放进 `home.packages`。更新引用的 Yukino 提交时，在消费该输入的配置仓库执行 `nix flake update yukino`，再重新构建系统或用户环境。

## 八、维护与排障

### 8.1 依赖哈希

先用 `nix build --no-link -L .#yukino` 单独验证 Node 包。若失败发生在 pnpm 依赖抓取阶段，核对锁文件和 `nix/yukino.nix` 的 `pnpmDeps.hash`。若 Node 包成功而 Go 模块抓取失败，检查 `nix/yukino-go.nix` 的 `vendorHash`。

确认依赖变更符合预期后，将对应字段临时设为 `lib.fakeHash`，构建相应包，核对报错中的 `got:` 值并填回该字段。重新构建，再执行 `nix flake check --no-write-lock-file`。

### 8.2 升级 nixpkgs 与 pnpm

- **升级 nixpkgs**: 改 `flake.nix` 里 tarball URL 的快照名与提交, 再 `nix flake update` 重写 lock（tarball 输入不会自己前进）。
- **升级 pnpm**: 改根 `package.json` 的 `packageManager` 后, `nix/pnpm.nix` 里三个平台的 `hash` 都要重算 —— 同一条 fakeHash + 构建 + 读取 `got:` 的流程。
- **升级 Node**: `nodejs-slim_24` 在两处出现（`yukino.nix` 的 `nativeBuildInputs` / `makeWrapper` 与 `pnpm.nix` 的 `passthru`）, 换版本时同步改。

### 8.3 常见报错

| 症状                                       | 原因                                                          | 处理                                                                         |
| ------------------------------------------ | ------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `hash mismatch in fixed-output derivation` | lockfile 或依赖内容变了, 声明哈希没跟上                       | 先定位失败的推导式，再按 8.1 检查对应哈希                                    |
| 构建期提示离线且缺少某个包                 | `pnpmWorkspaces` 的 filter 没覆盖到该依赖                     | 调整 filter 或补齐 fileset 后重算哈希                                        |
| pnpm 相关 hash 不匹配                      | `packageManager` 版本变了, `pnpm.nix` 仍是旧哈希              | 重算对应平台的 tarball 哈希                                                  |
| `nix develop` 里缺少开发工具               | flake 未声明 `devShells`                                      | 检查默认包的 `nativeBuildInputs`，额外工具需单独提供                         |
| 在 Intel Mac 上 `nix build` 失败           | flake 未声明 `x86_64-darwin`, `pnpm.nix` 也没有该平台 tarball | 改用 npm 或 install.sh                                                       |
| `yukino --version` 与预期不符              | 运行的包或版本来源有误                                        | 分别用 `nix run` 指定输出，核对 Node 包的 `package.json` 与 Go 包的 `LATEST` |

## 怎么确认运行的是哪一个 yukino

Node 和 Go 两个 flake 输出都提供 `bin/yukino`, 直接执行命令会受 PATH 顺序影响. 在仓库根目录分别运行

```sh
nix run .#yukino -- --version
nix run .#yukino-go -- --version
nix flake show
```

前两条显式选择包, 最后一条检查当前系统暴露的输出. 比较构建结果时还要保留 flake.lock 和本地源码版本
