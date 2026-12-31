---
title: "TanStack Virtual: 长列表的 headless DOM 虚拟化"
description: "@tanstack/react-virtual  的用法, Virtualizer 的核心概念、count/getScrollElement/estimateSize 三个输入、getVirtualItems/getTotalSize 两个输出、固定高度与动态测量的取舍, 以及与 TanStack Query、通用虚拟列表方案的边界。"
---

:::note[版本基线]

正文使用 TanStack Virtual v3 的 React 适配器。核心虚拟化选项与实例方法可在 Virtualizer API 参考中核对。[Virtualizer API](https://tanstack.com/virtual/latest/docs/api/virtualizer)

:::

```mermaid
flowchart TB
    D["长列表数据 (来源可以是 Query / 本地状态)"] --> V["Virtualizer: count + getScrollElement + estimateSize"]
    V --> W["窗口化: getVirtualItems 只返回当前可视项"]
    W --> P["定位: translateY(start) + size; getTotalSize 撑开滚动容器"]
    P --> B["边界: 只负责渲染哪些 DOM, 不管数据来源与请求"]
```

TanStack Virtual 是一个 **headless UI 工具**, 用于在 JS/TS、React、Vue、Svelte、Solid、Lit、Angular 中虚拟化长列表. 它不是一个组件: 不附带、也不渲染任何 markup 或样式, 所有 DOM 结构与样式都由使用方提供, 因此你对设计与实现保留 100% 控制. 代价是需要自己写容器与绝对定位的样式. 本文解释它的核心模型与最小用法, 并划清它与数据层、通用虚拟列表库的边界.

## 一、解决什么问题

一屏只能看到十几行, 但列表有一万条数据时, 把全部节点挂到 DOM 会带来首次渲染慢、内存占用高、滚动掉帧. 虚拟化的思路是: 只渲染当前视口附近的项, 用一个足够高的占位元素撑开滚动条, 再把可视项按计算出的偏移定位到正确位置.

TanStack Virtual 把这层计算抽象成一个 **Virtualizer**: 它接收"有多少项、滚动容器是谁、每项大概多高", 输出"当前该渲染哪些项、每项放在哪里、整体占位多高". 因为它是 headless 的, 你可以用任何元素结构承载输出——这对需要自定义滚动容器、复杂布局或跨框架复用的场景是关键优势.

官方还特别指出: 聊天、AI 流式输出、日志和其他反向 feed 有单独的 Chat 指南, 因为它们涉及"反向滚动锚定"等特殊处理, 不在基础概览里展开.

## 二、核心概念与 API

### 2.1 Virtualizer 与轴向

Virtualizer 可以设置为**垂直** (默认) 或**水平**方向; 把两个轴向的配置组合起来, 还能实现网格状 (grid-like) 的虚拟化. 这意味着同一个核心模型能覆盖长列表、横向卡片轨道与二维网格, 而不必为每种布局换库.

### 2.2 三个输入

官方 React 示例使用 `useVirtualizer`, 三个必要输入是:

| 输入               | 作用                                                   |
| ------------------ | ------------------------------------------------------ |
| `count`            | 列表总项数                                             |
| `getScrollElement` | 返回滚动容器元素 (示例中通过 `ref` 取得)               |
| `estimateSize`     | 估算每项尺寸的函数; 垂直列表返回行高, 水平列表返回列宽 |

`estimateSize` 是"估算"而非"精确值": 虚拟化需要在渲染前知道大致尺寸来推算偏移; 对固定高度列表, 返回一个常量即可. 对动态高度内容 (如可变长度的评论), 需要配合测量机制修正, 这部分概览页未展开具体签名, 按定性理解为"先估后测、测完修正偏移".

### 2.3 两个输出与 virtual item 字段

Virtualizer 的关键输出:

- `getTotalSize()`: 所有项加起来的总尺寸, 用来设置占位容器的高度/宽度, 让滚动条比例正确.
- `getVirtualItems()`: 当前需要渲染的项数组. 每一项至少包含官方示例中出现的四个字段: `key` (稳定键)、`index` (数据下标)、`size` (该项尺寸)、`start` (相对滚动起点的偏移).

使用方遍历 `getVirtualItems()`, 用 `index` 去数据源取真实内容, 用 `start`/`size` 做绝对定位. 这一步是把"虚拟项"映射回"业务数据"的接缝.

### 2.4 动态测量与程序化滚动

- `overscan` 控制可视范围两端额外渲染的项数。值越大，快速滚动时预渲染的余量越大，需要挂载的 DOM 也越多。
- 不定高项目先使用 `estimateSize`。行元素挂载时，设置 `data-index={virtualRow.index}` 与 `ref={virtualizer.measureElement}`，让虚拟器把测得尺寸对应到该行。
- `virtualizer.scrollToIndex(index, { align: "start" })` 可把目标项对齐到视口起点。以页面窗口作为滚动容器时使用 React 适配器的 `useWindowVirtualizer`。

[Virtualizer API](https://tanstack.com/virtual/latest/docs/api/virtualizer)

## 三、典型用法: 一万行列表

下面是官方 Introduction 给出的最小完整形态 (React), 展示 headless 用法的三个部分: 滚动容器、占位容器、可视项绝对定位.

```tsx
import { useVirtualizer } from "@tanstack/react-virtual";

function App() {
  // 1. 滚动容器
  const parentRef = React.useRef(null);

  // 2. Virtualizer
  const rowVirtualizer = useVirtualizer({
    count: 10000,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 35,
  });

  return (
    <>
      {/* 滚动容器: 必须有确定的高度与 overflow */}
      <div ref={parentRef} style={{ height: "400px", overflow: "auto" }}>
        {/* 占位容器: 用 getTotalSize 撑开可滚动区域 */}
        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {/* 只渲染可视项, 用 transform 定位到正确偏移 */}
          {rowVirtualizer.getVirtualItems().map((virtualItem) => (
            <div
              key={virtualItem.key}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: `${virtualItem.size}px`,
                transform: `translateY(${virtualItem.start}px)`,
              }}
            >
              Row {virtualItem.index}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
```

要点: 滚动容器要有确定高度并开启滚动; 占位容器用 `getTotalSize()` 撑开; 每个可视项用 `translateY(start)` 定位. 真实项目里把 `Row {index}` 换成 `data[index]` 的渲染, 数据可以来自 [tanstack-query](./tanstack-query.md) 的查询结果, 也可以来自本地状态——Virtual 对此完全不关心.

## 四、与相邻方案的边界

| 需求                                 | 归属                     | 说明                                   |
| ------------------------------------ | ------------------------ | -------------------------------------- |
| 远端数据缓存、分页、无限查询         | TanStack Query           | 数据层, Virtual 只消费它给出的数组     |
| 长列表 DOM 渲染优化                  | TanStack Virtual         | 视图层, 只决定渲染哪些项与放在哪       |
| 滚动请求下一页                       | Query 的 `fetchNextPage` | 触发点在滚动/加载更多, 不要写进缓存    |
| 表单字段值与校验                     | TanStack Form            | 本地状态                               |
| 简单 CSS 方案 (`content-visibility`) | 浏览器原生               | 轻量场景可替代, 但不提供索引化定位 API |

与通用虚拟列表库 (react-window、react-virtualized 等) 的区别: 本站不重复通用方案教程, 只指出 TanStack Virtual 的差异点——headless、无 markup/样式、支持多框架、轴向可组合成网格、与 TanStack 其他库共享设计语言. 如果项目只需要"固定行高的简单长列表", 通用方案已经够用; 需要跨框架复用、自定义布局或与 TanStack 生态协同时, 它的优势才明显.

## 五、适用与不适用

适合:

- 列表项数量大 (千级以上), 完整渲染会造成明显首屏或滚动卡顿.
- 需要自定义滚动容器、行结构与样式, 不希望被组件的默认 DOM 束缚.
- 聊天、日志、AI 流等场景 (参考官方 Chat 指南处理反向滚动).
- 同一套虚拟化逻辑希望跨 React/Vue/Solid 等框架复用.

需谨慎:

- 列表很短 (几十项): 虚拟化的定位计算与占位结构反而是负担.
- 每项尺寸高度动态且无法测量: 估算不准会导致跳动, 需要先解决尺寸问题.
- 需要复杂滚动联动 (如多个列表同步滚动): 这属于交互逻辑, 库只提供基础设施, 需自行编排.

## 列表头部插入一行后为什么高度错了

假设 A 高 40px, B 高 120px. 在头部插入 C 后, 下标 0 对应的内容从 A 变成 C

- `getItemKey` 返回稳定的业务 id, React 的 key 使用 virtualItem.key
- `data-index` 仍传当前下标, 让 `measureElement` 找到正在测量的行
- 插入前后记录第一条可见数据的 id 和相对视口偏移, 仅比较 scrollTop 看不出内容有没有跳动

[Virtualizer API](https://tanstack.com/virtual/latest/docs/api/virtualizer)

## 六、小结与交叉链接

TanStack Virtual 的定位是"只做窗口化": 用 `count`、`getScrollElement`、`estimateSize` 描述列表, 用 `getVirtualItems()` 与 `getTotalSize()` 渲染和定位. 它不管数据从哪来、也不管怎么请求——那是 [tanstack-query](./tanstack-query.md) 的职责; 它更不碰表单与路由.

**延伸阅读**

- [tanstack-query](./tanstack-query.md): 分页与无限查询, 与 Virtual 的 `fetchNextPage` 协作点.
- [tanstack-router](./tanstack-router.md): 路由层 loader 与 search params, 与列表数据来源的关系.
- [tanstack-form](./tanstack-form.md) / [tanstack-start](./tanstack-start.md): 同家族库各自的职责边界.

## 项目实例：Yukino Chatbot 消息列表

Chatbot 的消息列表初始估算每行 120 像素，在可见范围前后各最多额外渲染 5 行，并用 `measureElement` 测量实际行高。列表以 `scrollHeight - scrollTop - clientHeight < 80` 判断是否接近底部。消息数、末条角色或发送状态变化时，只要末条来自用户、正在发送或视口接近底部，就滚到末条。流式正文增高触发 `ResizeObserver` 时，只有视口接近底部才跟随。阅读实现时可同时跟踪行高测量和滚动跟随这两条路径。[`client/src/pages/ai-chat/components/message-list/index.tsx`](https://github.com/hangtiancheng/yukino-chatbot/blob/main/client/src/pages/ai-chat/components/message-list/index.tsx)
