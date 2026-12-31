---
title: "Go常见错误第11篇：意外的变量遮蔽"
---

## 前言

这是Go常见错误系列的第11篇：Go语言中意外的变量遮蔽。素材来源于Go布道者，现Docker公司资深工程师[Teiva Harsanyi](https://teivah.medium.com/)。

本文涉及的源代码全部开源在：[Go常见错误源代码](https://github.com/yukino-js/h.ai/tree/main/scripts/senior/p28)。

## 什么是变量遮蔽

变量遮蔽的英文原词是 variable shadowing，我们来看看维基百科上的定义：

> In [computer programming](https://en.wikipedia.org/wiki/Computer_programming), **variable shadowing** occurs when a variable declared within a certain [scope](<https://en.wikipedia.org/wiki/Scope_(computer_science)>) (decision block, method, or [inner class](https://en.wikipedia.org/wiki/Inner_class)) has the same name as a variable declared in an outer scope. At the level of [identifiers](<https://en.wikipedia.org/wiki/Identifier_(computer_languages)>) (names, rather than variables), this is known as [name masking](https://en.wikipedia.org/wiki/Name_masking). This outer variable is said to be shadowed by the inner variable, while the inner identifier is said to _mask_ the outer identifier. This can lead to confusion, as it may be unclear which variable subsequent uses of the shadowed variable name refer to, which depends on the [name resolution](<https://en.wikipedia.org/wiki/Name_resolution_(programming_languages)>) rules of the language.

简单来说，如果某个作用域里声明了一个变量，同时在这个作用域的外层作用域又有一个相同名字的变量，就叫variable shadowing(变量遮蔽)。

```go
func test() {
	i := -100
	for i := 0; i < 10; i++ {
		fmt.Println(i)
	}
	fmt.Println(i)
}
```

比如上面这段代码，在for循环里面和外面都有一个变量`i`。

for循环里面`fmt.Println(i)`用到的变量`i`是for循环里面定义的变量`i`，for循环外面的`i`在for循环里面是不可见的，被遮蔽了。

## 常见错误

对于下面这段代码，大家思考下，看看会有什么问题：

```go
var client *http.Client
if tracing {
    client, err := createClientWithTracing()
    if err != nil {
        return err
    }
    log.Println(client)
} else {
    client, err := createDefaultClient()
    if err != nil {
        return err
    }
    log.Println(client)
}
// Use client
```

这段代码逻辑分3步：

- 首先定义了一个变量`client`
- 在后面的代码逻辑里，根据不同情况创建不同的client
- 最后使用赋值后的client做业务操作

但是，我们要注意到，在if/else里对`client`变量赋值时，使用了`:=`。

这个会直接创建一个新的局部变量`client`，而不是对我们最开始定义的`client`变量进行赋值，这就是variable shadowing现象。

这段代码带来的问题就是我们最开始定义的变量`client`的值会是`nil`，不符合我们的预期。

那我们应该怎么写代码，才能对我们最开始定义的`client`变量赋值呢？有以下2种解决方案。

### 解决方案1

```go
var client *http.Client
if tracing {
    c, err := createClientWithTracing()
    if err != nil {
        return err
    }
    client = c
} else {
    // Same logic
}
```

在if/else里定义一个临时变量`c`，然后把`c`赋值给变量`client`。

### 解决方案2

```
var client *http.Client
var err error
if tracing {
    client, err = createClientWithTracing()
    if err != nil {
        return err
    }
} else {
    // Same logic
}
```

直接先把`error`变量提前定义好，在if/else里直接用`=`做赋值，而不用`:=`。

### 方案区别

上面这2种方案其实都可以满足业务需求。我个人比较推荐方案2，主要理由如下：

- 代码会更精简，只需要直接对最终用到的变量做一次赋值即可。方案1里要做2次赋值，先赋值给临时变量`c`，再赋值给变量`client`。

- 可以对error统一处理。不需要在if/else里对返回的error做判断，方案2里我们可以直接在if/else外面对error做判断和处理，代码示例如下：

  ```go
  if tracing {
      client, err = createClientWithTracing()
  } else {
      client, err = createDefaultClient()
  }
  if err != nil {
      // Common error handling
  }
  ```

## 如何自动发现variable shadowing

靠人肉去排查还是容易遗漏的，Go工具链里有一个`shadow`命令可以帮助我们排查代码里潜在的variable shadowing问题。

- 第一步，安装`shadow`命令

  ```bash
  go install golang.org/x/tools/go/analysis/passes/shadow/cmd/shadow@latest
  ```

- 第二步，使用`shadow`检查代码里是否有variable shadowing

  ```bash
  go vet -vettool=$(which shadow)
  ```

比如，我检查后的结果如下：

```bash
$ go vet -vettool=$(which shadow)
# example.com/shadow
./main.go:9:6: declaration of "i" shadows declaration at line 8
```

此外，shadow命令也可以单独使用，不需要结合`go vet`。shadow后面需要带上package名称或者.go源代码文件名。

```bash
$ shadow example.com/shadow
11-variable-shadowing/main.go:9:6: declaration of "i" shadows declaration at line 8
$ shadow main.go
11-variable-shadowing/main.go:9:6: declaration of "i" shadows declaration at line 8
```

## 总结

- 遇到variable shadowing的情况，我们需要小心，避免出现上述例子里的情况。
- 可以结合`shadow`工具做variable shadowing的自动检测。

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

- [Go十大常见错误第10篇：Goroutine和循环变量一起使用的坑](./p28-10-go-goroutine-loop-var.md)

## 开源地址

文章和示例代码开源在GitHub: [Go语言初级、中级和高级教程](https://github.com/yukino-js/h.ai)。

个人网站：[yukino-js's knowledge base (kb)](https://yukino-js.github.io/h.ai)。

## References

- https://livebook.manning.com/book/100-go-mistakes-how-to-avoid-them/chapter-2/
