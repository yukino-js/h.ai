---
title: "Go十大常见错误第10篇：Goroutine和循环变量一起使用的坑"
---

## 前言

这是Go十大常见错误系列的第10篇：Goroutine和循环变量一起使用的坑。素材来源于Go布道者，现Docker公司资深工程师[Teiva Harsanyi](https://teivah.medium.com/)。

本文涉及的源代码全部开源在：[Go十大常见错误源代码](https://github.com/yukino-js/h.ai/tree/main/scripts/senior/p28)。

## 常见错误

对于Go初学者，很容易犯的一个错误就是goroutine和循环变量结合在一起使用时，错误地使用了循环变量。

比如下面这个例子：

```go
ints := []int{1, 2, 3}
for _, i := range ints {
  go func() {
    fmt.Printf("%v\n", i)
  }()
}
```

这段程序的输出结果应该是什么？

Go初学者可能认为输出结果应该是`1 2 3`，但实际情况并不是。

这个例子里，3个goroutine共享同一个变量`i`，最后输出的结果大概率是输出`3 3 3`。

要解决这个问题，主要有2个解决方案。

### 解决方案1

把循环变量`i`作为goroutine函数的一个参数，编译器在执行`go func(i int)`时，就会解析到`i`的值，确保每个goroutine可以拿到自己想要的值。

```go
ints := []int{1, 2, 3}
for _, i := range ints {
  go func(i int) {
    fmt.Printf("%v\n", i)
  }(i)
}
```

### 解决方案2

创建一个新的变量，用于goroutine。

```go
ints := []int{1, 2, 3}
for _, i := range ints {
  i := i
  go func() {
    fmt.Printf("%v\n", i)
  }()
}
```

## 推荐阅读

- [Go十大常见错误第1篇：未知枚举值](./p28-01-unknown-enum-value.md)

- [Go十大常见错误第2篇：benchmark性能测试的坑](./p28-02-go-benchmark-inline.md)

- [Go十大常见错误第3篇：go指针的性能问题和内存逃逸](./p28-03-go-pointer.md)

- [Go十大常见错误第4篇：break操作的注意事项](./p28-04-break-for-switch-select.md)

- [Go十大常见错误第5篇：Go语言Error管理](./p28-05-go-error-management.md)

- [Go十大常见错误第6篇：slice初始化常犯的错误](./p28-06-go-slice-init.md)

- [Go十大常见错误第7篇：不使用-race选项做并发竞争检测](./p28-07-go-race-detector.md)

- [Go十大常见错误第8篇：并发编程中Context使用常见错误](./p28-08-go-context-management.md)

- [Go十大常见错误第9篇：使用文件名称作为函数输入](./p28-09-go-use-filename-as-input.md)

## 开源地址

文章和示例代码开源在GitHub: [Go语言初级、中级和高级教程](https://github.com/yukino-js/h.ai)。

个人网站：[yukino-js's knowledge base (kb)](https://yukino-js.github.io/h.ai)。

## References

- https://itnext.io/the-top-10-most-common-mistakes-ive-seen-in-go-projects-4b79d4f6cd65
