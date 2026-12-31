---
title: "Go 学习指南"
---

原文来自 [yukino-js/h.ai](https://github.com/yukino-js/h.ai)。

如果发现了本项目里的问题或者想了解本项目里还没涉及到的go语言技术栈，欢迎提交[issue](https://github.com/yukino-js/h.ai/issues/new)。

如果觉得本项目不错，欢迎给个**Star**。

## 基础篇

- [lesson0: scripts](./scripts.md)

- [lesson1: Go程序结构](./basics/lesson1.md)

- [lesson2: 数据类型：数字，字符串，bool](./basics/lesson2.md)

- [lesson3: 变量类型定义：全局变量，局部变量，多变量，零值](./basics/lesson3.md)

- [lesson4: 常量和枚举](./basics/lesson4.md)

- [lesson5: 运算操作符](./basics/lesson5.md)

- [lesson6: 控制语句if/switch](./basics/lesson6.md)

- [lesson7: 循环语句for/goto/break/continue](./basics/lesson7.md)

- [lesson8: 函数，闭包和方法](./basics/lesson8.md)

- [lesson9: 变量作用域](./basics/lesson9.md)

- [lesson10: 数组：一维数组和多维数组](./basics/lesson10.md)

- [lesson11: 指针pointer](./basics/lesson11.md)

- [lesson12: 结构体struct](./basics/lesson12.md)

- [lesson13: 切片Slice](./basics/lesson13.md)

- [lesson14: range迭代](./basics/lesson14.md)

- [lesson15: map集合](./basics/lesson15.md)

- [lesson16: 递归函数](./basics/lesson16.md)

- [lesson17: 类型转换](./basics/lesson17.md)

- [lesson18: 接口interface](./basics/lesson18.md)

- [lesson19: 协程goroutine和管道channel](./basics/lesson19.md)

- [lesson20: defer语义](./basics/lesson20.md)

- [lesson21: 并发编程之sync.WaitGroup](./basics/lesson21.md)

- [lesson22: 并发编程之sync.Once](./basics/lesson22.md)

- [lesson23: 并发编程之sync.Mutex和sync.RWMutex](./basics/lesson23.md)

- [lesson24: 并发编程之sync.Cond](./basics/lesson24.md)

- [lesson25: 并发编程之sync.Map](./basics/lesson25.md)

- [lesson26: 并发编程之原子操作sync/atomic](./basics/lesson26.md)

- [lesson27: 包Package和模块Module](./basics/lesson27.md)

- [lesson28: panic, recover运行期错误处理](./basics/lesson28.md)

- [lesson29: select语义](./basics/lesson29.md)

- [lesson30: go单元测试](./basics/lesson30.md)

- [lesson31: go性能测试](./basics/lesson31.md)

- [lesson32: go模糊测试](./advanced/p22.md)

## 进阶篇

- 常用关键字

  - [被defer的函数一定会执行么？](./advanced/p2.md)
  - [new和make的使用区别和最佳实践是什么？](./advanced/p4.md)
  - [receive-only channel和send-only channel的争议](./advanced/p30.md)

- 语言基础
  - [Go有引用变量和引用传递么？map,channel和slice作为函数参数是引用传递么？](./advanced/p3.md)
  - [一文读懂Go匿名结构体的使用场景](./advanced/p5.md)
  - [Go语言中fmt.Println(true)的结果一定是true么？](./advanced/p19.md)
  - [Go语言中命名函数参数和命名函数返回值的注意事项](./advanced/p21.md)
- 并发编程
  - [Go语言中Context并发模式](./advanced/p31-01-go-context.md)
- 泛型
  - [泛型：Go泛型入门官方教程](./advanced/p6.md)
  - [泛型：一文读懂Go泛型设计和使用场景](./advanced/p7.md)
  - [泛型：Go 1.18正式版本将从标准库中移除constraints包](./advanced/p17.md)
  - [泛型：什么场景应该使用泛型](./blog/when-to-use-generics.md)
- Fuzzing
  - [Fuzzing: Go Fuzzing入门官方教程](./advanced/p22.md)
  - [Fuzzing: 一文读懂Go Fuzzing使用和原理](./advanced/p23.md)
- Workspace mode工作区模式
  - [Go 1.18：工作区模式workspace mode简介](./advanced/p25.md)
  - [Go 1.18：工作区模式最佳实践](./blog/go1.18-workspace-best-practice.md)
- 语言规范
  - [Google的Go语言编码规范](./practice/style-google.md)
- Go开发中的常见错误
  - [第1篇：go未知枚举值](./advanced/p28-01-unknown-enum-value.md)
  - [第2篇：go benchmark性能测试的坑](./advanced/p28-02-go-benchmark-inline.md)
  - [第3篇：go指针的性能问题和内存逃逸](./advanced/p28-03-go-pointer.md)
  - [第4篇：for/switch和for/select做break操作退出的注意事项](./advanced/p28-04-break-for-switch-select.md)
  - [第5篇：go语言Error管理](./advanced/p28-05-go-error-management.md)
  - [第6篇：slice初始化常犯的错误](./advanced/p28-06-go-slice-init.md)
  - [第7篇：不使用-race选项做并发竞争检测](./advanced/p28-07-go-race-detector.md)
  - [第8篇：并发编程中Context使用常见错误](./advanced/p28-08-go-context-management.md)
  - [第9篇：使用文件名称作为函数输入](./advanced/p28-09-go-use-filename-as-input.md)
  - [第10篇：Goroutine和循环变量一起使用的坑](./advanced/p28-10-go-goroutine-loop-var.md)
  - [第11篇：意外的变量遮蔽(variable shadowing)](./advanced/p28-11-go-unintended-variable-shadowing.md)
  - [第12篇：冗余的嵌套代码](./advanced/p28-12-go-unnecessary-nested-code.md)
  - [第13篇：init函数的常见错误和最佳实践](./advanced/p28-13-go-package-init-function.md)
  - [第14篇：过度使用getter和setter方法](./advanced/p28-14-go-overuse-getter-setter.md)
  - [第15篇：interface使用的常见错误和最佳实践](./advanced/p28-15-go-interface-pollution.md)
  - [第16篇：any的常见错误和最佳实践](./advanced/p28-16-any-keyword.md)
- 高性能Go
  - [一文读懂Go 1.20引入的PGO性能优化](./advanced/p35.md)
  - [high performance go workshop](https://dave.cheney.net/high-performance-go-workshop/dotgo-paris.html)

- Go安全
  - [Go的全新安全漏洞检测工具govulncheck来了](./advanced/p32-01-go-vulnerability-management.md)
- Go版本演进
  - [Go 1.19要来了，看看都有哪些变化：第1篇](./advanced/p29.md)
  - [Go 1.19要来了，看看都有哪些变化：第2篇](./advanced/p29-part2.md)
  - [Go 1.19要来了，看看都有哪些变化：第3篇](./advanced/p29-part3.md)
  - [Go 1.19要来了，看看都有哪些变化：第4篇](./advanced/p29-part4.md)
  - [Go 1.20要来了，看看都有哪些变化：第1篇](./advanced/p33.md)
  - [Go 1.20要来了，看看都有哪些变化：第2篇](./advanced/p33-part2.md)
  - [Go 1.20要来了，看看都有哪些变化：第3篇](./advanced/p33-part3.md)
  - [Go 1.20要来了，看看都有哪些变化：第4篇](./advanced/p33-part4.md)
  - [Go 1.21的2个语言变化](./advanced/p34.md)

## Go Quiz

1. [Go Quiz: 从Go面试题看slice的底层原理和注意事项](./advanced/p8.md)

2. [Go Quiz: 从Go面试题搞懂slice range遍历的坑](./advanced/p13.md)

3. [Go Quiz: 从Go面试题看channel的注意事项](./advanced/p9.md)

4. [Go Quiz: 从Go面试题看channel在select场景下的注意事项](./advanced/p14.md)

5. [Go Quiz: 从Go面试题看分号规则和switch的注意事项](./advanced/p10.md)

6. [Go Quiz: 从Go面试题看defer语义的底层原理和注意事项第1篇](./advanced/p11.md)

7. [Go Quiz: 从Go面试题看defer的注意事项第2篇](./advanced/p12.md)

8. [Go Quiz: 从Go面试题看defer的注意事项第3篇](./advanced/p15.md)

9. [Go Quiz: Google工程师的Go语言题目](./advanced/p16.md)

10. [Go Quiz: 从Go面试题看panic注意事项第1篇](./advanced/p18.md)

11. [Go Quiz: 从Go面试题看recover注意事项第1篇](./advanced/p18-part2.md)

12. [Go Quiz: 从Go面试题看函数命名返回值的注意事项](./advanced/p20.md)

13. [Go Quiz: 从Go面试题看锁的注意事项](./advanced/p24.md)

14. [Go Quiz: 从Go面试题看变量的零值和初始化赋值的注意事项](./advanced/p26.md)

15. [Go Quiz: 从Go面试题看数值类型的自动推导](./advanced/p27.md)

16. [Go questions-golang.design](https://golang.design/go-questions/)

## Go标准库

![Go标准库脑图](../../src/assets/go/go-std-lib-mindmap.png)

- [Go标准库之log使用详解](./practice/std-01.md)

- [Go标准库之cmd命令使用详解](./practice/std-02.md)

## 实战篇

### 代码规范

- [Google的Go语言编码规范](./practice/style-google.md)
- [Go谚语 by Rob Pike](https://go-proverbs.github.io/)

### Web框架

#### Gin

- [当前流行的Go web框架比较以及Gin介绍](./practice/gin-01.md)
- [Gin源码结构解析](./practice/gin-02.md)

### RPC

#### gRPC

- [gRPC入门指引](./practice/rpc-01.md)
- [gRPC-Go入门教程](./practice/rpc-02.md)

### Databases

#### MySQL

- [Tutorial of go-sql-driver/mysql](./practice/mysql-01.md)

#### Redis

- [Tutorial of go-redis/redis](./practice/redis-01.md)

### Document Tools

#### Swagger

- [gin-swagger常见问题](./practice/swagger.md)

## CI/CD

- [Jenkins教程01：安装部署](./practice/devops-jenkins01.md)

## 外文翻译

1. [Go 中文速查表](./scripts.md)

1. [官方博文：Go开源13周年](./blog/13-years-of-go.md)

1. [官方博文：Go开发者调研方式改变了](./blog/survey-change.md)

1. [官方博文：什么场景应该使用泛型](./blog/when-to-use-generics.md)

1. [官方博文：Go工作区模式最佳实践](./blog/go1.18-workspace-best-practice.md)

1. [官方博文：Go 1.18发布啦！](./blog/go118-release.md)

1. [官方教程：Go fuzzing模糊测试](./advanced/p22.md)

1. [官方教程：Go泛型入门](./advanced/p6.md)

1. [官方博文：Go 1.18 Beta 2发布](./blog/go118-beta2.md)

1. [官方博文：Go官方推出了Go 1.18的2个新教程](./blog/go118-two-new-tutorial.md)

1. [官方博文：支持泛型的Go 1.18 Beta 1版本正式发布](./blog/go118beta1.md)

1. [官方博文：Go开源12周年](./blog/twelve-years-of-go.md)

## Go环境和工具

1. [GitHub上的项目go get连不上怎么办？](./advanced/p1.md)

2. [GoLand常用快捷键](./advanced/p1-part2.md)

3. [Mac的shell切换、环境变量设置以及软件安装问题](./advanced/p1-part3.md)

4. [Go testing缓存导致测试没执行的问题](./advanced/p1-part4.md)

5. [go install安装的不同Go版本的可执行程序和源码存放在哪里](./advanced/p1-part5.md)

6. [Mac系统查看Go开发相关的系统设置](./advanced/p1-part6.md)

## Go Book

- [The Go Programming Language-Go语言圣经](http://www.gopl.io/)
- [Go语言高级编程-chai2010.gitbooks.io](https://chai2010.gitbooks.io/advanced-go-programming-book/content/)
- [Go语言设计与实现-draveness.me](https://draveness.me/golang/)
- [Go设计模式-Tamer Tas@google](https://github.com/tmrts/go-patterns)
- [深入解析Go-tiancaiamao.gitbooks.io](https://tiancaiamao.gitbooks.io/go-internals/content/zh/)
- [码农桃花源-qcrao91.gitbook.io](https://qcrao91.gitbook.io/go/)
- [Go语言高性能编程-geektutu](https://geektutu.com/post/hpg-benchmark.html)
- [Go Under The Hood-golang.design](https://golang.design/under-the-hood/)
- [英文Go书籍list](https://github.com/dariubs/GoBooks)

## Go Blog

- [yukino-js's knowledge base (kb)](https://yukino-js.github.io/h.ai)
- [Russ Cox-Go团队负责人](https://research.swtch.com/)
- [Go Documentation](https://go.dev/doc/)
- [Golang GitHub Wiki](https://github.com/golang/go/wiki)
- [Go By Example](https://gobyexample.com/)
- [Golang By Example](https://golangbyexample.com/)
- [CS Professor Nilsson from KTH](https://yourbasic.org/golang/)
- [John Arundel](https://bitfieldconsulting.com/)
- [Dave Cheney](https://dave.cheney.net/)
- [Jaana Dogan-Pricipal Engineer at AWS](https://rakyll.org/about/)
- [go101.org](https://go101.org/article/101.html)
- [Valentin Deleplace-Google Engineer](https://medium.com/@val_deleplace)
- [Jay Conrod-Ex Google Go Team Member](https://jayconrod.com/posts)
- [Medium: A Journey with Go](https://medium.com/a-journey-with-go)
- [Teiva Harsanyi-100 Go Mistakes author](https://teivah.github.io/)
- [Carl M. Johnson.net-Tech Director of Spotlight PA](https://carlmjohnson.net/)
- [Alex Edwards-A full stack Web Developer](https://www.alexedwards.net/blog)
- [golang.design](https://golang.design/)
- [Amit Saha-Atlassian Engineer](https://echorand.me/)
- [Paschalis Tsilias-Grafana Engineer](https://tpaschalis.github.io/)
- [liwenzhou-李文周](https://www.liwenzhou.com/)
- [TalkGo发起人-杨文](https://maiyang.me/)
- [smallest-rpcx作者](https://colobu.com/)
- [ChangkunOu-欧长坤](https://changkun.de/blog/)
- [chai2010-柴树杉](https://chai2010.cn/about/)
- [cch123-曹春晖](https://xargin.com/)
- [halfrost-Dezhi Yu](https://halfrost.com/)
- [draveness-左书祺](https://draveness.me/)
- [unknwon-无闻](https://unknwon.io/)
- [strikefreedom-Andy Pan](https://strikefreedom.top/)
- [qcrao-码农桃花源](https://qcrao.com/)
- [geektutu-极客兔兔](https://geektutu.com/)
- [topgoer.com](https://www.topgoer.com/)
- [topgoer.cn](https://topgoer.cn/)
- [涛叔-taoshu.in](https://taoshu.in/)
- [jianyu chen](https://eddycjy.com/)
- [Zhiyun Luo-Tencent IEG Developer](https://www.luozhiyun.com/)

## Go Video

### YouTube

- [Gopher Academy](https://www.youtube.com/@GopherAcademy)

- [GopherCon Talks Since 2014](https://www.youtube.com/c/GopherAcademy/videos)

- [GoLab Conference Since 2018](https://www.youtube.com/channel/UCMEvzoHTIdZI7IM8LoRbLsQ/featured)

- [Basics, Intermediate, Advanced Go Tutorials-Bitfield Consulting](https://www.youtube.com/c/BitfieldConsulting)

- [TutorialEdge Golang Development](https://www.youtube.com/watch?v=W5b64DXeP0o&list=PLzUGFf4GhXBL4GHXVcMMvzgtO8-WEJIoY)

## Go Community

- GoCN： https://github.com/gocn/opentalk
- Go夜读：https://github.com/talkgo/night

## Go News

- https://go.dev/blog/
- https://twitter.com/_rsc
- https://twitter.com/rob_pike
- https://twitter.com/golang
- https://twitter.com/golangweekly
- https://twitter.com/GolangTrends
