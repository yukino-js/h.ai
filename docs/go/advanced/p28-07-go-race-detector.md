---
title: "Go十大常见错误第7篇：不使用-race选项做并发竞争检测"
---

## 前言

这是Go十大常见错误系列的第7篇：不使用`-race`选项做并发竞争检测。素材来源于Go布道者，现Docker公司资深工程师[Teiva Harsanyi](https://teivah.medium.com/)。

本文涉及的源代码全部开源在：[Go十大常见错误源代码](https://github.com/yukino-js/h.ai/tree/main/scripts/senior/p28)。

## 背景

并发编程里很容易遇到并发访问冲突的问题。

Go语言里多个goroutine同时操作某个共享变量的时候，如果一个goroutine对该变量做写操作，其它goroutine做读操作，假设没有做好并发访问控制，就容易出现并发访问冲突，导致程序crash。

大家可以看如下的代码示例：

```go
package main

import (
	"fmt"
)

func main() {
	c := make(chan bool)
	m := make(map[string]string)
	go func() {
		m["1"] = "a" // First conflicting access.
		c <- true
	}()
	m["2"] = "b" // Second conflicting access.
	<-c
	for k, v := range m {
		fmt.Println(k, v)
	}
}
```

上面的代码会出现并发访问冲突，2个goroutine同时对共享变量`m`做写操作。

通过`-race`选项，我们就可以利用编译器帮我们快速发现问题。

```bash
$ go run -race main.go
==================
WARNING: DATA RACE
Write at 0x00c000074180 by goroutine 7:
  runtime.mapassign_faststr()
      /usr/local/opt/go/libexec/src/runtime/map_faststr.go:202 +0x0
  main.main.func1()
      /Users/xxx/github/h.ai/scripts/senior/p28/data-race/main.go:11 +0x5d

Previous write at 0x00c000074180 by main goroutine:
  runtime.mapassign_faststr()
      /usr/local/opt/go/libexec/src/runtime/map_faststr.go:202 +0x0
  main.main()
      /Users/xxx/github/h.ai/scripts/senior/p28/data-race/main.go:14 +0xcb

Goroutine 7 (running) created at:
  main.main()
      /Users/xxx/github/h.ai/scripts/senior/p28/data-race/main.go:10 +0x9c
==================
1 a
2 b
Found 1 data race(s)
exit status 66
```

## 常见问题

一个常见的错误是开发者测试Go程序的时候，不使用`-race`选项。

尽管Go语言设计的目的之一是为了让并发编程更简单、更不容易出错，但Go语言开发者还是会遇到并发问题。

因此，大家在测试Go程序的时候，应该开启`-race`选项，及时发现代码里的并发访问冲突问题。

```bash
$ go test -race mypkg    // to test the package
$ go run -race mysrc.go  // to run the source file
$ go build -race mycmd   // to build the command
$ go install -race mypkg // to install the package
```

## 推荐阅读

- [Go十大常见错误第1篇：未知枚举值](./p28-01-unknown-enum-value.md)

- [Go十大常见错误第2篇：benchmark性能测试的坑](./p28-02-go-benchmark-inline.md)

- [Go十大常见错误第3篇：go指针的性能问题和内存逃逸](./p28-03-go-pointer.md)

- [Go十大常见错误第4篇：break操作的注意事项](./p28-04-break-for-switch-select.md)

- [Go十大常见错误第5篇：Go语言Error管理](./p28-05-go-error-management.md)

- [Go十大常见错误第6篇：slice初始化常犯的错误](./p28-06-go-slice-init.md)

- [Go编译器的race detector可以发现所有的并发冲突么？](https://medium.com/@val_deleplace/does-the-race-detector-catch-all-data-races-1afed51d57fb)

## 开源地址

文章和示例代码开源在GitHub: [Go语言初级、中级和高级教程](https://github.com/yukino-js/h.ai)。

个人网站：[yukino-js's knowledge base (kb)](https://yukino-js.github.io/h.ai)。

## References

- https://itnext.io/the-top-10-most-common-mistakes-ive-seen-in-go-projects-4b79d4f6cd65
- https://go.dev/doc/articles/race_detector
- https://medium.com/@val_deleplace/does-the-race-detector-catch-all-data-races-1afed51d57fb
