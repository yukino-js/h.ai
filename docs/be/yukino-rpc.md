---
title: "yukino_rpc 技术笔记"
description: "yukino_rpc 自研 Go RPC 框架: 二进制线协议、单连接多路复用、Future 异步模型、服务端流式 RPC、熔断限流负载均衡与 etcd 服务发现"
local_path: "$HOME/github/yukino.go/libs/yukino_rpc"
local_commit: "d4025a3fc05d7f1e45aa2cee8dbf4611db78c55d"
---

:::note[事实基线]

`$HOME/github/yukino.go` · `d4025a3fc05d`

源码入口 · [`pkg/rpc/client.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_rpc/pkg/rpc/client.go)、[`pkg/rpc/server.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_rpc/pkg/rpc/server.go)、[`internal/protocol/message.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_rpc/internal/protocol/message.go)、[`pkg/rpc/stream_test.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_rpc/pkg/rpc/stream_test.go)

:::

```mermaid
sequenceDiagram
    participant U as 调用方
    participant C as Client
    participant T as TCPConnection
    participant S as Server
    U->>C: InvokeAsync 返回 Future
    C->>T: 写帧 RequestID 1
    T->>S: 复用单连接发送
    S-->>T: 响应帧 RequestID 1
    T-->>C: 按 RequestID 唤醒 Future
    C-->>U: Wait 或回调取结果
```

:::tip[读图要点]

**单连接多路复用**依赖 Header 里的 <u>RequestID</u> 做路由键, 响应可以乱序返回; _Future_ 把异步结果封装成可等待对象, 是治理管线与传输层之间的契约。

:::

yukino_rpc 是一个自研的 Go RPC 框架, 对外 API 对齐 grpc-go 的使用习惯, 底层使用自定义的 TCP 二进制协议。它在一条 TCP 连接上实现请求多路复用, 提供 Future 形式的异步调用、服务端流式 RPC、连接池、三态熔断、令牌桶限流、三种负载均衡策略以及基于 etcd v3 的服务注册与发现。本文面向需要理解 RPC 框架内部机制、评估自研协议取舍, 或准备在此基础上二次开发的工程师, 覆盖线协议、传输层、异步模型、服务端反射分发、治理组件与容错语义。etcd 与 gRPC 的通用机制不在本文展开, 见[中间件与可观测性](./opentelemetry.md)。

## 定位与分层架构

框架把"对外稳定契约"与"内部可重构实现"彻底分开: 公开包只做类型别名与门面转发, 全部实现放在 `internal/` 下, 借助 Go 编译器对 `internal` 目录的导入限制, 保证外部用户只能依赖公开契约。

| 层次                                                          | 职责                                                                        |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `pkg/rpc`                                                     | 公开门面: `Server`、`ClientConn`、`Dial`、`NewServer`、类型别名、codec 标识 |
| `pkg/api`                                                     | 示例服务 (Arith/Arith2) 与消息类型                                          |
| `internal/server`                                             | Accept 循环、反射方法分发、流式处理、优雅关闭                               |
| `internal/client`                                             | 注册模式调用管线: 限流 → 发现 → 熔断 → 连接池 → 发送                        |
| `internal/transport`                                          | TCP 连接封装、帧缓冲、请求多路复用、Future、流连接、连接池                  |
| `internal/protocol`                                           | 二进制帧编解码、Magic 校验、Header 序列化                                   |
| `internal/codec`                                              | Codec 注册表、JSON/Protobuf 实现、Gzip 压缩                                 |
| `internal/breaker` `internal/limiter` `internal/load_balance` | 熔断、限流、负载均衡                                                        |
| `internal/registry`                                           | etcd v3 注册、发现、Watch                                                   |
| `internal/stream`                                             | `ServerStream`/`ClientStream` 接口定义, 避免包间耦合                        |

`internal/stream` 之所以单独成包, 是因为服务端需要用 `ServerStream` 接口做反射类型匹配, 客户端需要用 `ClientStream` 作为流调用返回类型; 若把接口定义在 server 或 client 包, 就会产生不必要的互相导入。独立的接口包让 server、client 与 `pkg/rpc` 三方都只依赖接口, 而 transport 层的 `ClientStreamConn` 可以隐式实现 `ClientStream` 而不必导入它。

```text
        pkg/rpc (类型别名 / Dial / NewServer)
        |                             |
  internal/server              internal/client
  反射分发 / 流式             熔断 / 限流 / LB / 连接池
        |                             |
        +-------------+---------------+
                      |
              internal/transport
        TCPConnection / TCPClient / Future / Stream / Pool
                      |
               internal/protocol
              Header + Message (二进制帧)
                      |
                internal/codec
              JSON / Protobuf / Gzip
```

## 公开 API 能力面

公开门面通过类型别名 (type alias) 而非类型定义暴露内部类型, 因此 `rpc.Future` 与 `transport.Future` 是同一个类型, 用户可以直接调用其全部导出方法 (`Done`、`Wait`、`WaitWithContext`、`WaitWithTimeout`、`GetResult`、`GetResultWithContext`、`OnComplete`、`DoneChan`、`IsDone`)。

| 类别     | 内容                                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| 类型别名 | `CodecType`、`Registry`、`Instance`、`LoadBalancer`、`Future`、`ServerStream`、`ClientStream`                         |
| Codec    | `CodecJSON`、`CodecProto` (包级变量, 取值为 codec 类型 1 与 2)                                                        |
| 工厂     | `NewRegistry(endpoints)`                                                                                              |
| 服务端   | `NewServer(opts...)`、`Register(name, service)`、`Serve(lis)`、`GracefulStop()`、`Stop()`                             |
| 客户端   | `Dial(target, opts...)`、`Invoke(ctx, service, method, args, reply)`、`InvokeAsync(...)`、`NewStream(...)`、`Close()` |

`ServerStream` 只含 `Send(msg any) error` 与 `Context()`, `ClientStream` 只含 `Recv(msg any) error` 与 `Context()`。`NewServer` 在内部选项构造失败时直接 panic; 除此之外服务端与客户端可配置项都很少, 治理参数目前是硬编码的:

| 选项                   | 适用对象 | 说明                                                             |
| ---------------------- | -------- | ---------------------------------------------------------------- |
| `WithCodec(t)`         | 服务端   | 默认 codec, 默认 JSON, 可切 Protobuf                             |
| `WithTimeout(d)`       | Dial     | 每次调用的超时, 默认 5s                                          |
| `WithDialCodec(t)`     | Dial     | 请求与响应使用的 codec, 每请求写入 Header                        |
| `WithRegistry(reg)`    | Dial     | 启用 etcd 发现模式, 此时 `target` 被忽略                         |
| `WithLoadBalancer(lb)` | Dial     | 注册模式下的负载均衡策略, 传 nil 会被忽略, 回退默认 `RoundRobin` |

## 线协议

每一帧的布局固定为 10 字节前缀加两段变长载荷:

```text
+--------+-----------+---------+------------------+---------------+
| Magic  | HeaderLen | BodyLen |  Header (JSON)   |  Body (bytes) |
| 2 byte |  4 byte   | 4 byte  |     N byte       |     M byte    |
+--------+-----------+---------+------------------+---------------+
  0x1234    大端 uint32  大端 uint32   长度 N            长度 M
```

| 字段                    | 取值                            | 作用                                                         |
| ----------------------- | ------------------------------- | ------------------------------------------------------------ |
| `Magic`                 | `0x1234`                        | 帧同步与脏数据跳过                                           |
| `HeaderLen` / `BodyLen` | uint32 大端                     | 描述后续两段长度                                             |
| `Header`                | 始终 JSON                       | 控制信息: 请求 ID、服务名、方法名、错误、codec、压缩、流标志 |
| `Body`                  | 由 codec 决定, 帧体经 Gzip 压缩 | 业务载荷                                                     |

Header 结构承载的控制字段如下:

| 字段                         | 类型            | 含义                                     |
| ---------------------------- | --------------- | ---------------------------------------- |
| `RequestID`                  | uint64          | 连接内单调递增, 多路复用的路由键         |
| `ServiceName` / `MethodName` | string          | 服务端反射分发依据                       |
| `Error`                      | string          | 非空表示错误响应或流错误                 |
| `CodecType`                  | byte            | 1=JSON, 2=Protobuf; 0 表示跟随服务端默认 |
| `Compression`                | byte            | 0=不压缩, 1=Gzip                         |
| `StreamFlag`                 | byte, omitempty | 0=unary, 1=流数据, 2=流结束, 3=流错误    |

Header 之所以不随 Body 切换 codec, 有三个原因: 一是自举问题, Header 要携带 `CodecType` 告诉对端 Body 的编码方式, 若 Header 也用 Protobuf, 双端必须在毫无协商信息时就 Header 编码达成一致; 二是可调试性, JSON Header 可以直接人工阅读; 三是收益小, Header 通常只有上百字节, 而 Body 可能是 KB 到 MB 级, 紧凑编码的收益应留给 Body。`StreamFlag` 使用 `omitempty`, unary 帧不会带上该字段, 略微减小 Header。

编码与解码前都经 `protocol.PacketSize(headerLen, bodyLen)` 校验: 头部超过 `maxHeaderSize = 64 KiB` 或线上的 body 超过 `maxWireBodySize = codec.MaxBodySize + 1 MiB` (为不可压缩的 gzip 负载留出框架开销) 即拒绝 `RPC packet too large`; 解码出的 body 超过 `codec.MaxBodySize = 16 MiB` 返回 `codec.ErrBodyTooLarge`, 编码侧对更大的 body 同样直接报错, 避免在传输层缓冲整个超大 payload。 Magic 不匹配报 `invalid magic number`, 数据不足报 `data too short` / `incomplete packet`。

帧同步由 `PacketBuffer` 负责。它是 TCP 字节流之上的粘包/拆包处理器, 读取逻辑分四步: 循环丢弃前导字节直到缓冲区以 Magic 开头 (恢复被脏数据破坏的同步); 不足 10 字节则返回 nil 等待更多数据; 解析长度后若帧体不完整也返回 nil; 否则拷贝出完整帧并推进缓冲区。外层 `TCPConnection.Read` 每次从 `bufio.Reader` (4096 字节) 补充数据, 直到 `PacketBuffer` 能产出一帧为止。

## 编解码与压缩

Codec 通过全局工厂注册表实现插件化: `Register(type, factory)` 在重复注册或工厂为 nil 时 panic, `New(type)` 对未注册类型返回 `codec: type %d not registered`。JSON (Type=1) 与 Protobuf (Type=2) 在各自 `init()` 中注册。Protobuf codec 在 `Marshal`/`Unmarshal` 内部做 `v.(proto.Message)` 断言, 普通 struct 会返回 `proto codec: not proto.Message`, 因此使用 Protobuf 时请求与响应必须是 `.proto` 生成的结构体。

压缩同样是注册表结构, 默认只注册 Gzip。`RegisterCompressor` 虽然导出, 但其参数是未导出的 `compressor` 接口 (方法 `compress`/`decompress` 均为小写), 外部包无法实现, 因此当前实际上不可扩展。

发送路径硬编码 `Compression: CompressionGzip`: unary 请求、unary 响应、错误响应、限流响应、流数据/流结束/流错误帧全部默认 Gzip。这简化了配置, 对大载荷有明显带宽收益; 代价是小载荷 (几十字节) 下 Gzip 头与压缩开销可能让帧变大, 且每帧一次 gzip writer/reader 的 CPU 开销在高 QPS 下不可忽略, 目前无法通过配置关闭。

## 传输层与多路复用

`TCPConnection` 封装 `net.Conn`、`bufio.Reader` 和 `PacketBuffer`。`Write` 调用 `WriteContext`，后者用容量为 1 的 `writeLock` 通道串行化整帧写入。等待写权限时也监听 `ctx.Done()`，排队中的写者可以独立取消。

持有写权限后，`context.AfterFunc` 在取消时把 socket 写截止时间设为当前时刻。若回调已启动，退出前会等待回调完成并清除截止时间，再释放写权限，避免下一帧继承已过期的 deadline。`Close` 对底层 `*net.TCPConn` 调用 `SetLinger(0)`。

`TCPClient` 在单条连接上实现多路复用, 核心状态是:

| 字段      | 类型            | 作用                                       |
| --------- | --------------- | ------------------------------------------ |
| `seq`     | `atomic.Uint64` | 递增分配请求 ID, 从 1 开始                 |
| `pending` | `sync.Map`      | `RequestID -> *Future`, unary 响应路由     |
| `streams` | `sync.Map`      | `RequestID -> *ClientStreamConn`, 流帧路由 |
| `closed`  | `atomic.Int32`  | 关闭标志                                   |

发送时先分配 `RequestID`, 把 Future 或流连接以 ID 为键存入对应 map, 再写帧; 唯一的 `readLoop` goroutine 持续读帧, 按 `Header.StreamFlag` 分用: 流数据推入对应流连接的缓冲 channel, 流结束/流错误以 `LoadAndDelete` 摘除流并触发终结信号, unary 响应从 `pending` 取出并 `Done`。错位帧也有兜底: 流帧若命中 `pending` 中的 unary Future, 会以 `rpc: received stream for unary call` 错误将其 `Done`; unary 帧在 `pending` 找不到时回退查 `streams`, 以 `Header.Error` (为空则用 `rpc: received unary response for stream`) 终结对应流。多个 goroutine 可以并发发起调用, 各自拿到独立 Future, 所有响应由同一个 readLoop 分用, 避免每请求一个 goroutine。

有两个容易忽略的竞态处理:

- `SendAsyncWithCodec` 与 `SendStream` 在 `Store` 之后都会再次检查 `closed`; 若连接在此期间已被关闭 (shutdown 已遍历过 pending/streams), 就主动删除刚存入的条目并返回 `connection closed`, 否则该 Future/流永远不会被解决, 调用者永久阻塞。写帧失败时同样会删除条目并触发 `fail` 关闭整个连接。
- 条目清理不依赖响应到达: `SendAsyncContext` (替代原 `SendAsyncWithCodec`, 多接收调用方 ctx) 给 Future 设置 `release` 钩子, `Done` 时 (含超时看门狗触发的 `Done`) 自动从 `pending` 删除该条目, 超时的 Future 不会在 map 里残留; `SendStream` 用 `context.AfterFunc(stream.Context(), ...)` 在流上下文结束 (取消或终结) 时删除 `streams` 条目, 已关闭/写失败路径还会先 `Cancel` 流再删除。
- `shutdown` 用 `closed.CompareAndSwap(0, 1)` 保证只执行一次, 然后关闭连接、遍历 `pending` 逐个 `Done(nil, err)`、遍历 `streams` 逐个 `Error(err)`。由于 `Future.Done` 与流终结自身幂等, readLoop 已经完成的响应与 shutdown 的补刀不会冲突。这保证连接断开时所有阻塞在 `Wait`/`GetResult`/`Recv` 的调用者都能返回。

`ConnectionPool` 按地址维护一组 `TCPClient`。所有调用点都传 `maxActive=1`, 即每个地址只保留一条连接、所有请求多路复用; 构造签名 `NewConnectionPool(addr, maxIdle, maxActive)` 中的 `maxIdle` 被接受却从未存储或使用, 实际只有 `maxActive` 生效。`Acquire` 在持锁状态下拨号 (`net.Dialer{Timeout: 5s}` 的 `DialContext(ctx, ...)`), 并在发现死连接时从切片中剔除、按住 round-robin 游标继续找可用连接, 找不到才重新拨号。对已 `Close` 的池调用 `Acquire` 返回 `connection pool closed`。`ctx` 除入口的非阻塞检查外还会传入拨号过程, 调用者取消或超时能中断正在进行的拨号。剩余的已知瓶颈是: 拨号期间 `mu` 一直被持有, 目标不可达时所有并发 Acquire 会串行等待, 最坏情况是 N 个调用者各等一次 5 秒 (或各自的 ctx 截止时间)。

## Future 异步调用模型

`Future` 是连接无关的异步句柄, 支持阻塞等待、带上下文等待、超时等待、完成回调与直接反序列化。`Done` 的幂等性是整套机制的基础:

```go
func (f *Future) Done(res []byte, err error) {
    f.mu.Lock()
    if f.complete {
        f.mu.Unlock()
        return
    }
    f.res, f.err, f.complete = res, err, true
    if f.release != nil { f.release(); f.release = nil }
    callbacks := f.onComplete
    f.onComplete = nil
    close(f.done)
    f.mu.Unlock()

    for _, fn := range callbacks { fn(err) }
}
```

需要幂等的典型场景有三类: 客户端超时后调用 `Done(nil, DeadlineExceeded)`, 之后迟到的服务端响应再次 `Done`; 连接断开触发 shutdown 遍历, 而 readLoop 可能已经处理过该响应; 异步看门狗定时器与正常响应同时到达, 两个 goroutine 竞争 `Done`, 只有第一个生效。`onComplete` 是回调切片, 同一个 Future 可注册多个回调, 完成时逐个执行; `release` 钩子由 `TCPClient` 注入, 在 `Done` 时把自身从 `pending` 表删除。`done` channel 在锁内关闭, 回调在锁外执行, 避免回调内部 (例如断路器加锁) 与 Future 锁形成死锁; `OnComplete` 在 Future 已完成时会立即以最终错误执行回调, 不会丢失。

`GetResult` 系列方法在 `f.err == nil` 时用 Future 携带的 codec 直接 `Unmarshal(f.res, reply)`, 请求方无需关心线上编码; 该路径不对空 Body 做短路。成功响应的 Body 总是经过服务端 Marshal (grpc 风格的 typed nil 响应会被序列化为 `null`, 见服务端一节), 因此正常路径不会出现空 Body 解码失败。

异步调用不再启动看门狗 goroutine, 而是用 `callCtx, cancel := context.WithTimeout(ctx, c.timeout)` 派生调用上下文, 以 `context.AfterFunc(callCtx, ...)` 在超时或取消时 `future.Done(nil, callCtx.Err())`, 并在 Future 完成回调里 `stop()` 探针、`cancel()` 释放上下文; 这样 ctx 取消与超时统一为 `callCtx.Err()`。同步 `Invoke` 用 `context.WithTimeout` 包裹发送与等待, 两种模式的收尾语义一致: 注册模式的 `Client.Invoke` 与静态模式的 `invokeStatic` 都会在 `GetResultWithContext` 返回错误且 `ctx.Err() != nil` 时主动 `future.Done(nil, ctx.Err())`, 既驱动断路器统计 (注册模式下, 调用方取消走 `RecordCancellation`——半开状态下让出探测位而不计失败, 只有真正的服务错误才 `RecordFailure`), 又使后续迟到的响应成为幂等 no-op, 同时经 `release` 钩子清理 `pending` 条目。

## 服务端

服务端每个连接一个 `Handle` goroutine: 循环阻塞读帧, 先过令牌桶限流 (超限直接回写 `rate limit exceeded` 错误帧并继续读循环), 再按 `ServiceName` 查表并交给反射分发的 `Process`。`Register` 只往 `services` map 写服务实例, 方法签名的合法性在调用时而非注册时校验, 因此注册一个形状不合法的服务不会报错, 直到客户端实际调用才返回 `unsupported method signature`。

反射分发按优先级匹配三种签名:

| 签名                | 形状                                              | 匹配要点                                                                           |
| ------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| grpc-go 风格 (推荐) | `Method(ctx context.Context, req *T) (*R, error)` | 两个输入、两个输出, 入参 0 实现 Context, 入参 1 与出参 0 为指针, 出参 1 实现 error |
| net/rpc 风格        | `Method(req *T, reply *R) error`                  | 两个输入、一个输出, 入参 0 为指针且出参实现 error, 入参 1 不实现 ServerStream      |
| 服务端流            | `Method(req *T, stream ServerStream) error`       | 形状同上, 但入参 1 实现 ServerStream                                               |

流签名匹配先用 `Implements(serverStreamType)` 判断, 再用 `reflect.TypeOf(ss).AssignableTo(secondParam)` 校验内部 `*serverStream` 能否直接赋给用户声明的接口类型, 通过后以 `*serverStream` 原值作为参数 (不再做 `reflect.Value.Convert`)。两个约束叠加, 业务侧自定义接口的方法集必须与 `ServerStream` 完全一致 (`Send` 与 `Context` 缺一不可): 更窄 (如只声明 `Send`) 通不过 `Implements` 判断, 最终返回 `unsupported method signature`; 更宽 (声明额外方法) 通不过 `AssignableTo` 校验, 返回 `unsupported stream type: <接口类型>` 错误, 不会 panic。

调用时先用 `reflect.New` 分配请求对象, `len(body) > 0` 才反序列化 (空 body 跳过), 再用 `safeCall` 执行。`safeCall` 用 `defer` + `recover` 把业务 panic 转成 `handler panic: <value>` 错误, 通过 `Header.Error` 写回客户端, 连接处理 goroutine 继续服务后续请求, 因此单个请求的 panic 不会拖垮进程。

grpc-go 风格的成功路径把 `results[0].Interface()` (保留声明的指针类型, 含 typed nil) 交给 codec 序列化, `Process` 对结果无条件 `Marshal`, 不再跳过 nil。若 handler 返回 `(*R)(nil), nil`, JSON 模式下 typed nil 序列化为 `null`, 客户端 `GetResult` 对 `null` 反序列化不报错, reply 保持零值; net/rpc 风格同样回传 `reply.Interface()` (reply 由 `reflect.New` 分配, 恒非 nil)。

Codec 协商完全由客户端驱动: 每次请求在 `Header.CodecType` 中声明期望 codec, 服务端优先用它来解码请求并编码响应 (含流帧); `CodecType == 0` 时才回退到 `WithCodec` 设定的服务端默认 codec, 而 `pkg/rpc` 客户端总会显式带上自己的 codec 类型 (默认 JSON=1), 所以服务端默认值实际只对自定义客户端生效。Header 始终 JSON, 因此 `WithDialCodec(CodecProto)` 的客户端可以透明地与默认 JSON 的服务端通信, 只要类型实现了 `proto.Message`。响应帧不回写 `CodecType`, 客户端用自己发送时携带的 codec 解码。

单连接上的并发语义值得注意: unary 请求是串行处理的, `Process` 同步执行 handler 并写回响应后才回到读循环, 因此一个耗时 10 秒的 unary handler 会阻塞该连接上后续所有 unary 请求; 流式请求则在独立 goroutine 中运行 (由连接的 `streamWg` 通过 `WaitGroup.Go` 追踪), `Process` 立即返回继续读循环, 因此流不会阻塞同连接上的其它请求。连接退出时 `defer` 的 LIFO 顺序保证先 `streamWg.Wait()` 等所有流完成, 再关闭连接。

服务端用 `conn.Context()` 调用 handler: handler 侧的 `ctx` 随连接关闭而取消, 但与单个客户端请求的生命周期仍无绑定, 客户端单次调用的取消与超时不会传播到服务端。响应写回失败时服务端会经 `writeError` 向同一连接补发一条带原 `RequestID` 的错误响应, 让客户端 Future 以错误而非超时结束。

两种关闭方式的差异:

| 维度         | `GracefulStop`                                  | `Stop`                        |
| ------------ | ----------------------------------------------- | ----------------------------- |
| 新连接       | 关闭 listener, 不再 Accept                      | 同左                          |
| 空闲连接     | `SetReadDeadline(now)` 中断阻塞读, 连接自然退出 | `conn.Close()` 强制关闭 (RST) |
| 进行中请求   | 等待完成                                        | 不等待                        |
| 流式 handler | 等待 `streamWg` 完成                            | 不等待                        |
| 返回时机     | 所有 handler 完成后                             | 关闭连接后立即返回            |

`GracefulStop` 的流程是: `beginShutdown` (只执行一次: 关闭 `closing` 信号与 listener) → `serveWg.Wait` 等 Accept 循环退出 → 给所有连接设 `SetReadDeadline(time.Now())` 打断空闲读 → `wg.Wait` 等所有连接 goroutine (含流) 完成 → 停止限流器。`SetReadDeadline(now)` 让空闲连接立即退出, 而正在处理请求的连接会在 handler 返回后的下一次 Read 才退出。`Stop` 在 `GracefulStop` 之后调用仍然有效, 因为只有 listener 关闭受 `sync.Once` 保护; `Serve` 在已关闭的服务器上调用会直接关掉传入的 listener 并返回 nil。

## 流式 RPC

框架只支持服务端流 (server streaming), 协议中 `StreamFlag` 的四个取值全部用于服务端到客户端方向, 没有定义客户端发送流数据的 codepoint。这覆盖了"服务端推送多条消息"的常见场景, 同时把协议复杂度压到最低。

服务端流的生命周期: 客户端发送一个携带服务名与方法名的 unary 请求帧 (StreamFlag=0); 服务端匹配到流签名后构造 `serverStream`, 在独立 goroutine 中运行业务 handler; 业务代码循环 `Send`, 每个消息编码为一帧 `StreamFlag=StreamData`; handler 正常返回后框架发送 `StreamEnd` 空帧, 返回 error (或 panic 被 `safeCall` 恢复) 则发送 `StreamError` (错误写入 Header.Error)。流帧沿用该请求协商出的 codec, Protobuf 客户端拿到的是 Protobuf 流帧。

客户端侧 `ClientStreamConn` 用带缓冲 channel 解耦 readLoop 与业务消费:

| 元素     | 设计                                                                                |
| -------- | ----------------------------------------------------------------------------------- |
| 数据缓冲 | `chan streamFrame`, 容量 64                                                         |
| 终结信号 | 独立的 `termCh`, 由 `sync.Once` 保证只关闭一次                                      |
| 终结错误 | `termErr`, 取值 `io.EOF` 或具体错误                                                 |
| 上下文   | 由调用方 ctx 派生 `WithCancel`, 支持提前取消; 终结 (`End`/`Error`) 时也会取消该 ctx |

终结状态为什么要走带外的 `termCh` 而不是往数据 channel 里塞特殊帧: 当 64 个数据帧填满缓冲后, 若把 `End()`/`Error()` 也写成对同一 channel 的发送, readLoop 会被阻塞, 进而阻塞该连接上所有其它请求与流的分用。`close(termCh)` 是非阻塞的, 无论缓冲是否已满都能立即送达; `Push` 本身也同时 select `ctx.Done()` 与 `termCh`, 流被取消或终结后迟到的数据帧不会卡死 readLoop。

`Recv` 实现了 drain-before-terminal 语义: 先非阻塞尝试取一帧 (快速路径), 再阻塞等待; 由于终结也会取消派生 ctx, 阻塞分支统一落在 `ctx.Done()` 上, 此时先检查 `termCh`: 已终结则再尝试从缓冲里取一帧, 只有确实取不到才返回 `termErr`; 未终结 (纯调用方取消) 则返回 `ctx.Err()`。drain 是必要的, 因为 readLoop 虽然按序先 Push 数据帧再 End, 但数据帧可能仍停留在 channel 缓冲中; 若一看到终结信号就返回 EOF, 已到达的数据帧会丢失。

流式调用的断路器统计 (仅注册模式) 由 `observedStream` 装饰器完成: `Recv` 返回 `io.EOF` 记成功, 调用方取消走 `RecordCancellation` 而不计入失败, 其它错误记失败, `sync.Once` 保证每个流最多记录一次。`observeStream` 还用 `context.AfterFunc(s.Context(), ...)` 兜底: 调用方在最后一次 `Recv` 之前直接放弃流时, 流上下文结束也会触发一次记录。

分发阶段的流错误现在能被正确送达: 服务端在分发阶段失败时 (服务不存在、方法不存在、签名不匹配、请求体解码失败、限流拒绝) 统一以 unary 错误帧 (StreamFlag=0) 回写, 客户端 readLoop 对这类帧先查 `pending`, 找不到对应 Future 时回退查 `streams` 表, 以 `Header.Error` 终结对应流 (错误文本为空则用 `rpc: received unary response for stream`), 流的 `Recv` 随即返回该错误, 不再无限阻塞。业务 handler 启动之后的错误不受影响, 它们走 `StreamError` 帧正确终结流。

## 客户端治理管线

注册模式下每次 `Invoke`/`InvokeAsync`/`NewStream` 都经过同一条管线:

```text
1. limiter.Allow()                              失败 -> "rate limit exceeded"
2. registry.DiscoverContext(ctx) + lb.Select    失败 -> "no instance available" / 空地址
3. codec.Marshal(args)                          失败 -> 直接返回错误 (尚未过断路器)
4. breaker.Allow()  [key = service|addr]        失败 -> "circuit breaker open"
5. pool.Acquire(ctx)   每个地址一个连接池, 失败 -> RecordFailure
6. TCPClient.SendAsyncContext / OpenStream       失败 -> recordOutcome (取消不计失败)
7. future.OnComplete -> breaker.RecordSuccess / RecordFailure / RecordCancellation
```

发现与拨号共用一个 `context.WithTimeout(ctx, c.timeout)` 派生的 acquireCtx: 首次发现的 etcd Get 受调用方截止时间约束 (watch 仍挂在 Registry 自己的根 ctx 上), 拨号也经 `DialContext` 受其约束。`Client` 带 `closed atomic.Bool` 标志, `Close` 后再调用会在 `getAddr` 处直接返回 `connection pool closed`, 懒创建的池也会被关闭。

静态模式与注册模式的差异:

| 维度     | 静态模式 (带 target 的 Dial) | 注册模式 (WithRegistry)          |
| -------- | ---------------------------- | -------------------------------- |
| 寻址     | 固定 target 地址             | etcd 发现 + 负载均衡             |
| 限流     | 无                           | 客户端令牌桶 (10000/s)           |
| 熔断     | 无                           | 三态断路器                       |
| 负载均衡 | 无 (单地址)                  | RoundRobin / Random / WeightedRR |
| 连接管理 | 单个连接池                   | 每地址一个池 (`sync.Map` 懒创建) |
| 实现     | 直接操作 transport           | 委托 `internal/client.Client`    |

断路器的三态机如下, 参数硬编码为窗口 10、失败率阈值 0.6、打开后等待 5s:

```text
           失败率 >= 60% 且窗口已满
  Closed -------------------------> Open
    ^                                |
    | 探测成功                       | openTimeout (5s) 过期
    |                                v
    +--------------------------- HalfOpen
                                     |
                                     | 探测失败
                                     v
                                    Open
```

Closed 状态累计成功与失败计数, 窗口满 (`success + failure >= 10`) 时若失败率不低于 0.6 则转 Open, 否则清零开始新一轮统计 (成功与失败记录都会触发这个窗口判定)。Open 状态拒绝请求且忽略成败记录, 超过 5s 后下一次 `Allow` 转 HalfOpen 并放行一个探测请求, `halfOpenProbe` 标志确保同一时刻只有一个探测者, HalfOpen 期间的其余请求全部拒绝; 探测成功转 Closed 并清零, 失败转回 Open 重新计时。所有状态转换由单个 `sync.Mutex` 保护。

令牌桶 `TokenBucket` 实际上是固定窗口限流器: 初始 tokens 等于 rate, 后台 goroutine 每秒用 ticker 把 tokens 重置为 rate, `Allow` 只是加锁减一, `Stop` 经 `sync.Once` 关闭后台 goroutine。它不是按时间平滑补充, 因此窗口边界理论峰值可达 2x burst。服务端与注册模式客户端统一传 10000, 未通过选项暴露。

三种负载均衡策略:

| 策略         | 同步方式                   | 适用场景              | 注意点                                                                          |
| ------------ | -------------------------- | --------------------- | ------------------------------------------------------------------------------- |
| `RoundRobin` | `atomic.Uint64`, 无锁      | 实例配置均匀          | 第一次从 index 0 开始                                                           |
| `Random`     | `sync.Mutex` + `rand.Rand` | 实例多、统计均匀即可  | `rand.Rand` 非并发安全, 必须加锁; 种子取当前纳秒时间                            |
| `WeightedRR` | `sync.Mutex`               | 实例配置不均匀 (混部) | 按切片下标匹配 weights, 要求 `len(list) == len(weights)`, 权重和为 0 时返回零值 |

这三个策略都定义在 `internal/load_balance` 中, 公开门面只别名了 `LoadBalancer` 接口, 没有重新导出它们的构造函数。因此注册模式客户端要么接受默认的轮询, 要么自行实现 `Select([]rpc.Instance) rpc.Instance` 并经 `WithLoadBalancer` 注入; 内置的 `Random` 与 `WeightedRR` 对包外不可达。所有策略对空列表返回零值 `Instance{}`, 由 `getAddr` 转成 `load balancer returned empty address` 错误。

`WeightedRR` 使用平滑加权轮询 (Nginx 算法): 构造时把负权重钳制为 0, 每轮把 weights 累加到 currentWeight, 选最大者, 再把它减去总权重, 从而产出平滑交错的比例分配。它与 etcd Registry 组合时的顺序问题已被修复: `Registry.copyInstances` 从 `map[string]Instance` 构建切片后按 `Addr` 字典序排序 (`slices.SortFunc`) 再返回, 每次 `Discover` 的实例顺序稳定, `weights[i]` 与实例的对应关系不会因 map 迭代顺序随机而漂移。

`InvokeAsync`/`InvokeStream` 把 `codec.Marshal(args)` 提前到 `breaker.Allow()` 之前: 序列化失败直接返回错误, 此时尚未通过断路器, 不存在"过了 `Allow` 却不计入窗口"的统计盲区。其余失败路径 (Acquire 失败、写帧失败、超时、响应错误) 都能被断路器统计到。

## 服务注册与发现

`Registry` 基于 etcd v3 客户端构建, `NewRegistry` 的 `DialTimeout` 固定为 5s。注册基于租约: `Register(service, instance, ttl)` 先 `Grant(ttl)` 拿到租约, 再以 `/github.com/hangtiancheng/yukino.go/libs/yukino_rpc/services/<service>/<addr>` 为 key、租约 ID 写入实例地址, 最后启动 `KeepAlive` 并派一个 goroutine 排空续约 channel 以维持租约。需要注意, 这里的续约 goroutine 在 channel 关闭后直接退出, 没有重新 `Grant` 的逻辑: 若 etcd 抖动或网络分区导致续约失败, 实例 key 会在 TTL 到期后消失且不会自动恢复, 属于当前实现的可靠性缺口。

发现采用"全量 + Watch"的标准模式: `Discover` 委托 `DiscoverContext(context.Background(), service)`, 后者用带前缀的 `Get` 拉取该服务全部实例与 revision —— 这次初始查询受调用方 ctx 约束 (Registry 关闭时经 `context.AfterFunc` 联动取消), 后续 watch 则挂在 Registry 自己的根 ctx 上; 快照在写锁内双检后写入 `map[addr]Instance` 缓存并启动 `watch(service, key, rev)`, 之后命中缓存即返回按地址排序的防御性拷贝。Watch 以 `WithRev(rev+1)` 从快照之后增量监听, 对 PUT 事件以 value 写入实例、对 DELETE 事件按 key 前缀解析地址后删除; 若 watch channel 关闭或出错 (可能错过删除事件甚至遭遇 compaction), 则每隔 1 秒重新全量 `Get` 对账, 成功后以最新 revision 重建 watch, 直到 `Registry.Close` 取消根 context。一致性级别是最终一致: 新实例上线有事件延迟, 下线实例在 DELETE 事件到达前仍可能被选中。

## 并发模型与同步原语

| 原语             | 使用位置                                                                                  | 解决的问题                 |
| ---------------- | ----------------------------------------------------------------------------------------- | -------------------------- |
| `chan struct{}`  | `TCPConnection.writeLock`                                                                 | 串行化写帧，等待时可取消   |
| `sync.Mutex`     | `PacketBuffer.lock`                                                                       | 缓冲区的 append 与读取     |
| `sync.Mutex`     | `ConnectionPool.mu`                                                                       | 连接切片与拨号逻辑         |
| `sync.Mutex`     | `Future.mu`                                                                               | 结果、错误、完成标志与回调 |
| `sync.Mutex`     | `CircuitBreaker.mu`                                                                       | 三态转换                   |
| `sync.Mutex`     | `TokenBucket.mu`、`Random.m`、`WeightedRR.mu`                                             | 计数与 rand 源             |
| `sync.Mutex`     | `Server.mu`                                                                               | services/conns/listener 表 |
| `sync.RWMutex`   | `Registry.mu`、codec/compressor 注册表                                                    | 读多写少的缓存与注册表     |
| `sync.Map`       | `TCPClient.pending/streams`、`Client.pools/breaker`                                       | 高并发懒初始化键值映射     |
| `sync.Once`      | `Server.shutdownOnce`、`TokenBucket.once`、`ClientStreamConn.once`、`observedStream.once` | 单次关闭/终结/统计         |
| `sync.WaitGroup` | `Server.wg/serveWg`、连接局部 `streamWg`                                                  | 关闭与流完成的等待         |
| `atomic`         | `TCPClient.seq/closed`、`Client.closed`、`RoundRobin.idx`                                 | 无锁计数与关闭标志         |
| channel          | `Future.done`、`ClientStreamConn.termCh`、`Server.closing`、`TokenBucket.stop`            | 一次性广播与唤醒           |

`sync.Map` 被选用于两处 key 空间不重叠且读写接近 1:1 的场景 (`pending`/`streams`: 每个 RequestID 恰好一次 Store、一次摘除 —— readLoop 的 `LoadAndDelete`, 或超时 `release`/流 ctx `AfterFunc` 触发的 `Delete`), 以及"初始化后基本只读"的场景 (`pools`/`breaker` 用 `LoadOrStore` 懒创建, 输掉竞争的临时对象被丢弃)。这与 `sync.Map` 的适用条件一致, 避免了在这些热路径上加全局锁。

## 错误模型

| 错误信息                                           | 来源                 | 说明                                                          |
| -------------------------------------------------- | -------------------- | ------------------------------------------------------------- |
| `service not found: <Service>`                     | 服务端               | 服务名未注册                                                  |
| `method not found: <Service>.<Method>`             | 服务端               | 方法不存在                                                    |
| `unsupported method signature: <Service>.<Method>` | 服务端               | 签名不匹配三种受支持形状                                      |
| `handler panic: <value>`                           | 服务端 `safeCall`    | 业务 panic 被恢复                                             |
| `rate limit exceeded`                              | 服务端或客户端限流器 | 令牌耗尽                                                      |
| `circuit breaker open`                             | 客户端断路器         | Open/HalfOpen 状态拒绝                                        |
| `no instance available`                            | 客户端发现           | 注册表返回空实例                                              |
| `load balancer returned empty address`             | 客户端 LB            | 策略返回零值                                                  |
| `registry not configured`                          | 客户端               | `Client.reg` 为 nil 时调用                                    |
| `connection closed`                                | 传输层               | 连接已关闭                                                    |
| `connection pool closed`                           | 传输层连接池/客户端  | 对已 `Close` 的池调用 `Acquire`, 或 `Client.Close` 后发起调用 |
| `rpc: received stream for unary call`              | 客户端 readLoop      | unary 调用收到流帧, 以错误终结 Future                         |
| `rpc: received unary response for stream`          | 客户端 readLoop      | 流调用收到无错误文本的 unary 帧                               |
| `unsupported stream type: <type>`                  | 服务端               | 流参数接口宽于 `ServerStream`, 无法赋值                       |
| `codec: type N not registered`                     | 编解码               | 未注册的 codec 类型                                           |
| `proto codec: not proto.Message`                   | 编解码               | Protobuf 模式下类型不满足约束                                 |
| `compressor not found`                             | 压缩                 | 未注册的压缩类型                                              |

业务方法返回的错误会写入 `Header.Error`, 客户端以 `errors.New(headerError)` 形式暴露, 因此错误在跨进程传输后不再保留原始类型与堆栈; 需要结构化错误时应自行在 Body 或错误字符串中编码。流错误经 `StreamError` 帧同样以字符串还原。

## 性能与资源约束

| 关注点         | 现状                                             | 影响                                         |
| -------------- | ------------------------------------------------ | -------------------------------------------- |
| 每请求开销     | Future + sync.Map 条目 + 一次 JSON Header 编解码 | 小包场景下 Header JSON 开销可观              |
| Body 压缩      | 强制 Gzip, 无阈值判断                            | 小载荷可能变大, CPU 开销固定存在             |
| 单连接多路复用 | 一个 readLoop 分用全部响应                       | 一个慢流填满 64 帧缓冲后会阻塞同连接其它请求 |
| 连接数         | 每地址一条连接 (`maxActive=1`)                   | 连接开销极小, 但吞吐受单连接读循环限制       |
| 拨号           | 持池锁拨号, ctx 经 `DialContext` 约束拨号        | 目标不可达时并发 Acquire 串行等待            |
| 服务端 unary   | 单连接串行                                       | 单个慢请求阻塞同连接后续请求                 |
| 关闭           | `SetLinger(0)` 发 RST                            | 资源回收快, 但丢失优雅关闭语义               |
| 反射分发       | 每次调用做 `MethodByName` 与类型判断             | 相比代码生成有额外开销                       |

## 可测试性与可观测性

可测试性方面, 框架没有把监听地址写死, `Serve(lis)` 接受调用方构造的 `net.Listener`, 因此可以用 `net.Listen("tcp", "127.0.0.1:0")` 拿到随机端口并在测试中获取真实地址。已有测试覆盖礼貌关闭空闲连接 (`TestGracefulStopWithIdleConnection`)、流式调用不阻塞 unary (`TestStreamDoesNotBlockUnary`)、panic 与非法签名不崩服务 (`TestPanicAndBadSignatureDoNotCrashServer`)、静态模式异步调用 (`TestInvokeAsyncStatic`)、Protobuf unary 响应 (`TestUnaryProtoReplies`)、分发阶段流错误送达 (`TestStreamDispatchFailure`)、发送后取消异步调用 (`TestInvokeAsyncCancellationAfterSend`)、服务端流式调用端到端 (`TestServerStreaming`), 以及 Future 幂等/超时、PacketBuffer 帧同步、连接关闭唤醒 pending、流终结非阻塞等单元场景。

可观测性目前主要体现在日志上: 整个框架只有两处 `log.Println`, 分别在 `GracefulStop` 与 `Stop` 收尾时打印 `server graceful stop complete` 与 `server stop complete`; `Register`、Accept 循环与请求处理路径都不产生日志, 限流与熔断错误以固定字符串回传。框架没有内建 metrics、tracing 或拦截器 (interceptor) 扩展点, 日志也不是结构化的。

## 读到两条数据就算成功了吗

[`pkg/rpc/stream_test.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_rpc/pkg/rpc/stream_test.go) 的 `FailMidway` 在 i 等于 2 时返回错误. 请求 5 条数据, 客户端可以先读到 chunk-0、chunk-1, 然后才收到错误

接收循环要区分正常结束的 `io.EOF` 和中途失败. 如果已经把前两条写入下游, 重试还要处理这两条记录的幂等性

## 适用场景与选型建议

适合使用 yukino_rpc 的场景:

- 需要在 Go 服务之间建立轻量 RPC, 又不希望引入 HTTP/2 与 gRPC 全量栈的学习与部署成本。
- 需要单连接多路复用、服务端流式推送, 且可以接受只有单向流的协议形状。
- 希望把熔断、限流、负载均衡、服务发现打包进框架直接使用, 而不是逐个拼装。
- 作为学习自定义 RPC 协议的完整素材。

不适合或需要谨慎评估的场景:

- 需要客户端流或双向流的场景: 当前协议没有定义相应帧, 无法表达。
- 需要严格幂等、可重试语义的场景: 框架没有请求去重、重试或至少一次/恰好一次投递保证, 重试需要业务层自行处理。
- 需要 TLS 或跨不可信网络的场景: 传输是明文 TCP 与明文等价的注册发现, 应在外层加保护。
- 依赖流调用在任意故障下快速失败的场景: 分发阶段的错误现在会终结流, 但连接半开等网络级挂起仍可能让 `Recv` 阻塞, 建议给 `NewStream` 传带超时/取消的 ctx 兜底。
- 对错误类型有强依赖的场景: 跨进程错误只剩字符串, 类型信息会丢失。

**延伸阅读**

- [yukino_http](./yukino-http.md): 同仓库 Go HTTP 框架, 洋葱模型中间件与流式接管机制。
- [yukino_cache](./yukino-cache.md): 同仓库缓存库, 其 gRPC peer 通信可与本框架的服务端流式模型对照阅读。
- [中间件与可观测性](./opentelemetry.md): 熔断、限流、负载均衡等通用治理模式的横切视角。
