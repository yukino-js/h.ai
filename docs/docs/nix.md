---
title: "Nix 与 NixOS: 纯函数式包管理、声明式系统与 Yukino 的 flake 交付"
description: "从 /nix/store 的输入寻址与闭包讲到 Nix 语言、flakes 的输入锁与纯评估, 再到 NixOS 的模块系统、nixos-rebuild 与代际回滚; 并以 yukino-code 仓库根目录新引入的 flake.nix、nix/package.nix、nix/pnpm.nix 为例, 逐层拆解一个 pnpm + Node CLI 如何被 Nix 从源码构建、包装成可直接运行的产物"
local_path: "$HOME/github/yukino-code"
local_commit: "e7407224e7456589b15e30d4b38b8e0bef3a906a"
---

:::note[事实基线]

工具链与 NixOS 部分按 Nix 2.x + flakes（`nix-command` / `flakes` 实验特性）的现行语义与 NixOS unstable `26.11` 快照撰写, 命令与目录约定均可在任何 NixOS 安装中核对; 仓库部分依据 `$HOME/github/yukino-code` 仓库根目录在 `e7407224e74` 的 `flake.nix`、`flake.lock`、`nix/package.nix`、`nix/pnpm.nix`、`nix/README.md` 与 `README.md` 撰写, 文中引用的代码、哈希与平台列表都取自该检出。

最新源码入口见[`flake.nix`](https://github.com/hangtiancheng/yukino-code/blob/main/flake.nix)、[`nix/package.nix`](https://github.com/hangtiancheng/yukino-code/blob/main/nix/package.nix)、[`nix/pnpm.nix`](https://github.com/hangtiancheng/yukino-code/blob/main/nix/pnpm.nix)、[`nix/README.md`](https://github.com/hangtiancheng/yukino-code/blob/main/nix/README.md)

:::

Nix 常被当成「又一个包管理器」, 但它真正改变的是**软件从哪里来**: 每个包是一个纯函数调用的结果, 输入（源码、依赖、编译参数、甚至环境变量）决定输出, 输出落在只读的 `/nix/store` 里、路径由输入哈希命名。NixOS 则是把这套机制从「装软件」推到「装整台系统」的 Linux 发行版: 内核、systemd 单元、`/etc` 下的配置、引导项全部由一份声明生成, 每次变更产生一个可回滚的**代际**。

这篇从 Nix 的存储模型讲到 NixOS 的模块系统, 再落到本仓库的实际用法: `yukino-code` 仓库根目录新引入的 flake 把 `packages/yukino` 这个 pnpm monorepo 里的 Node CLI 从源码构建成三个平台的产物, 不依赖 npm 全局安装, 也不要求 NixOS。

**主线一览**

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

- `/nix/store/<hash>-<name>-<version>`: 一个包实例。哈希是推导式（derivation）输入的 SHA-256 的 base32 形式, 32 个字符。
- `/nix/store/<hash>.drv`: 推导式本身, 一份描述「用什么、怎么构建」的 AST; `nix derivation show` 可以直接看。
- **闭包**（closure）: 从某个路径出发递归收集全部运行时引用。装一个 `yukino`, 实际拉进 store 的是 node、bash、pnpm 以及它们各自的依赖。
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
  versions = [ "0.0.28" "0.0.29" ];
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

本 flake 没有 `devShells`, `nix develop .` 退回默认 package 的构建环境: `nix/package.nix` 的 `nativeBuildInputs` 里有 `nodejs-slim_24` 与 `pnpm`, 因此可以直接在里面跑 workspace 检查（`pnpm --filter @yukino.js/yukino happy:fix`）。`nix/README.md` 给出把这些验证搬进 Docker 的完整流程: `nixos/nix` 镜像加一份 compose 服务, `git archive` 把提交灌进容器, 再依次跑 `nix flake check`、`nix build`、`nix run . -- --version` 与 `nix develop` 下的 workspace 检查, 全程不需要 provider 凭据。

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

## 六、Yukino 的 flake: 逐层拆解

仓库根目录新增了三个文件: `flake.nix`（入口）、`nix/package.nix`（构建 `packages/yukino`）、`nix/pnpm.nix`（自举固定版本的 pnpm）。目标是「从源码构建 CLI」, 而不是把 npm 上的 `dist` 再打包一次。

### 6.1 flake.nix: 三平台输出

```nix
{
  description = "Yukino terminal coding agent";

  inputs.nixpkgs.url = "tarball+https://releases.nixos.org/nixos/unstable/nixos-26.11pre1119549.d5cc68339997/nixexprs.tar.xz";

  outputs = { self, nixpkgs }:
    let
      forSystems = nixpkgs.lib.genAttrs [ "aarch64-linux" "x86_64-linux" "aarch64-darwin" ];
    in {
      packages = forSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          yukino = pkgs.callPackage ./nix/package.nix { srcRoot = ./.; };
        in { inherit yukino; default = yukino; });

      apps = forSystems (system: {
        default = {
          type = "app";
          program = "${self.packages.${system}.yukino}/bin/yukino";
          meta.description = "Yukino terminal coding agent";
        };
      });
    };
}
```

几个值得注意的选择:

- **输入用 tarball 而不是 `github:NixOS/nixpkgs`**: URL 里直接带 NixOS unstable 的快照名与 nixpkgs 提交 `d5cc68339997`, 等价于钉死一份 nixexprs。省掉 git 克隆与分支解析, 适合 CI 与快速冷启动; 代价是 `nix flake update` 不会自动前进到更新的快照 —— 升级要改 URL 再刷新 lock。`flake.lock` 里该节点的 `lastModified` 是固定常量 `315532800` 而非下载时间, 因此 lock 与抓取时刻无关。
- **`genAttrs` 生成平台矩阵**: 三个平台 `aarch64-linux`、`x86_64-linux`、`aarch64-darwin`。没有 `x86_64-darwin`（Intel Mac）, 也没有 Windows; 这三个正好是 `nix/pnpm.nix` 里有预编译 pnpm 的平台。
- **`packages` + `apps` 双输出**: `packages.<system>.yukino` 可直接构建; `apps.<system>.default` 让 `nix run .` 能执行 `$out/bin/yukino`。
- **`callPackage ... { srcRoot = ./.; }`**: `bash`、`makeWrapper`、`nodejs-slim_24`、`pnpmConfigHook`、`fetchPnpmDeps`、`stdenvNoCC`、`lib` 由 nixpkgs 自动注入, `srcRoot` 是唯一显式参数 —— 因为构建脚本要去仓库根目录找 lockfile 与 workspace 配置。

### 6.2 nix/pnpm.nix: 自举固定版本的 pnpm

`package.nix` 从根 `package.json` 的 `packageManager` 字段取出 `pnpm@12.29.0`, 去掉前缀后传给 `pnpm.nix`; 后者直接从 npm registry 拉官方预编译单文件:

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
- `meta.platforms = builtins.attrNames platforms`: 平台清单只有一处定义, `package.nix` 里 `meta.platforms = pnpm.meta.platforms` 复用它。

### 6.3 nix/package.nix: 从源码构建与包装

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

- **收窄源码**: 只有这些文件进 store。文档、其它 package、测试改动不会改变源码哈希, 也就不会让缓存失效。
- **版本从源码读**: `lib.importJSON` 读 `packages/yukino/package.json` 的 `version`（当前 `0.0.29`）与 `description` / `homepage`, 版本号只有一处。
- **预取依赖**: `pnpmWorkspaces = [ "${packageJson.name}..." ]` 是 pnpm 的 filter 语法（该包及其依赖）, `fetchPnpmDeps` 据此把 lockfile 对应的 tarball 全部抓进 store, 用固定输出哈希 `sha256-kPA8dx2...` 校验; `fetcherVersion = 5` 标记抓取器版本。构建阶段因此可以完全离线。
- **构建**: `pnpm --filter @yukino.js/yukino run build` 走仓库自己的 `tsup` 配置, 产出 `dist/`。`env.HUSKY = "0"` 关掉 husky 的 prepare 钩子（store 里没有 `.git`）, `pnpm_config_offline = "true"` 让任何漏抓的依赖立刻报错而不是联网。
- **安装**: 先删掉 dev 依赖的 `node_modules`, 再 `pnpm --filter ... install --offline --frozen-lockfile --ignore-scripts --prod` 只装生产依赖, 然后把 `node_modules` 与 `packages/yukino/{dist,package.json}` 复制到 `$out/lib/yukino/`。
- **包装**: 不依赖 shebang, 用 `nodejs-slim_24` 直接跑入口, 并把 `bash` 与 `node` 追加进 `PATH`:

```nix
makeWrapper ${lib.getExe nodejs-slim_24} "$out/bin/yukino" \
  --add-flags "$packageDir/${packageJson.bin.yukino}" \
  --suffix PATH : ${lib.makeBinPath [ bash nodejs-slim_24 ]}
```

- **安装后自检**: `doInstallCheck = true`, 断言 `yukino --version` 等于 `package.json` 的版本、`yukino --help` 正常退出。版本号写错或入口丢失会在构建期失败, 而不是等用户运行。
- **平台**: `meta.platforms` 复用 `pnpm.meta.platforms`, 与 flake 的平台矩阵一致。

### 6.4 一次构建的完整链路

```mermaid
sequenceDiagram
  participant U as nix build / nix run
  participant F as flake.nix
  participant P as nix/package.nix
  participant N as nix/pnpm.nix
  participant S as /nix/store
  U->>F: 求值 packages 输出
  F->>P: callPackage { srcRoot }
  P->>N: callPackage { version = 12.29.0 }
  N->>S: fetchurl @pnpm/exe.(suffix) + 校验 hash
  P->>S: fileset.toSource 收窄源码
  P->>S: fetchPnpmDeps 预取 lockfile 依赖
  P->>P: pnpm --filter build (tsup)
  P->>P: 离线重装生产依赖 + makeWrapper
  P->>P: installCheck: --version / --help
  S-->>U: $out/bin/yukino
```

## 七、用法

### 7.1 运行与安装

在仓库根目录（启用 flakes 后）:

```bash
nix run . -- --version        # 构建并运行
nix profile add .#yukino      # 装进当前用户 profile
nix build --no-link .         # 只构建, 不建 result 软链
```

`nix run . -- --version` 里的 `--` 之后才是传给 `yukino` 的参数。首次运行会下载 nixpkgs 快照、prefetch 全部依赖并编译 TypeScript, 耗时远大于后续命中缓存的运行。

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

- 用 `home-manager` 时换成 `home.packages = [ yukino.packages.${pkgs.system}.default ];`。
- 运行期状态在 `~/.yukino`, 属于用户数据, 与系统代际无关; 需要备份时只备份这个目录。
- 包装脚本只往 `PATH` 里加了 `bash` 与 `node`。Yukino 调用的外部命令（`git`、`gh`（`/review`）、`rg`、以及 Linux 侧 OS 沙箱依赖的 `bwrap`）要由运行环境提供, 在 NixOS 上装进 `environment.systemPackages` 即可。
- `yukino update` 的自更新走 npm 全局目录, 对 flake 安装不生效; 升级方式是 `nix flake update yukino` 更新该输入, 再 `nixos-rebuild switch`。

### 7.3 与 npm / install.sh 的边界

| 维度     | `npm install -g` / install.sh | flake                                   |
| -------- | ----------------------------- | --------------------------------------- |
| 运行时   | 宿主 Node（22.19+ / 24+）     | 固定的 `nodejs-slim_24`                 |
| 依赖来源 | 发布到 npm 的 `dist`          | 仓库源码 + lockfile                     |
| 安装位置 | 全局 npm 目录                 | `/nix/store`, 由 profile 引用           |
| 自更新   | `yukino update`               | 重新构建（`nix flake update`）          |
| 适用平台 | 更广（含 Windows）            | Linux x86-64/ARM64、macOS Apple Silicon |
| 离线复现 | 需要 registry 可达            | prefetch 后可完全离线                   |

## 八、维护与排障

### 8.1 依赖哈希

`fetchPnpmDeps` 与 `fetchurl` 都是固定输出推导式: 抓回来的内容哈希必须与声明一致。依赖变动后:

1. 把 `nix/package.nix` 里的 `pnpmDeps.hash` 改成 `lib.fakeHash`;
2. 执行 `nix build -L .`;
3. 报错里给出 `got: sha256-...`, 用它替换 `lib.fakeHash`。

### 8.2 升级 nixpkgs 与 pnpm

- **升级 nixpkgs**: 改 `flake.nix` 里 tarball URL 的快照名与提交, 再 `nix flake update` 重写 lock（tarball 输入不会自己前进）。
- **升级 pnpm**: 改根 `package.json` 的 `packageManager` 后, `nix/pnpm.nix` 里三个平台的 `hash` 都要重算 —— 同一条 fakeHash + 构建 + 读取 `got:` 的流程。
- **升级 Node**: `nodejs-slim_24` 在两处出现（`package.nix` 的 `nativeBuildInputs` / `makeWrapper` 与 `pnpm.nix` 的 `passthru`）, 换版本时同步改。

### 8.3 常见报错

| 症状                                       | 原因                                                                                       | 处理                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `hash mismatch in fixed-output derivation` | lockfile 或依赖内容变了, 声明哈希没跟上                                                    | 按报错的 `got:` 更新 `pnpmDeps.hash`                                           |
| 构建期提示离线且缺少某个包                 | `pnpmWorkspaces` 的 filter 没覆盖到该依赖                                                  | 调整 filter 或补齐 fileset 后重算哈希                                          |
| pnpm 相关 hash 不匹配                      | `packageManager` 版本变了, `pnpm.nix` 仍是旧哈希                                           | 重算对应平台的 tarball 哈希                                                    |
| `nix develop` 里想拿到 devShell 专属工具   | 本 flake 没有 `devShells`, 只回退到默认 package 的构建环境 (含 `nodejs-slim_24` 与 `pnpm`) | 用它跑 workspace 检查即可; 需要额外工具时加 `devShells.default` 或 `nix shell` |
| 在 Intel Mac 上 `nix build` 失败           | flake 未声明 `x86_64-darwin`, `pnpm.nix` 也没有该平台 tarball                              | 改用 npm 或 install.sh                                                         |
| `yukino --version` 与预期不符              | 源码 `packages/yukino/package.json` 的版本没跟着发布改                                     | 改版本后重算 `pnpmDeps.hash`（源码哈希变了）                                   |
| 沙箱开启后每条 Bash 命令报错               | 运行环境缺 `bwrap`（Linux）或 seatbelt 不可用（macOS）                                     | 补齐 `bubblewrap` 等依赖后再开 `/sandbox`                                      |

## 九、取舍与适用边界

- **从源码构建而非打包 `dist`**: 换来可审计、可离线、与 lockfile 严格对齐; 代价是首次构建要跑 pnpm 安装与 tsup, 比下载 npm tarball 慢。
- **三平台矩阵**: 只覆盖 Linux x86-64/ARM64 与 macOS Apple Silicon, 换来的是不用维护 Intel Mac 与 Windows 的构建分支; 那两类用户仍走 npm、install.sh 与 install.ps1。
- **手写 pnpm 自举**: 版本与 lockfile 完全同步, 但要为每个平台维护一个哈希, 升级 pnpm 时三处一起改。
- **tarball 输入**: 冷启动快、lock 稳定, 但 nixpkgs 不会随 `nix flake update` 前进, 需要人工改 URL。
- **NixOS 不是前提**: flake 在 macOS 与任意 Linux 上都能用; NixOS 只是让「安装」变成系统声明的一部分。把 NixOS 当交付目标时, 真正的收益是整机可回滚与配置进 Git, 而不是装一个 CLI。

---

**延伸阅读**: [Yukino Code 总览](./yukino/index.md) · [What is an Agent](./yukino/what-is-an-agent.md) · [Docker: 容器原理](./docker.md) · [Kubernetes 架构与排障](./k8s.md) · [站点维护与发布](./site-maintenance.md)
