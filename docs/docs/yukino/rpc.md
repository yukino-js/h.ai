---
title: "RPC: 通过标准输入输出驱动 Yukino"
description: "JSONL 分帧、commandId 与 sessionId、异步命令的完成事件、交互应答、背压和会话分块传输"
local_path: "$HOME/github/yukino-code/packages/yukino"
local_commit: "71c95ef339fe06ced3af2515f2c2938e6cf033eb"
---

:::note[事实基线]

`$HOME/github/yukino-code/packages/yukino` · `71c95ef339fe` · `@yukino.js/yukino@0.0.31`

[启动与命令绑定](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/rpc/mode.ts) · [消息结构](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/rpc/protocol.ts) · [请求分发](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/rpc/server.ts) · [传输限制](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/rpc/constants.ts) · [会话传输](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/rpc/transfers.ts)

:::

## 怎么发起一次对话

```sh
yukino --rpc --cwd "$PWD"
```

父进程持有子进程的 stdin 和 stdout, 每行写入一个 JSON 对象. 先查询可用命令和会话状态, 再发送 prompt

```text
{"version":1,"type":"request","commandId":"c1","command":"get_commands","args":{}}
{"version":1,"type":"request","commandId":"c2","command":"get_state","args":{}}
{"version":1,"type":"request","commandId":"c3","command":"prompt","args":{"text":"概括这个项目的目录结构"}}
```

- `get_commands` 返回宿主已绑定的命令以及服务端自己处理的命令. 协议定义了某条命令, 当前宿主未必提供对应 handler
- `commandId` 是调用方生成的请求标识, 长度为 1 到 128. 同一连接已接收过的 id 再次使用会得到 `invalid_request`
- `prompt` 需要非空文本或附件. 上例执行期间保持 stdin 打开, 持续读取 stdout, 否则 EOF 会触发关闭流程

只需一次性执行并读取结果时可以用 [Print](./print-mode.md). 编辑器使用 Agent Client Protocol 时见 [ACP](./acp.md), 两者和这里的 JSONL 消息格式不同

## 为什么收到 success 后还要继续读

`prompt` 和 `bash` 分两次通知调用方. 下例中的 sessionId 是示意值

```json
{
  "version": 1,
  "type": "response",
  "commandId": "c3",
  "success": true,
  "result": { "accepted": true, "sessionId": "session-123" }
}
```

1. `RpcServer` 先确认接收, 再等待 handler 返回. 此时只能把 c3 标记为运行中
2. 运行期间可能穿插会话事件和授权请求. 普通 event 可以没有 commandId, 按 sessionId 分发, 用 sequence 观察事件顺序
3. 收到同一 commandId 的 `command_completed` 才读取最终 result. 收到 `command_failed` 则结束等待并报告失败
4. 参数不合法时请求直接被拒绝, 此时不再等待完成事件. 解析失败时返回的 commandId 可以为 null

如果客户端逐条发送并阻塞等待上一条命令完成, 碰到需要授权的工具就会互相等待. 读循环要能单独处理 interaction

## 怎么回答交互请求

服务端发来的 interaction 包含 interactionId、sessionId、kind、expiresAt 和 payload

- 先按 kind 展示请求内容, 用户作答后发送新的 `interaction_response` 请求, 分配新的 commandId
- args 带上原 interactionId、原 sessionId 和符合该交互 schema 的 response. 不能把所有交互统一写成布尔值
- 服务端同时检查登记时的会话和宿主当前会话. 切换会话后旧弹窗的回答会被拒绝, 无效应答或已失效的请求返回 `stale_interaction`
- 单次交互超时 300 秒. 关闭弹窗时也要清理本地等待状态, 避免重连后误提交旧结果

## 分帧和背压

一次 stdout 的 data 回调可能只有半个汉字, 也可能包含多条消息. 用增量解码器保留尚未结束的行, 遇到换行符再解析 JSON. 大小按 UTF-8 字节数计算

| 约束                                   | 处理方式                                                       |
| -------------------------------------- | -------------------------------------------------------------- |
| 单行 1 MiB                             | 超长结果返回 result_too_large, 改用分块命令                    |
| 最多 64 个在途请求                     | 普通命令在已有 56 个请求时返回 busy, 余下 8 个位置留给控制请求 |
| 单连接最多记录 100000 个命令 id        | 达到上限后重连, 再查询会话状态                                 |
| 输出缓冲上限 8 MiB, 等待排空超时 30 秒 | 持续读取 stdout, 把界面刷新和流读取分开                        |

控制请求包括 `abort_retry`、`get_state`、`get_commands`、`abort`、`interaction_response` 和 `cancel_transfer`. 预留位置计入总上限, 64 个位置全部占用时控制请求也会遇到 busy

## 大会话怎么导入导出

1. 导出调用 `export_session_begin`, 默认取活动分支、JSONL 格式并脱敏. 需要整棵树时传 `scope: "tree"`. 导入调用 `import_session_begin`, 提供总字节数和 SHA-256 摘要
2. 保存 transferId、sessionId 和 revision, 后续请求带齐三个字段. 读取使用 `read_transfer_chunk`, 写入使用 `write_transfer_chunk`, 传入 offset 和 length, 写入数据使用 Base64
3. 单块最多 64 KiB, 按原始字节推进偏移量. 每块都等服务端确认后再写下一块. 单次传输最多 64 MiB, 同时最多 4 个传输, TTL 为 300 秒
4. 调用 `finish_transfer` 完成传输. 导入需要通过总长度、摘要和 JSONL 校验. 放弃时调用 `cancel_transfer`. 原会话变化或切换会话后需要重新开始

## 测试

在 packages/yukino 目录执行

```sh
pnpm exec vitest run tests/rpc.test.ts tests/rpc-restoration.test.ts tests/rpc-transfers.test.ts
```

- [分帧与分发](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/rpc.test.ts) 检查 Unicode 跨块、CRLF 分割、超长行后的下一条请求和异步完成事件
- [恢复会话](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/rpc-restoration.test.ts) 检查跨项目复制的目标目录和绑定源版本的确认信息
- [传输](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/rpc-transfers.test.ts) 检查乱序块、错误版本、取消、超时以及 EOF 时的清理
