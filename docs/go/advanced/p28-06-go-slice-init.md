---
title: "Go十大常见错误第6篇：slice初始化常犯的错误"
---

## 前言

这是Go十大常见错误系列的第6篇：slice初始化常犯的错误。素材来源于Go布道者，现Docker公司资深工程师[Teiva Harsanyi](https://teivah.medium.com/)。

本文涉及的源代码全部开源在：[Go十大常见错误源代码](https://github.com/yukino-js/h.ai/tree/main/scripts/senior/p28)。

## 场景

假设我们知道要创建的slice的长度，你会怎么创建和初始化这个slice？

比如我们定义了一个结构体叫`Bar`，现在要创建一个slice，里面的元素就是`Bar`类型，而且该slice的长度是已知的。

### 方法1

有的人可能这么来做，先定义slice

```go
var bars []Bar
bars := make([]Bar, 0)
```

每次要往`bars`这个slice插入元素的时候，通过append来操作

```go
bars = append(bars, barElement)
```

`slice`实际上是一个结构体类型，包含3个字段，分别是

- array: 是指针，指向一个数组，切片的数据实际都存储在这个数组里。
- len: 切片的长度。
- cap: 切片的容量，表示切片当前最多可以存储多少个元素，如果超过了现有容量会自动扩容。

slice底层的数据结构定义如下：

```go
type slice struct {
	array unsafe.Pointer
	len   int
	cap   int
}

type Pointer *ArbitraryType
```

如果按照上面的示例先创建一个长度为0的slice，那在append插入元素的过程中，`bars`这个slice会做自动扩容。

如果`bars`的长度比较大，可能会发生多次扩容。每次扩容都要创建一个新的内存空间，然后把旧内存空间的数据拷贝过来，效率比较低。

### 方法2

在定义slice的时候指定长度，代码示例如下：

```go
func convert(foos []Foo) []Bar {
	bars := make([]Bar, len(foos))
	for i, foo := range foos {
		bars[i] = fooToBar(foo)
	}
	return bars
}
```

这行代码`	bars := make([]Bar, len(foos))`直接指定了slice的长度，无需扩容。

### 方法3

在定义slice的时候提前指定容量，长度设置为0，代码示例如下：

```go
func convert(foos []Foo) []Bar {
	bars := make([]Bar, 0, len(foos))
	for _, foo := range foos {
		bars = append(bars, fooToBar(foo))
	}
	return bars
}
```

这种方法也可以，也无需扩容。

那方法2和方法3哪种好一点呢？其实各有优缺点：

- 从效率上来说，方法2比方法3要高一点，因为方法3里调用了append函数，再对bars赋值，效率比直接通过`		bars[i] = fooToBar(foo)`要低一点。
- 从代码的可维护性来说，方法2不能通过append函数来插入元素，因为方法2里的slice定义的时候指定了长度，如果调用append，会扩容，往现有元素后面追加元素。方法3不能通过`bars[i] = `的方式来赋值，因为方法3里的slice定义的时候长度为0，如果使用`bars[1]=`，会触发`panic: runtime error: index out of range [1] with length 0`。

最后强烈推荐大家看看这道关于Go slice的面试题：[Go Quiz: 从Go面试题看slice的底层原理和注意事项](./p8.md)。

看完后你会彻底了解Go slice的原理和注意事项。

## 推荐阅读

- [Go十大常见错误第1篇：未知枚举值](./p28-01-unknown-enum-value.md)

- [Go十大常见错误第2篇：benchmark性能测试的坑](./p28-02-go-benchmark-inline.md)

- [Go十大常见错误第3篇：go指针的性能问题和内存逃逸](./p28-03-go-pointer.md)

- [Go十大常见错误第4篇：break操作的注意事项](./p28-04-break-for-switch-select.md)

- [Go十大常见错误第5篇：Go语言Error管理](./p28-05-go-error-management.md)

## 开源地址

文章和示例代码开源在GitHub: [Go语言初级、中级和高级教程](https://github.com/yukino-js/h.ai)。

个人网站：[yukino-js's knowledge base (kb)](https://yukino-js.github.io/h.ai)。

## References

- https://itnext.io/the-top-10-most-common-mistakes-ive-seen-in-go-projects-4b79d4f6cd65
