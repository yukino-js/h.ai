---
title: "promises-a-plus: 手写 MyPromise 与 Promises/A+ 规范适配"
description: "解析 packages/promises-a-plus: PromiseState 三态机、_resolve 的 thenable 吸收、then 的 queueMicrotask 调度与链式返回、test-adapter.ts 的 deferred 与 2.2.6 例子"
local_path: "$HOME/github/yukino.js/packages/promises-a-plus"
local_commit: "20fb7ce860b8f1643469d52e093f1f42aecd03a2"
---

:::note[事实基线]

`$HOME/github/yukino.js/packages/promises-a-plus` · `20fb7ce860b8` · `@yukino.js/promises-a-plus@0.0.0`

源码入口 · [`src/my-promise.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/promises-a-plus/src/my-promise.ts)、[`src/test-adapter.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/promises-a-plus/src/test-adapter.ts)、[`examples/2.2.6.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/promises-a-plus/examples/2.2.6.ts)、[`test/resolution.test.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/promises-a-plus/test/resolution.test.ts)

**行为验证** · [`test/resolution.test.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/promises-a-plus/test/resolution.test.ts)

一个容易漏掉的情况是先用尚未完成的 Promise 调用 `resolve`，紧接着再调用 `reject`、再次 `resolve` 并抛错。测试要求最终值仍跟随第一次传入的 Promise。另一个用例用深层同步 thenable 检查调用栈增长。

:::

```mermaid
flowchart TB
    A["new MyPromise(executor)"] --> B["_state = PENDING"]
    B --> C["_resolve(x) / _reject(reason)"]
    C -->|"x instanceof MyPromise"| D["adopt 状态与 value/reason"]
    C -->|"thenable"| E["called 闩锁 + then.call(x,...)"]
    C -->|"普通值"| F["_fulfill(x)"]
    D --> G["_state 落定 + 清空回调队列"]
    E --> G
    F --> G
    G --> H["then(...) 的 handleFulfilled/handleRejected"]
    H --> I["queueMicrotask 异步执行回调"]
    I --> J["返回新的 MyPromise → 链式"]
    J --> K["test-adapter.ts → promises-aplus-tests"]
```

这个包是一份<u>可验证</u>的 Promises/A+ 实现：`src/my-promise.ts` 手写核心语义，`src/test-adapter.ts` 把它接到官方 `promises-aplus-tests` 上，`src/index.ts` 是测试入口，`examples/2.2.6.ts` 用一个独立小例子演示"同一个 promise 的多个 then 回调"。本站是 h/docs 的补充，原生 Promise/微任务/事件循环的通用知识由 h 覆盖，这里只讲本包的实现取舍。

## 一、定位与整体架构

包名为 `@yukino.js/promises-a-plus`，`private: true`、`type: module`，`main` / `types` / `exports["."]` 都指向 `tsc` 产出的 `dist/src/my-promise.{js,d.ts}`，源码在 `src/*.ts`。唯一的运行时依赖是没有的：`promises-aplus-tests` 只是 devDependency，用来跑合规测试；`engines.node` 要求 `>=22`。

| 文件                      | 角色                                                                          |
| ------------------------- | ----------------------------------------------------------------------------- |
| `src/my-promise.ts`       | `MyPromise` 全部实现与 `export default`                                       |
| `src/test-adapter.ts`     | Promises/A+ 适配器：`resolved` / `rejected` / `deferred`                      |
| `src/index.ts`            | `promisesAPlusTests(adapter, callback, { timeout })` 测试入口                 |
| `examples/2.2.6.ts`       | 规范 2.2.6 条款的独立演示                                                     |
| `test/resolution.test.ts` | `node:test` 单测：吸收在途 promise、深同步 thenable、非法迭代对象             |
| `README.md`               | 规范条款摘录与 QA                                                             |
| `tsconfig.json`           | `module: nodenext`、`strict`、`noUncheckedIndexedAccess`、`declaration: true` |

`package.json` 的 `test` 脚本写成 `pnpm build && node --test dist/test/*.test.js && node dist/src/index.js`，build 是 `pnpm clean && tsc --noEmit false`，`example` 脚本跑 `dist/examples/2.2.6.js`；读懂实现只需 `src/my-promise.ts` 一个文件。

## 二、状态机与 `_resolve`：规范 2.1 与 2.3

### 2.1 三态与字段

`enum PromiseState` 只有三个值：`PENDING = "pending"`、`FULFILLED = "fulfilled"`、`REJECTED = "rejected"`。`MyPromise<T = any>` 用五个私有字段保存全部状态：

```ts
class MyPromise<T> {
  // 仅列出本节讨论的成员
  private _state: PromiseState = PromiseState.PENDING;
  private _value: any = undefined;
  private _reason: any = undefined;
  private _onFulfilledCallbacks: (() => void)[] = [];
  private _onRejectedCallbacks: (() => void)[] = [];
}
```

构造器先校验 `typeof executor === "function"`（否则 `TypeError("Expected an executor")`），再用一个 `resolved` 闭包闩锁包住传给 executor 的 `resolve`/`reject`——首次调用即翻转闩锁，之后的 `resolve`/`reject` 以及 executor 抛错全部被忽略；executor 同步抛错时调用同一个带闩锁的 `reject(error)`。对应规范 2.1：落定后 `_state` 不再改变，`_value` / `_reason` 一次性写入。

### 2.2 `_resolve(x)` 的四道门

`_resolve` 是整份实现里最密集的函数，顺序严格对应规范 2.3：

1. **状态闸门**：`if (this._state !== PromiseState.PENDING) return;`，已落定直接忽略。
2. **自引用检测**：`x === this` 时用 `new TypeError("Chaining cycle detected for promise")` 调 `_reject`，避免无限循环（2.3.1）。
3. **thenable 吸收**：`MyPromise` 实例不再走 `instanceof` 快路径，而是与任意 thenable 一样进入统一的吸收流程（2.3.2 与 2.3.3 同一条代码路径，少一个分支就少一种不一致）：`x !== null && (typeof x === "object" || typeof x === "function")` 时先试着读 `x.then`；读取抛异常直接 `_reject(e)`（2.3.3.2）。若 `then` 是函数，用 `called` 布尔闩锁包住 `resolvePromise` / `rejectPromise`，保证"首次调用优先、后续忽略"（2.3.3.3.3）；再 `Reflect.apply(then, x, [resolvePromise, rejectPromise])`，调用本身抛错时直接 `rejectPromise(e)`——该函数自带 `called` 检查，所以已落定的情况下不会二次改变状态（2.3.3.3.4）。`resolvePromise` 内部还多一层 `queueMicrotask(() => this._resolve(v))`：被吸收的 thenable 即使同步递归 20 000 层也不会吃掉调用栈（`test/resolution.test.ts` 专门验证）。
4. 以上都不命中，普通值走 `this._fulfill(x)`（2.3.4）。

### 2.3 `_fulfill` 与 `_reject`

两个方法结构对称：先检查 PENDING，再写 `_state` 与 `_value`/`_reason`，然后<u>先清空回调数组、再按注册顺序同步调用</u>：

```ts
const callbacks = this._onFulfilledCallbacks;
this._onFulfilledCallbacks = [];
this._onRejectedCallbacks = [];
for (const callback of callbacks) callback();
```

这一步是规范 2.2.6 的关键：同一个 promise 的多个 `then` 必须按注册顺序全部执行；先摘下数组再清空，避免回调里再注册 then 时污染本次遍历。注意 `callback()` 本身是同步调用的，真正的异步性由 `then` 内部的 `queueMicrotask` 提供。

## 三、`then`：链式返回与异步调度

`then<TResult1 = T, TResult2 = never>(onFulfilled?, onRejected?)` 返回 `new MyPromise(...)`，对应规范 2.2.7 的 `promise2`：

```ts
const handleFulfilled = () => {
  queueMicrotask(() => {
    try {
      if (typeof onFulfilled !== "function") resolve(this._value);
      else resolve(onFulfilled(this._value));
    } catch (e) {
      reject(e);
    }
  });
};
```

`handleRejected` 对称地处理 onRejected：非函数时 `reject(this._reason)`（2.2.7.4），函数时把返回值交给 `resolve(x)`（2.2.7.1）。几个设计点：

- **异步性用微任务**：规范 2.2.4 允许宏任务或微任务，这里选 `queueMicrotask`。
- **`this === undefined`**：handler 以普通函数调用 `onFulfilled(this._value)`（源码是 ES module，严格模式下 `this` 为 `undefined`），满足 2.2.5。
- **异常转拒绝**：`try/catch` 包住 handler 调用，`throw e` 变成 `reject(e)`（2.2.7.2）。
- **三种状态分支**：已 FULFILLED 直接 `handleFulfilled()`，已 REJECTED 直接 `handleRejected()`，PENDING 则把两个 handle 分别 push 进 `_onFulfilledCallbacks` / `_onRejectedCallbacks`。

于是 `promise.then(a).then(b)` 的链条是：第一个 `then` 返回的 promise2 在 `queueMicrotask` 里被 resolve，第二个 `then` 再为 promise2 注册自己的微任务，天然满足链式顺序。

`catch` 就是 `this.then(undefined, onRejected)`。`finally` 用 `this.then` 实现两条分支，并借 `MyPromise.resolve(onFinally()).then(...)` 等待回调返回值：成功分支最终 `() => value`，失败分支 `() => { throw reason; }`，因此 finally 不改变最终 value/reason。

## 四、静态组合子

`MyPromise` 还提供了一组超出 Promises/A+ 最小集的便捷方法，全部基于 `then`：

| 方法                   | 关键行为                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `resolve(value)`       | `value instanceof MyPromise && value.constructor === MyPromise` 时原样返回，否则新建后 resolve                    |
| `reject(reason)`       | `new MyPromise((_, reject) => reject(reason))`                                                                    |
| `all(promises)`        | 空迭代对象 resolve `[]`；按索引写 `results`，计数器到 n 才 resolve；任一 reject 立即 reject                       |
| `allSettled(promises)` | 每项写成 `{ status: PromiseState.FULFILLED, value }` 或 `{ status: PromiseState.REJECTED, reason }`               |
| `any(promises)`        | 空迭代对象 reject `new AggregateError([], "All promises were rejected")`；首个成功即 resolve；全失败才聚合 reject |
| `race(promises)`       | 逐项 `MyPromise.resolve(item).then(resolve, reject)`，首个落定者胜出                                              |
| `try(fn)`              | 在构造器里 `resolve(fn())`，同步 throw 会走 executor 的 catch                                                     |
| `withResolvers<T>()`   | 返回 `{ promise, resolve, reject }`，外部可控的 deferred                                                          |

所有组合子都接受 `Iterable<any>`：统一用 `[...promises]` 展开成数组再取 `length`；传入 `{ length: 0 }` 这类不可迭代的类数组对象会抛 `TypeError`（`test/resolution.test.ts` 覆盖）。

:::tip[`allSettled` 的状态字符串来自同一份 enum]

`status` 字段直接写 `PromiseState.FULFILLED` / `PromiseState.REJECTED`，所以输出是 `"fulfilled"` / `"rejected"`，与 `_state` 取值同源，不是另立的一套字面量。

:::

## 五、规范测试适配

`src/test-adapter.ts` 暴露 Promises/A+ 测试套件需要的三件套（已加上类型：`resolve`/`reject` 先声明为可 undefined，返回前收窄）：

```ts
const adapter = {
  resolved: (value: unknown) => MyPromise.resolve(value),
  rejected: (reason: unknown) => MyPromise.reject(reason),
  deferred: () => {
    let resolve: ((value: unknown) => void) | undefined;
    let reject: ((reason?: unknown) => void) | undefined;
    const promise = new MyPromise<unknown>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    if (resolve === undefined || reject === undefined) {
      throw new Error(
        "Deferred promise must have resolve and reject functions",
      );
    }
    return { promise, resolve, reject };
  },
};
```

`deferred` 在返回前显式检查两个函数都存在，避免 executor 没被调用时静默产出不可控对象。`src/index.ts` 把 adapter 交给 `promisesAPlusTests`，单条用例超时 2 s：

```ts
promisesAPlusTests(adapter, { timeout: 2_000 }, function (err) {
  if (err) {
    console.error("Tests failed!");
    console.error(err);
    process.exit(1);
  } else {
    console.log("Tests finished.");
  }
});
```

`promises-aplus-tests` 没有自带类型声明，包内用 `src/promises-aplus-tests.d.ts` 补了一个最小 `declare module`。README 摘录规范条款与 QA；合规之外，`test/resolution.test.ts` 用 `node:test` 补三条边界：吸收在途 promise 时 executor 后续的 `reject`/`resolve`/`throw` 都不生效、深同步 thenable 不爆栈、组合子拒绝不可迭代对象。

## 六、2.2.6 例子与边界

`examples/2.2.6.ts` 是一个独立脚本，`import MyPromise from "../src/my-promise.js"` 后直接用本实现演示规范 2.2.6 的可观察行为：

```ts
const promise = new MyPromise<string>((resolve) => {
  console.log("promise is pending");
  setTimeout(() => resolve("promise is fulfilled"), 3000);
});

promise.then((value) => console.log("first .then() callback:", value));
promise.then((value) => console.log("second .then() callback:", value));
promise.then((value) => console.log("third .then() callback:", value));

setTimeout(() => {
  console.log("after 2s");
  promise.then((value) => {
    console.log("fourth .then() callback:", value);
    return "fourth then";
  });
}, 5000);
```

三个在落定前注册的回调会在 promise fulfilled 后按注册顺序执行；5 秒时再注册的第四个回调拿到同一个 value。这正对应源码里 `_onFulfilledCallbacks` 的"快照 + 顺序调用"和"已落定则立即调度 handle"两条分支。

:::danger[自引用与重复调用都由闩锁兜底]

`_resolve(x === this)` 会生成 `TypeError`，而不是放任循环；thenable 分支的 `called` 让"先 resolve 后 reject"或多次调用只在第一次生效；构造器的 `resolved` 闩锁让 executor 内部的重复 `resolve`/`reject` 同样只有第一次生效。若自己改这份实现，破坏这两个闩锁会让 `promises-aplus-tests` 的 2.3.1 / 2.3.3.3.3 用例立刻失败。

:::

:::warning[这是学习/验证实现，不是运行时依赖]

`package.json` 标了 `private: true`，`exports` 指向本地 `tsc` 产物而非发布目录，依赖列表里没有任何生产依赖，测试入口还会 `process.exit(1)`。把它当教科书读、用 `promises-aplus-tests` 验证可以；在应用里替代原生 Promise 之前，先看清 `queueMicrotask` 调度与原生实现的差异。

:::

## 七、适用与不适用

**适用**

- 逐条对照 Promises/A+ 规范理解 `promise1`/`promise2`、resolve 程序与回调顺序。
- 想用一个短小实现验证"状态只落定一次""thenable 吸收""异步 handler"等性质。
- 需要 `withResolvers` 这类现代便利方法的学习样本。

**不适用**

- 生产环境的高性能 Promise 实现：这里是教学与合规验证优先，不是为吞吐与深度优化设计。
- 需要比 Promises/A+ 更广的语义保证（例如原生 Promise 的 Unhandled Rejection 追踪）：本实现没有对应机制。
- 需要稳定的 published API：包是 private，不发布到 npm。

## 八、交叉链接

- 同仓库的异步并发包：[yukino-cache](./yukino-cache.md)，对照其 `single-flight` 如何用 Promise 做请求合并。
- 同仓库的互斥原语：[yukino-redis-lock](./yukino-redis-lock.md)，对照 `Promise.allSettled` 在多数派判定中的用法。
- 前端专题索引：[index](./index.md)；JS 事件循环与原生 Promise 的通用讲解由 h/docs 覆盖。

**小结**：`MyPromise` 把规范拆成三块——`_state` 三态机保证只落定一次，`_resolve` 的四道门保证 thenable 吸收与循环检测，`then` 的 `queueMicrotask` 保证异步与链式。`test-adapter.ts` 则把这三块交给官方测试套件验收；读懂这四处，就读懂了这个包。

## resolve 了一个 pending Promise 后还能 reject 吗

```js
let finish;
const inner = new Promise((resolve) => {
  finish = resolve;
});
const outer = new Promise((resolve, reject) => {
  resolve(inner);
  reject(new Error("ignored"));
});
outer.then(console.log);
finish(42);
```

用原生 Promise 对照 [`test/resolution.test.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/promises-a-plus/test/resolution.test.ts) 的行为. 第一次 resolve 已经确定跟随 inner, 即使 outer 还没有 fulfilled, 随后的 reject 也不会改变结果, 最终输出 42
