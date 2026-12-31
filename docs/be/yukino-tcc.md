---
title: "tcc: 日志先行的 Try/Confirm/Cancel 事务管理器"
description: "解析 components/tcc: TCCComponent/TXStore 契约、getStatus 超时推断、Try 并发落日志、8 worker 恢复循环、指数退避与 MySQL+redis_lock 参考实现"
local_path: "$HOME/github/yukino.go/components/tcc"
local_commit: "d4025a3fc05d7f1e45aa2cee8dbf4611db78c55d"
---

:::note[事实基线]

`$HOME/github/yukino.go/components/tcc` · `d4025a3fc05d`

源码入口 · [`example/txstore.go`](https://github.com/hangtiancheng/yukino.go/blob/main/components/tcc/example/txstore.go)、[`example/example_test.go`](https://github.com/hangtiancheng/yukino.go/blob/main/components/tcc/example/example_test.go)、[`example/dao/tx_record.go`](https://github.com/hangtiancheng/yukino.go/blob/main/components/tcc/example/dao/tx_record.go)

**行为验证** · [`example/tcc_component_test.go`](https://github.com/hangtiancheng/yukino.go/blob/main/components/tcc/example/tcc_component_test.go)

`TestEmptyCancelAndInterruptedConfirm` 检查示例组件在没有预留记录时可以确认取消。若确认阶段写状态失败，首次调用必须返回错误，随后重试成功才返回 ACK。

:::

```mermaid
flowchart TB
    T[Transaction ctx reqs] --> V[校验组件 ID 非空且不重复]
    V --> C[TXStore CreateTX 先落日志]
    C --> P[并发 Try 每个结果立即 TXUpdate]
    P -->|任一 Try 失败| Z[cancel 上下文通知其余 Try]
    P --> A[脱离原 context 的新 context]
    Z --> A
    A --> G[getStatus 推导终态]
    G -->|hanging| W[监控循环稍后重试]
    G -->|successful| CF[逐组件 Confirm 后 TXSubmit true]
    G -->|failure| CN[逐组件 Cancel 后 TXSubmit false]
    M[后台监控 run] --> L[TXStore Lock 租约 Timeout+1s]
    L --> H[GetHangingTXs + 8 worker 并发推进]
```

:::danger[Confirm/Cancel 必须幂等]

恢复循环会对未完成事务反复重放 Confirm 或 Cancel, 直到每个响应都带 ACK 且 `ComponentID`/`TXID` 与请求一致。非幂等的二阶段实现会在重试中不断产生副作用, 这是 TCC 落地最常见的错误。

:::

TCC (Try-Confirm-Cancel) 把一次分布式事务拆成三阶段: Try 预留并冻结资源, Confirm 提交预留, Cancel 释放预留。困难不在正常路径, 而在协调者在 Try 与 Confirm 之间崩溃时如何收场。`components/tcc` (module `components/tcc`, `go.mod` 声明 `go 1.26.0`) 的答案是把事务日志作为第一公民: 在任何网络调用发生前先落日志, 每个参与方的 Try 结果即时持久化, 崩溃后由后台监控循环重放未完成事务推进到终态。

## 一、契约层: 参与方与存储

`component.go` 定义参与方契约:

```go
type TCCReq struct {
    ComponentID string         `json:"componentID"`
    TXID        string         `json:"txID"`
    Data        map[string]any `json:"data"`
}

type TCCResp struct {
    ComponentID string `json:"componentID"`
    ACK         bool   `json:"ack"`
    TXID        string `json:"txID"`
}

type TCCComponent interface {
    ID() string
    Try(ctx context.Context, req *TCCReq) (*TCCResp, error)
    Confirm(ctx context.Context, txID string) (*TCCResp, error)
    Cancel(ctx context.Context, txID string) (*TCCResp, error)
}
```

`Confirm`/`Cancel` 只接收事务 ID, 不接收业务数据——业务数据应由参与方按 `txID` 找回自己冻结的资源。`tx_store.go` 定义存储契约:

```go
type TXStore interface {
    CreateTX(ctx context.Context, components ...TCCComponent) (txID string, err error)
    TXUpdate(ctx context.Context, txID, componentID string, accept bool) error
    TXSubmit(ctx context.Context, txID string, success bool) error
    GetHangingTXs(ctx context.Context) ([]*Transaction, error)
    GetTX(ctx context.Context, txID string) (*Transaction, error)
    Lock(ctx context.Context, expireDuration time.Duration) error
    Unlock(ctx context.Context) error
}
```

`model.go` 定义请求与状态模型。`RequestEntity{ComponentID, Request}` 是调用方入口 (JSON tag 分别为 `componentName` 与 `request`); `TXStatus` 与 `ComponentTryStatus` 各有 `hanging`/`successful`/`failure` 三态。`Transaction` 包含 `TXID`、`Components []*ComponentTryEntity`、`Status`、`CreatedAt`。

注册中心 `tcc_register.go` 用 `RWMutex` 保护 `map[string]TCCComponent`: nil 组件、空 ID、重复 ID 都会被拒绝。

## 二、状态推导: getStatus 的超时推断

终态不是直接存储的, 而是从组件 Try 结果推导 (`model.go` 的 `getStatus(createdBefore time.Time)`):

1. 任一组件 `TryFailure` → `TXFailure`。
2. 有非 `TrySuccessful` 的组件, 且 `CreatedAt.Before(createdBefore)` → `TXFailure`。这是**超时推断失败**, 防止资源预留因协调者反复失联而永久泄漏。
3. 有未决组件但未超时 → `TXHanging`, 监控循环跳过。
4. 全部成功 → `TXSuccessful`。

调用方传入的 `createdBefore` 是 `time.Now().Add(-t.opts.Timeout)`, 因此判定窗口完全由 `WithTimeout` 控制 (默认 5 秒)。

## 三、事务主流程

`TXManager.Transaction(ctx, reqs...)` 的步骤:

1. 校验 manager/opts/txStore/ctx 非 nil, 且 ctx 未取消。
2. 用 `context.WithTimeout(ctx, Timeout)` 派生 `ctx2`。
3. `getComponents`: 拒绝空请求、空 ComponentID、重复 ComponentID, 再从注册中心解析组件; 数量不匹配返回错误。
4. `txStore.CreateTX(ctx2, components...)` —— 日志先于任何 Try 调用落盘。
5. `twoPhaseCommit(ctx2, txID, entities)`, 返回 `(txID, committed, err)`——committed 是二阶段实际推进成功的布尔值, 错误会回传给调用方。

`twoPhaseCommit` 的并发模型:

- 用 `context.WithCancel(ctx)` 派生 Try 阶段 context, 直接以 `wg.Go` 并发执行所有 `Try` (不再套一层 goroutine), 每个 Try 使用 `&TCCReq{ComponentID, TXID, Data: entity.Request}`。`Try`/`Confirm`/`Cancel` 都经 `callComponent` 包装, 组件 panic 被 `recover` 成 `component panicked: %v` 错误, 当作该组件失败处理。
- `accepted` 要求 `err == nil`、Try context 未取消、响应非 nil、`ACK == true`、`ComponentID` 与 `TXID` 匹配; 任一条件不满足即 `cancel()` 通知其余 Try 并记日志。
- 无论接受与否, 每个 Try 结果都立即调用 `TXUpdate`, 且使用 `context.WithTimeout(context.WithoutCancel(ctx), Timeout)` 的新 context, 确保即使 Try 阶段被取消, 日志也能写完; `TXUpdate` 失败记入 `updateErrors[i]` 并同样 `cancel()`。
- `wg.Wait()` 等齐全部 Try 与日志写入后, 在 `context.WithTimeout(context.WithoutCancel(ctx), Timeout)` 的新 context 中 `GetTX` 读回日志 (校验记录非空且 TXID 一致, 否则报 `unexpected transaction record`), 再执行 `advanceTransaction(ctx, tx, componentEntities)`——它会先 `validateComponents` 校验日志里的组件 ID 非空、不重复, 且与本次传入的 `ComponentEntities` 一一对应 (数量与 ID 都要匹配), 防止推进一条被篡改或错配的事务; 恢复循环走的 `advanceProgress` 则以 `expected = nil` 跳过对应性检查。
- 返回值是 `(committed, errors.Join(updateErrors..., err))`: Try 全部成功不代表 Confirm 或日志提交成功, committed 以二阶段实际结果为准, 日志写入与推进错误都会回传。

## 四、推进逻辑 advanceProgress

`advanceProgress(ctx, tx)` 返回 `(bool, error)`: 先校验 tx 非 nil、`TXID` 非空、`Components` 非空 (否则 `invalid transaction`), 已是终态 (`TXSuccessful`/`TXFailure`) 的事务直接返回对应布尔值; 再用 `getStatus(now - Timeout)` 推导状态, `TXHanging` 返回 `(false, nil)`。否则:

- `TXSuccessful`: 对 `tx.Components` 逐个从注册中心取组件, 调用 `Confirm(ctx, tx.TXID)`, 全部成功后 `TXSubmit(ctx, txID, true)`。
- `TXFailure`: 改为调用 `Cancel`, 最后 `TXSubmit(ctx, txID, false)`。

每个响应都必须 `resp != nil && resp.ACK && resp.ComponentID == component.ComponentID && resp.TXID == tx.TXID`, 否则返回 `component: %s ack failed`。组件取不到时直接返回注册中心的错误 (`component id: %s not existed`)。

## 五、后台监控与退避

`NewTXManager` 在 `txStore != nil` 时启动 `run` goroutine; `Stop()` 取消 context 并等待 `done`。`run` 的节奏:

1. 上一轮无错误则 `tick = MonitorTick`; 有错误则 `tick = backOffTick(tick)`, 即翻倍并封顶在 `MonitorTick << 3` (8 倍)。成功后恢复配置周期。
2. 到点后创建 `context.WithTimeout(t.ctx, Timeout)` 的监控 context, 调用 `txStore.Lock(monitorCtx, Timeout+1*time.Second)`。拿不到锁就跳过本轮且 `err = nil` (多半是别的实例在干活, 不算错误)。
3. `GetHangingTXs` → `batchAdvanceProgress`, 用 8 个 worker 消费事务通道并发推进; 单个事务出错不影响整批, 但会被收集用于退避。
4. 释放锁用 `context.WithoutCancel(monitorCtx)`, 避免扫描超时取消连带导致释放失败。

`option.go` 默认值: `WithTimeout` 5 秒, `WithMonitorTick` 10 秒。注意 `txStore == nil` 时不会启动恢复循环, 适合只做测试或只跑主流程的场景。

## 六、参考实现: MySQL 日志 + redis_lock 互斥

`example/` 目录给出可运行的组合:

- `example/dao/tx_record.sql` 定义 `tx_record` 表: `id` 自增主键, `status` (hanging/successful/failure), `component_try_statuses` JSON, 以及 `created_at`/`updated_at`/`deleted_at` 与 `idx_status` 索引。
- `example/dao/tx_record.go` 的 `TXRecordPO.TableName()` 返回 `tx_record`; `UpdateComponentStatus` 走 `LockAndDo`, 后者在 GORM 事务中用 `clause.Locking{Strength: "UPDATE"}` 做 `SELECT ... FOR UPDATE` 行锁。组件 Try 状态只允许从 `hanging` 单向迁移到 `successful`/`failure`, 同状态重复提交直接返回 nil。
- `example/txstore.go` 的 `MockTXStore` 实现 `TXStore`: `CreateTX` 把所有组件的 Try 状态初始化为 `hanging` 并写入 JSON 列; `TXSubmit` 同样走 `LockAndDo` 并校验终态互斥——已判 failure 不能再提交 success, 反之亦然; `Lock` 经 `lockFactory` (默认 `redis_lock.NewRedisLock`) 对 `pkg.BuildTXRecordLockKey()` 加锁, 租约秒数向上取整 (`int64((expireDuration-1)/time.Second)+1`), 已持有监控锁时返回 `redis_lock.ErrAlreadyHeld`; `Unlock` 复用 `Lock` 时存下的同一个锁对象释放, 无锁可释时返回 `redis_lock.ErrLockLost`。
- `example/example_test.go` 需要环境变量 `TCC_TEST_MYSQL_DSN` 与 `TCC_TEST_REDIS_ADDR`, 否则跳过; 测试注册三个组件并跑一次完整事务。

:::warning[这是仓库内第二条 redis_lock 依赖]

`example/txstore.go` 直接 import `components/redis_lock`, 用锁保护多协调者的监控循环; 事务日志本身落在 MySQL。核心包 `tcc` 不依赖 redis_lock, `TXStore.Lock/Unlock` 由使用方注入实现。另一条 redis_lock 依赖在 `components/consistent_hash/redis`。

:::

## Cancel 比 Try 先到怎么办

网络超时只能说明调用方没拿到结果. Cancel 到达时可能还没有预留记录, 随后迟到的 Try 又可能把资源冻结

检查同一个事务号的三种顺序, Cancel → Try、Try → Cancel → Cancel、Try → Confirm 中断后再次 Confirm. 每次都核对事务状态和实际冻结余额. 空回滚与中断恢复见 [`TestEmptyCancelAndInterruptedConfirm`](https://github.com/hangtiancheng/yukino.go/blob/main/components/tcc/example/tcc_component_test.go) 对应的测试逻辑

## 七、适用场景与边界

适合:

- 跨多个微服务、需要最终一致且可补偿的业务, 例如"下单扣库存 + 冻结余额"。
- 参与方能为每个 `txID` 提供可重复的预留/提交/释放语义。

不适合:

- 参与方无法提供预留语义的场景, 此时 Saga 更合适。
- 强一致事务: 终态达成前数据处于"已预留未提交"中间态, 所有读取方都必须理解这个状态。
- 长时间运行的业务: 默认 5 秒超时会把未决事务判为 failure 并取消, 长事务需要调大 `WithTimeout` 且确保监控锁租约覆盖恢复过程。

## 八、真实使用片段

`README.md` 的参与方实现:

```go
func (p *PaymentComponent) ID() string { return "payment" }
func (p *PaymentComponent) Try(ctx context.Context, req *tcc.TCCReq) (*tcc.TCCResp, error) {
    // Freeze the funds under req.TXID; safe to retry.
    return &tcc.TCCResp{ComponentID: p.ID(), TXID: req.TXID, ACK: true}, nil
}
func (p *PaymentComponent) Confirm(ctx context.Context, txID string) (*tcc.TCCResp, error) {
    // Idempotently commit the frozen funds.
    return &tcc.TCCResp{ComponentID: p.ID(), TXID: txID, ACK: true}, nil
}
```

启动管理与发起事务:

```go
manager := tcc.NewTXManager(txStore,
    tcc.WithTimeout(30*time.Second),
    tcc.WithMonitorTick(3*time.Second),
)
defer manager.Stop()
_ = manager.Register(paymentComponent)
txID, ok, err := manager.Transaction(ctx,
    &tcc.RequestEntity{ComponentID: "payment", Request: map[string]any{"amount": 42}},
)
```

`example/example_test.go` 的真实调用形态一致, 只是组件 ID 为 `componentA`/`componentB`/`componentC`, `Request` 里放 `biz_id`。测试命令由 `makefile` 提供 `make cover`, 也可直接 `go test -v -coverprofile=codecov.report -covermode=atomic ./...`。

## 九、源码索引

本文引用的源码文件 (均相对于组件目录):

| 路径                                                    | 用途                                     |
| ------------------------------------------------------- | ---------------------------------------- |
| `README.md`                                             | 模式说明、API 表与状态模型               |
| `component.go`                                          | `TCCReq`/`TCCResp`/`TCCComponent`        |
| `model.go`                                              | `RequestEntity`、状态常量、`getStatus`   |
| `tx_store.go`                                           | `TXStore` 接口                           |
| `option.go`                                             | `WithTimeout`/`WithMonitorTick` 及默认值 |
| `tcc_register.go`                                       | 组件注册中心                             |
| `tx_manager.go`                                         | 主流程、Try 并发、恢复循环与退避         |
| `example/txstore.go`                                    | MySQL + redis_lock 参考实现              |
| `example/dao/tx_record.sql`、`example/dao/tx_record.go` | 表结构与行锁状态迁移                     |
| `example/example_test.go`                               | 端到端集成片段                           |
| `example/tcc_component.go`、`example/interfaces.go`     | 示例参与方与锁抽象                       |
