---
title: "lit-jsx: 把自动 JSX 调用翻译成 Lit 模板的运行时"
description: "解析 packages/lit-jsx: jsx/jsxs/jsxDEV 到 createElement 的转换链、组件返回值的 TemplateResult 归一化与 noChange 哨兵、HTML/SVG/MathML 三套命名空间解析、标签注册表与覆盖、spread 与 selectValue 指令、Preact 类型层与事件名映射"
local_path: "$HOME/github/yukino.js/packages/lit-jsx"
local_commit: "20fb7ce860b8f1643469d52e093f1f42aecd03a2"
---

:::note[事实基线]

`$HOME/github/yukino.js/packages/lit-jsx` · `20fb7ce860b8` · `@yukino.js/lit-jsx@0.0.5`

源码入口 · [`src/jsx-runtime.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/lit-jsx/src/jsx-runtime.ts)、[`src/core/create-element.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/lit-jsx/src/core/create-element.ts)、[`src/utils/template-result.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/lit-jsx/src/utils/template-result.ts)、[`src/core/element-registry.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/lit-jsx/src/core/element-registry.ts)、[`src/directives/spread.ts`](https://github.com/hangtiancheng/yukino.js/blob/main/packages/lit-jsx/src/directives/spread.ts)

:::

```mermaid
flowchart TB
    A["编译器生成 jsx(type, config)"] --> B{"typeof type"}
    B -->|"HTMLElement 子类"| C["customElementRegistry 查 tag"]
    C --> D["createElement(tagName, config)"]
    B -->|"普通函数"| E["type(config) 函数组件"]
    E --> E1{"返回 noChange?"}
    E1 -->|"是"| E2["原样返回哨兵, 保留当前 DOM"]
    E1 -->|"否"| E3["toTemplateResult 归一化并挂原始值"]
    B -->|"字符串标签"| D
    D --> F["customElements → 覆盖表 → 默认表 → default"]
    F --> G{"sharedNamespaceTags?"}
    G -->|"是"| H["contextualElement 读父节点 → resolveNamespace"]
    G -->|"否"| I["resolveNamespace(type)"]
    H --> J["html / svg / mathml 模板"]
    I --> J
    J --> K["parseProps: @ 事件 / . 属性 / ? 布尔 / 属性"]
    K --> L["spread 指令 apply + groom"]
    J --> M["parseChildren: 跳过 null/boolean"]
    J --> N["select → selectValue 后置子表达式"]
    J --> O["textarea/template → 无子表达式"]
    J --> P["createRoot → lit render 到容器"]
```

Lit 本身的模板、指令与响应式属性由 h/docs 覆盖；本站只记录 `@yukino.js/lit-jsx` 自己的那一段：编译后的 `jsx()` 调用如何变成 Lit 的 `TemplateResult`，props 如何被编码进 `spread` 指令，以及为 `<select>` / `<textarea>` 这些"HTML 解析器不配合"的标签做了哪些特例。

## 一、定位与整体架构

README 第一行就写明版本边界：**需要 `lit@latest`（3.x）**。类型层复用 Preact 的 HTML / SVG / MathML / ARIA 属性定义，事件、`ref`、`style` 与 children 绑定仍走 Lit。配置上把 JSX 交给本包处理：

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@yukino.js/lit-jsx"
  }
}
```

Babel 侧对应 `@babel/plugin-transform-react-jsx` 的 `runtime: "automatic"` + `importSource: "@yukino.js/lit-jsx"`，并设 `throwIfNamespace: false`。README 还要求 `experimentalDecorators`、`emitDecoratorMetadata` 与 `useDefineForClassFields: false`。

`package.json` 暴露四个入口：`@yukino.js/lit-jsx`（根）、`jsx-runtime`、`jsx-dev-runtime`（映射到同一份文件）、`community`。根入口 `src/index.ts` 是：

```ts
export * from "lit";
export { createRoot } from "./core/create-root";
export { assignElements, resetElements } from "./core/create-element";
export * from "./decorators";
export * from "./directives";
export * from "./types";
```

注意根入口<u>不导出 `jsx` / `Fragment` / `createElement`</u>——它们只属于 `jsx-runtime` 入口，由编译器自动引入。构建用 tsup 打三个入口的 ESM/CJS/d.ts，并有 `raw-import` 插件支持 `?raw`。

| 文件                               | 角色                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------- |
| `src/jsx-runtime.ts`               | `jsx` / `jsxs` / `jsxDEV` / `Fragment` 与整套 JSX 类型（基于 Preact）      |
| `src/core/create-element.ts`       | `createElement`、覆盖表、`assignElements` / `resetElements`                |
| `src/core/create-root.ts`          | `Root` / `createRoot` 挂载生命周期                                         |
| `src/core/element-registry.ts`     | HTML / SVG / MathML 标签表、`default = div`、`resolveNamespace`            |
| `src/utils/element-utils.ts`       | `parseProps` / `parseChildren`（事件名、命名空间属性名转换）               |
| `src/utils/template-result.ts`     | `toTemplateResult` / `unwrapTemplateResult`，组件返回值归一化与还原        |
| `src/utils/event-utils.ts`         | `getNativeEventName`（`onXxx` → `xxx`，`onDoubleClick` 特例）              |
| `src/directives/spread.ts`         | `SpreadDirective`，props 的 `@` / `.` / `?` / 属性编码、命名空间属性与清理 |
| `src/directives/select-value.ts`   | `SelectValueDirective`，`<select>` 的值后置应用                            |
| `src/decorators/custom-element.ts` | 记录类→标签映射并 `customElements.define`                                  |
| `src/community/*`                  | 可选路由与 SVG 图标助手                                                    |

运行时依赖也说明了这套设计：`html-tag-names`、`svg-tag-names`、`mathml-tag-names` 提供三套标签清单，`web-namespaces` 提供 `svg` / `mathml` / `xlink` / `xml` / `xmlns` 的命名空间 URI，`property-information` 把 React 风格属性名翻成 SVG 的真实属性名，`preact` 只作为类型来源（`import type`）。

## 二、JSX 调用到模板的转换链

### 2.1 运行时入口只有两个函数

`src/jsx-runtime.ts` 末尾把同一个函数导出三次：

```ts
type JSXResult<T> = T extends string | (new (...args: never[]) => HTMLElement)
  ? TemplateResult
  : T extends (...args: never[]) => infer Result
    ? typeof noChange extends Result
      ? TemplateResult | typeof noChange
      : TemplateResult
    : TemplateResult | typeof noChange;

function jsx<T extends string | Function>(
  type: T,
  config: Record<string, unknown>,
): JSXResult<T>;
function jsx(
  type: string | Function,
  config: Record<string, unknown>,
): TemplateResult | typeof noChange {
  if (typeof type === "function") {
    if (type.prototype instanceof HTMLElement) {
      let tagName = customElementRegistry.get(type);
      if (!tagName) {
        const CustomElement = type as new () => HTMLElement;
        const element = new CustomElement();
        tagName = element.localName;
        customElementRegistry.set(type, tagName);
      }
      return createElement(tagName, config);
    }
    const value: unknown = type(config);
    // Lit needs the sentinel at the original part to keep its current DOM.
    return value === noChange ? noChange : toTemplateResult(value);
  }
  return createElement(type, config);
}

function jsxFragment(fragment: { children?: unknown }) {
  return Array.isArray(fragment.children)
    ? fragment.children
    : [fragment.children];
}

export { jsx, jsx as jsxs, jsx as jsxDEV, jsxFragment as Fragment };
```

三条分支含义不同：字符串标签与自定义元素**类**都走 `createElement`（生成 `TemplateResult`）；普通函数被当作函数组件直接 `type(config)` 调用，返回值再经 `toTemplateResult` 归一化成 `TemplateResult`。`Fragment` 只把 children 摊成数组，单个 child 也会包成数组。

组件返回值有两类出口。

- **`noChange` 原样透传**。函数组件可以返回 Lit 的 `noChange` 哨兵，`jsx` 判定后<u>不做包装直接返回</u>。注释说明了原因——Lit 必须在这个原始 part 位置收到哨兵才能保留当前 DOM，包一层模板就失效了。类型层用 `JSXResult<T>` 的条件类型表达同一件事: 组件返回类型能容纳 `typeof noChange` 时，`jsx()` 的返回类型才是 `TemplateResult | typeof noChange`，否则只返回 `TemplateResult`。
- **其余返回值包成 `html`${value}``**。`toTemplateResult` 先判断 `isTemplateResult(value) && !isCompiledTemplateResult(value)`，合格就直接复用；字符串、`null`、普通数组等一律包进单表达式模板。这样 `<Label />`（组件返回 `"text"`）与 `<Empty />`（返回 `null`）在父级 children 处理里仍然表现为原来的字符串与空值，而不会被当成不透明的模板。

`src/utils/template-result.ts` 同时提供反向的 `unwrapTemplateResult`，把包装时挂上的原始值取回来：

```ts
// Each CommonJS entry bundles this module separately.
const wrappedValue = Symbol.for("@yukino.js/lit-jsx/component-value");

export function toTemplateResult(value: unknown): TemplateResult {
  if (isTemplateResult(value) && !isCompiledTemplateResult(value)) {
    return value;
  }
  return Object.assign(html`${value}`, { [wrappedValue]: value });
}

export function unwrapTemplateResult(value: unknown): unknown {
  return typeof value === "object" && value !== null && wrappedValue in value
    ? value[wrappedValue]
    : value;
}
```

标记键刻意用 `Symbol.for` 的全局注册符号而不是模块内 `Symbol()`: 每个 CommonJS 入口都会被 tsup 各自打一份 `template-result.ts`，模块级符号在多份副本间并不相等，只有注册表里的同名符号才能让"谁包装、谁拆包"跨入口对齐。`parseChildren`、`childrenAsText` 与 community 路由的渲染路径都会先 `unwrapTemplateResult` 再判断类型，所以组件返回值即使被包成模板，父级依旧能按字符串、`null` 或任意类型分支处理。

对自定义元素类，若本地 `customElementRegistry` 没有记录，运行时会 `new CustomElement()` 一次读 `localName` 并缓存——所以传进来的必须已经是定义好的 custom element（随包的 `customElement` 装饰器定义的类天然有记录）。

### 2.2 标签解析与命名空间

`createElement` 先解构掉 `children` / `ref` / `style` / `key`，再按覆盖表与默认表解析标签：

1. `window.customElements.get(type)` 命中 → `unsafeStatic(type)`（自定义元素优先）；
2. 否则查覆盖表 `elementOverrides[type]`（`assignElements` 写入）；
3. 再否则查 `defaultElementRegistry[type]`；
4. 都落空时用 `overrides.default ?? defaultElementRegistry.default`，初始是 `unsafeStatic("div")`。

默认表不再是一串手写标签，而是 `html-tag-names`、`svg-tag-names`、`mathml-tag-names` 三份清单的并集，每项包成 `unsafeStatic(tag)`；`resetElements()` 现在只清空覆盖表（`Object.create(null)`），不再复制默认表。`assignElements({ button: "my-button" })` 把字符串包成 `unsafeStatic` 后并入覆盖表，也接受 `literal`my-lit-button`` 这样的 `StaticValue`；测试覆盖了字符串覆盖、`StaticValue` 覆盖、覆盖 `default`，以及「textarea 映射到 div 时保留 children」等反转场景。

拿到标签后由 `resolveNamespace(type, parent?)` 决定用哪种模板：

- `svg` / `math` 两个根标签直接给出 `"svg"` / `"mathml"`；
- 有父元素时按父命名空间判断，并跳过 HTML 集成点（SVG 里的 `desc` / `foreignObject` / `title`）与 MathML 文本集成点（`mi` / `mn` / `mo` / `ms` / `mtext`），以及 `annotation-xml` 的 `text/html`、`application/xhtml+xml` 编码；
- 其余情况按标签归属判定，HTML 优先，其次 SVG，最后 MathML。

`sharedNamespaceTags` 收集同时在多个命名空间里存在的标签（实测 `a`、`audio`、`canvas`、`font`、`iframe`、`image`、`script`、`set`、`style`、`title`、`video`，以及 HTML 与 MathML 共有的 `image`、`select`、`var`），这些标签**必须看父节点**才能定命名空间。`createElement` 因此把它们包进一个私有指令 `contextualElement`：`render` 先返回占位，`update(part)` 从 `part.parentNode` 读出真实父元素再重建模板，等价于「渲染时才知道自己是 HTML 还是 SVG」。

### 2.3 props 编码：`spread` 指令

`parseProps(props, isNative, namespace)` 把 JSX props 转成带前缀的记录；`isNative` 表示标签来自默认表或覆盖表（不是自定义元素），只有原生标签才走这套编码，自定义元素一律按属性/属性赋值处理：

```ts
export function parseProps(
  props: Record<string, unknown>,
  isNative: boolean,
  namespace: ElementNamespace,
) {
  const parsedProps: Record<string, unknown> = Object.create(null);

  for (const propName of Object.keys(props)) {
    const value = props[propName];
    if (isNative) {
      if (value == null) continue;
      const eventName = getNativeEventName(propName);
      if (eventName) {
        parsedProps[`@${eventName}`] = value;
        continue;
      }
      if (namespace !== "html" && !/^on/i.test(propName)) {
        const attribute =
          namespace === "svg"
            ? find(svg, propName).attribute
            : propName === "className"
              ? "class"
              : propName;
        parsedProps[attribute] = value;
        continue;
      }
      if (propName === "class") {
        parsedProps[".className"] = value;
        continue;
      }
      // An empty download attribute still triggers a download. Remove the
      // attribute entirely when a link switches back to normal navigation.
      if (propName === "download") {
        if (value !== false) parsedProps.download = value === true ? "" : value;
        continue;
      }
      if (propName.includes("-")) {
        parsedProps[propName] = value;
        continue;
      }
      if (typeof value === "boolean") {
        parsedProps[`?${propName}`] = value;
      }
    }
    parsedProps[`.${propName}`] = value;
  }

  return parsedProps;
}
```

HTML 命名空间下 `download` 有专门分支：`true` 编码成空字符串 `""`（空属性也会触发下载），`false` 则**整个省略**该属性——否则链接从下载切回普通导航时残留的空 `download` 仍会让浏览器下载。

非 HTML 命名空间里不做 `.` / `?` 前缀编码，而是直接落到属性名上：SVG 用 `property-information` 的 `find(svg, propName).attribute` 把 `strokeWidth`、`viewBox`、`fillRule` 这类名字还原成 `stroke-width`、`viewBox`、`fill-rule`；MathML 只把 `className` 折成 `class`，其余原名照写，且 `on*` 开头的一律仍按事件处理。

事件名先过 `getNativeEventName`。`src/utils/event-utils.ts` 现在是一个直接判断的函数：只有 `onDoubleClick → dblclick` 是显式特例，其余 `/^on[A-Z]/` 的名字统一 `slice(2).toLowerCase()`。所以 `onKeyDown → keydown`、`onPointerRawUpdate → pointerrawupdate` 都自动成立，且 React 风格与 DOM 原生拼写（`onKeydown`）都能用。转出来的事件 prop 写成 `@${eventName}`。

`SpreadDirective extends AsyncDirective` 负责把这些标记真正落到 DOM：`@` 用 `element.addEventListener(name, this, options)`（指令自己实现 `handleEvent` 并转发到 `prevData` 中的 handler，host 取 `part.options?.host`）；`.` 直接写属性；`?` 真则 `setAttribute(name, "")`、假则移除；默认前缀先看是否需要命名空间——元素不在 HTML 命名空间且属性名带 `xlink:` / `xml:` / `xmlns:` 前缀（或就叫 `xmlns`）时改用 `setAttributeNS`，其余走 `setAttribute(key, String(value))`。

指令每次更新都先把传入对象浅拷贝到 `Object.create(null)` 的快照再使用（调用方复用可变对象也不会污染上一轮记录），顺序是先 `groom(next)` 再 `apply(next)`。`groom()` 处理"上一次有、这一次没有"的 prop：事件移除监听、`.` 属性先尝试 `delete`，`className` 走 `removeAttribute("class")`，字符串 IDL 属性清成 `""`，其它清成 `undefined`。`disconnected()` / `reconnected()` 还会随 DOM 摘挂事件监听；`apply()` 里新增事件监听时也只在 `isConnected` 为真时才 `addEventListener`，避免给已摘下的元素挂上孤儿监听。测试用 `spread` 直接搭配 `html` 模板验证 nullish 值被视为"省略"且不修改传入的数据对象：

```ts
const view = (data: Record<string, unknown>) => html`<input ${spread(data)} />`;
```

### 2.4 children：跳过空值，保留顺序

`parseChildren` 先把 `children` 整体 `unwrapTemplateResult`，摊平后再对每个元素拆一次包装，然后跳过 `boolean` 与 nullish，于是 `{cond && <div />}` 与 React 一样安全，组件返回的字符串也仍按文本处理。若 children 的**类型名**在覆盖表里有条目（例如 `assignElements({ string: "span" })`），会额外包一层 `html`<${wrapper}>${child}</${wrapper}>``；这是给文本节点做类型化包装的钩子，默认表不参与这一步。

`key` 在 `createElement` 里被解构掉，不会漏到 DOM；README 明说它只为 React 习惯而接受，Lit 的 diff 没有 key 语义。

### 2.5 两个内容受限标签的例外

`NO_CHILD_EXPRESSION_TAGS = new Set(["textarea", "template"])`。`createElement` 用 `tagName._$litStatic$` 取解析后的标签字符串做判断：

- **`<select>`**：把 `value` / `defaultValue` 从 spread 数据中摘出，作为**子表达式** `selectValue(value, defaultValue)` 放在 options 之后。原因是 lit-html 按文档顺序提交 part，开始标签里的 `spread` 先执行，那时 `<option>` 还不存在，设 `.value` 会被浏览器忽略并退回第一项。
- **`<textarea>` / `<template>`**：不渲染任何子表达式（HTML 解析器把内容当 raw text，lit-html 会警告）。`<textarea>` 额外调用 `withTextChildrenAsValue`：没有显式 `value`/`defaultValue` 时，把纯文本 children（字符串/数字，跳过 nullish 与 boolean）拼成 `defaultValue`；出现任何非文本 child 就放弃转换。这一步同样先 `unwrapTemplateResult`，所以 `<textarea><Label /></textarea>` 在 `Label` 返回字符串时仍能拿到 `"text"` 而不是空模板。`<template>` 直接丢弃 children。
- 这个判断基于**解析后的标签**，所以 `assignElements({ div: "textarea" })` 后 `<div>` 也会走 textarea 分支；反向覆盖则能恢复 children。

`SelectValueDirective` 把"受控 vs 非受控"做成明确的差异：`value != null` 时每次渲染都调 `applySelectValue`（数组则逐项设 `option.selected`，标量设 `select.value`）；`defaultValue` 时用 `appliedDefaultValue` 存一份字符串数组快照，只有数组内容变化时才重设 `option.defaultSelected` 并应用——因此等价的数组字面量不会覆盖用户操作，`form.reset()` 会恢复到最新默认值。

```ts
const previous = this.appliedDefaultValue;
if (
  !previous ||
  values.length !== previous.length ||
  values.some((item, index) => item !== previous[index])
) {
  this.appliedDefaultValue = values;
  // ...
}
```

### 2.6 SVG 与 MathML 模板

命名空间不只是类型问题：`static-html` 导出的 `html`、`svg`、`mathml` 三个标签函数生成的模板会被 Lit 按字符串缓存，同一个 `<circle>` 在三种命名空间下必须生成不同的模板字符串，否则会复用到错误的元素。

`createElement` 的处理是：

- 命名空间为 `html`：走原有 `html` 模板，`select` 与 `textarea` / `template` 的例外只在这个分支生效（MathML 里也有 `select`，但不会被当成 HTML 的受控 select）；
- 命名空间为 `svg` 且标签不是根 `svg`：用 `svg` 模板，并在标签名后插入 `SVG_SPACING`（两个空格）这个静态值；
- 命名空间为 `mathml` 且标签不是根 `math`：用 `mathml` 模板，插入 `MATHML_SPACING`（三个空格）；
- 命名空间为 `svg` / `mathml` 的根标签本身：仍用 `html` 模板，因为 `<svg>` / `<math>` 开标签由 HTML 解析器负责切换命名空间。

那两个空格常量是刻意留下的「模板指纹」：Lit 以模板字符串做缓存键，空白差异足以让三个命名空间的同名标签各自持有独立模板。

## 三、注册、挂载与类型层

`customElement(tagName)` 装饰器按两种形态处理：函数直接 `customElements.define`；descriptor 则返回带 `finisher(clazz)` 的 descriptor。两条路径都在 `customElements.define` **成功之后**才 `customElementRegistry.set(clazz, tagName)`——定义失败不会留下指向未注册类的记录。`src/utils/custom-element-registry.ts` 现在只是一个 `WeakMap<object, string>`，不再在模块顶层访问 `window`，也没有 `beforeunload` 清理（被取消的导航不应让当前文档的注册失效）。它同时是 JSX 类标签查 localName 的依据。

`createRoot(container)` 接受 `HTMLElement | DocumentFragment`，用静态 `Root._roots` `WeakMap<RootElement, Root>` 去重（容器被回收时映射自动消失）：同一容器重复调用会 `console.warn` 并返回已有 root。`root.render(value)` 调 Lit 的 `render` 并返回传入值；`root.unmount()` 渲染 `nothing`、注销映射并置 `_container = undefined`，此后 `render` 抛 `"Cannot render an unmounted root."`。

类型层是这套运行时的另一半，全部在 `src/jsx-runtime.ts`，并以 Preact 的 JSX 类型为底：

- `NativeEventProps` 从 `HTMLElementEventMap` 生成 `on${Capitalize<EventName>}`；
- `EventAlias` / `ReactEventProps` 显式列出 `onDoubleClick`、`onBeforeMatch`、`onCueChange`、`onPointerRawUpdate` 等 Preact 未覆盖的别名，只保留目标 TS lib 里真实存在的事件名；
- `KnownKeys<T>` 剔除 `form` 这类带字符串索引签名的 key，保证 `Omit` 精确；
- `ValueProps<T>` 把 `value`/`defaultValue` 按属性类型放宽（字符串属性也接受 number 与 `readonly string[]`，数字属性也接受 string），`ElementProps` 用 `Omit<EventProps, KnownKeys<T>>` 让自定义元素自己声明的 `onXxx` 回调属性获胜；
- `IntrinsicElements` 由 `HTMLElementTagNameMap`、`SVGElementTagNameMap` 里非 HTML 的部分、以及 Preact 的 `IntrinsicMathMLElements` 拼成，属性来自 Preact 的 `IntrinsicElements`（剔除事件、`children`、`ref`、`style`、`value`、`dangerouslySetInnerHTML`），最后留一个任意标签兜底。
- `JSX.Element` 从早期的 `unknown` 收紧为 `TemplateResult`，因此函数的返回类型标注与 `render()` 的返回类型可以真正约束住"必须返回模板或 `noChange`"。
- `JSX.ElementType` 是新增成员，取值为 `keyof IntrinsicElements | ((props: never) => unknown) | (new (...args: never[]) => HTMLElement)`，即标签名、函数组件与自定义元素类三选一。这个类型由 TypeScript 5.1 引入，README 明确本包以 **TypeScript 6** 测试。

`tests/types/jsx-types.tsx` 用 `@ts-expect-error` 钉住这些约束；例如自定义 `<student-form onSubmit={(values) => ...}>` 的回调参数不能被 `SubmitEvent` 污染，直接调用运行时 `jsx()` 时返回值可能含 `noChange` 也要被类型检查捕获。

:::tip[包里自带一份维护说明]

`skills/yukino-lit-jsx/SKILL.md` 与 `skills/yukino-lit-jsx/references/rendering.md`、`references/router.md` 随包发布，记录入口映射、渲染约定和路由细节；构建时由 `tsup.config.ts` 的 exit 钩子从 `.agents/skills/` 复制进 `skills/`。改实现前先读它，比从 README 猜要准。

:::

## 四、社区层：路由与图标

`community` 入口是可选的高层工具，不参与 JSX 转换本身：

- `createHashRouter(routes)` / `createBrowserRouter(routes)`（别名 `createHistoryRouter`）配置共享的 `router` 实例；`router.mode` 报告 `"hash"` 或 `"history"`，`router.stop()` 摘掉 URL 监听。
- 路由配置支持 `path` / `index` / `children`、`:params`、`*` catch-all、重定向 `{ path, to }` 与 `loader` / `action`；组件包括 `<route-view>`、`<route-outlet>`、`Link`、`NavLink`、`Form`、`Outlet(depth?)`、`Fetcher`。`Link` 会把 `target` / `rel` / `download` / `onClick` 等锚点属性透传到 `<a>`，并在点击时跳过带 `download`、`target` 非 `_self` 或 `href` 等于当前地址的情况；`NavLink` 复用 `Link`，只多算一个 `isActive` 来决定 `aria-current`。`HashLocation.push()` 用 `URL` 算出浏览器编码后的 fragment 再比较，等价但拼写不同的地址不会触发多余的 `hashchange`；`Fetcher.submit()` 在 `notify()` 之后立刻复核提交令牌，防止同步重入的第二次提交被第一次的结果覆盖。
- `Router.renderLeaf()` 与逐层元素渲染都先 `jsx(element, props)` 再 `unwrapTemplateResult`，把组件原始返回值交给 `<route-view>` 的渲染路径，避免包装模板在路由层被二次当作文本或空值处理。
- 所有 hook（`useParams` / `useLocation` / `useNavigate` / `useNavigation` / `useLoaderData` / `useActionData` / `useSearchParams` / `useMatch` / `useOutletContext`）都读同一个 router 实例。`<route-outlet>` 会沿父链（含 ShadowRoot 的 host）推断 depth。
- `icon(svg, className?)` / `iconWith(svg, { className, strokeWidth })` 去掉注释、折叠空白，并只改根 `<svg>` 开标签的 class/stroke-width，属性替换会解析引号、转义插入值；它们返回字符串且**不做 SVG 消毒**。
- `?raw` 由 tsup 的 `raw-import` 插件实现：相对/绝对路径 + `?raw` 读 UTF-8 文本并生成默认导出字符串，裸包名会被拒绝；`src/types/raw.d.ts` 提供类型。

## 五、边界与适用

:::warning[模块加载需要浏览器环境]

`community` 入口在导入时构造浏览器对象并定义 custom elements（核心入口的 `custom-element-registry.ts` 已不再依赖 `window`）。要在 SSR 或纯 Node 测试里导入这些入口，必须先准备 DOM（仓库测试用 jsdom 与 vitest `resolve.alias` 指向源码）。另外 SVG 助手返回字符串且不消毒，插入 DOM 前自行确保内容可信。

:::

**适用**

- 已有 Lit 项目想用 JSX 写模板，并希望 props 按 React 习惯书写（`class`/`className`、camelCase 事件、`style` 对象）。
- 需要把 HTML 标签名整体替换成另一套组件（README 里 WebXR/three.js 的原始动机），或需要给未知标签设置统一兜底。
- 需要 `<select>` / `<textarea>` 的 React 式表单语义，同时保留 lit-html 的高效 diff。

**不适用**

- 把它当通用 Lit 教程或 Lit 的替代品：通用主题归 h，本包只提供 JSX 运行时与少量胶水。
- 需要 keyed diff：README 明确 `key` 不参与 Lit 的差异算法。
- 直接用 `icon` 渲染不可信 SVG：`icon` 只改根开标签的 class / stroke-width，不做消毒。

## 六、交叉链接

- 同仓库的规范实现：[yukino-promises-a-plus](./yukino-promises-a-plus.md)，对照"公开 API 与编译器入口分离"的组织方式。
- 同仓库的缓存型包：[yukino-cache](./yukino-cache.md)，展示 `community` 之外另一条“本地结构 + 进程间通信”的组织路径。
- 前端专题索引：[index](./index.md)；React/Lit 通用主题由 h/docs 覆盖。

**小结**：lit-jsx 的全部工作可以读成一条流水线——编译器产出 `jsx(type, config)`，运行时判定"组件函数还是标签"，组件函数分支把返回值经 `toTemplateResult` 归一化成模板（`noChange` 例外原样透传），标签经覆盖表 / 默认表解析后由 `resolveNamespace` 选定 HTML、SVG 或 MathML 命名空间，`createElement` 用 `static-html` 对应标签函数生成模板，`parseProps` 把 props 编码成 `spread` 指令的操作码（非 HTML 命名空间里按 SVG/MathML 约定还原属性名），`<select>` / `<textarea>` 走两条后置子表达式特例。抓住这条线，剩下的类型层与 community 工具都是围绕它的加固与扩展。

## 复用同一个 props 对象会漏更新吗

第一次传入 `{ title: 'A' }`, 原地改成 B 再触发渲染. 如果 prevData 直接保留原对象, 比较时两边读到的都是 B

`SpreadDirective.update` 通过 `Object.assign(Object.create(null), spreadData)` 保存浅快照, 先 groom 再 apply. 这能区分顶层属性变化, 嵌套对象原地修改时引用仍然相同
