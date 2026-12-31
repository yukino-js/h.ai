---
title: "Go十大常见错误第4篇：for/switch和for/select做break操作的注意事项"
---

## 前言

这是Go十大常见错误系列的第4篇：for/switch和for/select做break操作退出的注意事项。素材来源于Go布道者，现Docker公司资深工程师[Teiva Harsanyi](https://teivah.medium.com/)。

本文涉及的源代码全部开源在：[Go十大常见错误源代码](https://github.com/yukino-js/h.ai/tree/main/scripts/senior/p28)。

## 场景

### 案例1

大家看看下面这段代码：

```go
for {
  switch f() {
  case true:
    break
  case false:
    // Do something
  }
}
```

如果函数调用`f()`返回的结果是`true`，进入到`case true`分支，会发生什么？会退出for循环么？

答案是：只退出了switch语句，并不会退出for循环，所以break后又继续执行for循环里的代码。

### 案例2

再看下面这段代码

```go
for {
  select {
  case <-ch:
  // Do something
  case <-ctx.Done():
    break
  }
}
```

同样地，如果执行了break语句，退出的只是select语句块，并不会退出for循环。

那在上面2种场景里，如何退出for循环呢？

可以结合label和break进行实现。

```go
loop:
	for {
		select {
		case <-ch:
		// Do something
		case <-ctx.Done():
			break loop
		}
	}
```

对于上面的代码，loop是一个label，`break loop`如果执行了就会退出for循环。

## 推荐阅读

- [Go十大常见错误第1篇：未知枚举值](./p28-01-unknown-enum-value.md)

- [Go十大常见错误第2篇：benchmark性能测试的坑](./p28-02-go-benchmark-inline.md)

- [Go十大常见错误第3篇：go指针的性能问题和内存逃逸](./p28-03-go-pointer.md)

- [Go switch使用说明](https://github.com/yukino-js/h.ai/tree/main/scripts/lesson6)

- [Go for/break使用说明](https://github.com/yukino-js/h.ai/tree/main/scripts/lesson7)

- [Go select语义](https://github.com/yukino-js/h.ai/tree/main/scripts/lesson29)

## 开源地址

文章和示例代码开源在GitHub: [Go语言初级、中级和高级教程](https://github.com/yukino-js/h.ai)。

个人网站：[yukino-js's knowledge base (kb)](https://yukino-js.github.io/h.ai)。

## References

- https://itnext.io/the-top-10-most-common-mistakes-ive-seen-in-go-projects-4b79d4f6cd65
- https://github.com/yukino-js/h.ai/tree/main/scripts/lesson6
- https://github.com/yukino-js/h.ai/tree/main/scripts/lesson7
