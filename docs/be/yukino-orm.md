---
title: "yukino_orm 技术笔记"
description: "yukino_orm 是基于 database/sql 与纯 Go SQLite 驱动的 Knex 风格查询构建器: 引擎与 DSN、db 标签建表、标识符校验与参数绑定、读写与批量 Upsert、聚合分组、事务与 RETURNING 序列、游标流式读取"
local_path: "$HOME/github/yukino.go/libs/yukino_orm"
local_commit: "d4025a3fc05d7f1e45aa2cee8dbf4611db78c55d"
---

:::note[事实基线]

`$HOME/github/yukino.go` · `d4025a3fc05d`

源码入口 · [`engine.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/engine.go)、[`query.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/query.go)、[`filter.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/filter.go)、[`schema.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/schema.go)、[`query_exec.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/query_exec.go)、[`yukino_orm_test.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/yukino_orm_test.go)

**行为验证** · [`yukino_orm_test.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/yukino_orm_test.go)

`TestParameterBindingAndClone` 在 `Select(fields...)` 后修改原切片，又在克隆查询上追加 `WhereIn` 和 `Offset`。生成的列仍是 `age`，只有子查询带 `LIMIT -1 OFFSET ?`，可同时检查参数顺序与查询隔离。

:::

```mermaid
flowchart LR
    A["NewEngine(ctx, dsn)"] --> B["Engine.Table / Model"]
    B --> C["Query 累积 where / order / limit"]
    C --> D{"终结方法"}
    D -->|SQL| E["validate → 标识符校验"]
    E --> F["[ident] 引号 + ? 参数"]
    F --> G["runner: *sql.DB 或 *sql.Tx"]
    G --> H["Find / First / Pluck / Result"]
```

:::tip[读图要点]

**标识符与值分离**是这个库的安全模型: 列名、表名只允许 `^[A-Za-z_][A-Za-z0-9_]*$`, 一律用方括号引用; 值只经 `?` 绑定参数进入语句。表达式、子查询、JOIN 不在构建器的表达范围内, 需要时直接写 SQL 走 `Exec`/`Query`。

:::

`yukino_orm` (module `github.com/hangtiancheng/yukino.go/libs/yukino_orm`, `go.mod` 声明 `go 1.26.0`, 唯一直接依赖 `modernc.org/sqlite`) 是一个 SQLite 查询构建器, API 形态沿袭 Knex.js 的链式风格, 但底层只是 `database/sql`: 没有实体跟踪、没有关系加载、没有迁移框架。整个模块是扁平的十来个文件, 测试用 `CGO_ENABLED=0` 跑纯 Go 驱动。

## 定位与整体架构

| 文件                 | 职责                                                                          |
| -------------------- | ----------------------------------------------------------------------------- |
| `engine.go`          | `NewEngine`、`Exec`/`Query`、`Transaction`、`NextSequence` 与三个哨兵错误     |
| `query.go`           | `Query` 状态、`Select`/`OrderBy`/`Limit`/`Offset`/`Clone`/`AllowAll`、`SQL()` |
| `filter.go`          | `Where` 家族、`parseCondition` 与 `clause` 拼接                               |
| `query_exec.go`      | `Insert`/`Upsert`/`Update`/`Delete`/`Increment`/`Decrement` 与 `rowValues`    |
| `query_aggregate.go` | `Count`/`Exists`/`Sum`/`Avg`/`Min`/`Max`/`Pluck`/`Distinct`                   |
| `query_group.go`     | `GroupBy`/`Having`/`CountAs` 等别名聚合与 `Aggregate`                         |
| `query_stream.go`    | `Cursor`、`Find`/`First`/`Each` 与反射解码                                    |
| `schema.go`          | `db` 标签解析、`CreateTable`/`CreateIndex`/`DropTable`、标识符校验与引号      |
| `naming.go`          | `TableName`: 去指针/切片 → `toSnake` → 复数                                   |
| `log.go`             | 两个带颜色的 `log.Logger` (error / info)                                      |

`Engine` 同时持有 `db *sql.DB` 与 `runner` (一个满足 `ExecContext`/`QueryContext` 的接口)。普通引擎的 `runner` 就是 `db`; 事务里传入回调的 `Engine` 共享同一个 `db` 但 `runner` 是 `*sql.Tx`。所有查询最终都经 `q.engine.Exec`/`Query` 落到 `runner` 上, 因此**同一个 `Query` 方法在事务内外行为一致**。

## Engine 与连接

`NewEngine(ctx, dsn)` 打开并 `Ping` 数据库。DSN 可以是文件路径 (`shop.sqlite`)、URI (`file:shop.sqlite?mode=ro`) 或 `:memory:`。它会在 DSN 查询参数里补两个默认值: `_foreign_keys=on` 与 `_busy_timeout=5000` (已有 `_foreign_keys`/`_fk`、`_busy_timeout`/`_timeout` 时不覆盖)。对私有内存库 (`:memory:`) 调用 `SetMaxOpenConns(1)`——内存数据库附着在单个连接上, 第二条连接会看到一个空库。

| 成员                       | 说明                                                                              |
| -------------------------- | --------------------------------------------------------------------------------- |
| `DB()`                     | 暴露底层 `*sql.DB` 连接池; 事务里也返回外层池                                     |
| `Exec` / `Query`           | 在当前 `runner` 上执行手写 SQL, 值用 `?` 绑定; `Query` 返回的 `rows` 由调用方关闭 |
| `Table(name)` / `Model(v)` | 新建 `Query`; `Model` 用 `TableName` 推导表名                                     |
| `Transaction(ctx, fn)`     | 见下文                                                                            |
| `NextSequence(ctx, name)`  | 见下文                                                                            |
| `Close()`                  | 关闭连接池; 引擎应跨 goroutine 复用, 不要每次查询新建                             |

三个导出哨兵: `ErrNotFound = sql.ErrNoRows`、`ErrTableRequired`、`ErrMissingWhere`。

## 表名与建表

`TableName(value)` 剥掉指针以及切片/数组元素上的指针后取结构体名, 经 `toSnake` 再 `pluralize`: `Product` → `products`。`toSnake` 只在"前一个字符是小写字母或数字, 或后一个字符是小写字母"时才插入 `_`, 因此 `HTTPServer` → `http_server` 而不是 `h_t_t_p_server`。`Table("inventory")` 可以显式指定表名。

`CreateTable(ctx, model)` 按 `db` 标签把导出字段映射为列, 生成 `CREATE TABLE IF NOT EXISTS [products] (...)`:

| 标签                        | 行为                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| `CreatedAt time.Time`       | 列名 `created_at`, 类型 `DATETIME`                                        |
| `db:"sku"`                  | 显式列名; 省略时用 `toSnake(字段名)`                                      |
| `db:"id,auto"`              | `INTEGER PRIMARY KEY AUTOINCREMENT`; 写入时 Go 零值被省略, 由 SQLite 分配 |
| `db:"code,pk"`              | `PRIMARY KEY NOT NULL`, 不自增                                            |
| `db:"email,unique,notnull"` | 追加 `UNIQUE` / `NOT NULL`                                                |
| `db:",omitempty"`           | 结构体写入时跳过零值                                                      |
| `db:"-"`                    | 忽略该字段                                                                |

`fieldsOf` 在反射阶段就做校验: 列名必须匹配标识符正则、大小写不敏感地查重、未知的标签选项报 `orm: unknown db option`、没有任何映射字段报 `orm: no mapped fields`。类型映射 (`columnType`) 覆盖 `time.Time`/`sql.NullTime` → `DATETIME`, `sql.NullString` → `TEXT`, `sql.NullFloat64` → `REAL`, `sql.NullInt*`/`sql.NullBool` 与所有整型/布尔 → `INTEGER`, 浮点 → `REAL`, `[]byte` → `BLOB`, 字符串 → `TEXT`; `auto` 只允许用在 `INTEGER` 列上。

:::warning[建表只是便利方法]

复合主键、外键、自定义约束与后续 schema 变更都不在 `CreateTable` 的表达范围内, README 明确要求通过 `Exec` 写 SQL。可空字段请用指针或 `sql.Null*` 类型, NULL 扫描进非空数字/字符串会失败。

:::

`Query.CreateIndex(ctx, name, unique, columns...)` 与 `DropTable(ctx)` 要求 `Query` 上没有任何过滤或修饰 (`plainTable`), 否则报错。

## 链式查询构建

链式方法**修改接收者本身**。每个 goroutine 应创建自己的 `Query`, 需要分叉时先 `Clone()`; `Clone` 复制谓词切片, 但 `[]byte` 之类的绑定值仍然共享。构建期遇到的第一个错误被 `setErr` 记住, 由 `SQL()` 或终结方法返回——这就是"不静默出错"的落点。

```go
available := db.Table("products").Where("stock", ">", 0)
books := available.Clone().Where("category", "books")
stmt, args, err := books.SQL()
// SELECT * FROM [products] WHERE [stock] > ? AND [category] = ?
// args = [0, "books"]
```

### 条件

`parseCondition` 接受三种形态: 非空 `map[string]any` (键按字典序排序后组成一个带括号的合取)、`(column, value)` 等值、`(column, operator, value)`。所有 `Where*` 快捷方法都落到这三种之上, 例如 `WhereNull(f)` 就是 `Where(f, nil)`, `WhereNot(f, v)` 是 `Where(f, "!=", v)`。

- 操作符集合: `= == != <> < <= > >= IN NOT IN BETWEEN NOT BETWEEN LIKE NOT LIKE ILIKE`。`ILIKE` 对两侧都套 `lower()`; `LIKE` 沿用 SQLite 的 `%` 与 `_`。
- 等值/不等值比较遇 `nil` 自动改写成 `IS NULL` / `IS NOT NULL`。
- `OrWhere` 以及 `OrWhere*` 变体以下一个谓词为 OR 连接; README 提醒 SQLite 先算 AND 再算 OR, 混合时自行用 map 形态加括号。
- `WhereIn`/`WhereNotIn` 接受切片或数组: 空 `IN` 匹配零行, 空 `NOT IN` 直接报错 (SQL 语义上空集的 `NOT IN` 恒真, 构建器拒绝这种歧义)。`WhereBetween` 为闭区间。

### 选择、排序与分页

`Select(fields...)` 替换列清单并逐个校验标识符; `OrderBy(field, "desc"|"asc")` 追加排序; `Limit(n)` 的 0 表示不限; `Offset` 不依赖 `Limit`。

## 读写方法

| 方法                                                | 返回             | 要点                                                                 |
| --------------------------------------------------- | ---------------- | -------------------------------------------------------------------- |
| `Find(ctx, &rows)`                                  | `error`          | 填充切片 (可为指针切片); 行可以是结构体、`map[string]any` 或单列标量 |
| `First(ctx, &row)`                                  | `error`          | 空结果返回 `ErrNotFound`; 结构体读取忽略多余列, 但至少要匹配一列     |
| `Insert(ctx, rows...)` / `Upsert(ctx, row, key...)` | `sql.Result`     | 批量插入是一条语句, 要求各行列与顺序一致 (map 按键排序保证这一点)    |
| `Update(ctx, patch)` / `Delete(ctx)`                | `(int64, error)` | 影响行数; `Increment`/`Decrement` 默认步长 1, 同样返回行数           |

`rowValues(row, update)` 决定哪些列进入写入: map 必须非空且键为合法标识符, 重复列 (大小写不敏感) 报错; 结构体在 `update` 时跳过带 `pk` 的字段, `auto` 或 `omitempty` 字段为零值时省略。因此结构体更新默认**包含零值**, map 更新则是精确补丁。

`Upsert` 生成 `INSERT ... ON CONFLICT(conflict...) DO UPDATE SET ...`: 冲突列必须是已有主键或唯一索引的列, 更新集合是补丁中除去冲突列的部分; 只提供键列时退化为 `DO NOTHING`。

:::danger[写操作必须带 Where]

`Update`/`Delete`/`Increment`/`Decrement` 在没有 `where` 时返回 `ErrMissingWhere` (`"orm: use Where or AllowAll for a table-wide write"`)。确实要全表写入时, 在一个**全新**的 `Query` 上调用 `AllowAll()`。写方法还拒绝 `Select`/`OrderBy`/`Limit`/`Offset`/分组修饰, 避免生成语义不明的语句。

:::

## 聚合与分组

单值聚合 `Count`/`Exists`/`CountDistinct`/`Sum`/`Avg`/`Min`/`Max` 基于过滤后的**完整集合**计算, 忽略排序与分页; 数值聚合返回 `float64`, 空输入为 0。`Distinct(ctx, column)` 返回 `[]any`, `Pluck(ctx, column, &values)` 填充类型化切片, 二者都尊重排序与分页。

```go
var totals []struct {
    Category string
    Items    int
    Units    int64
}
err := db.Model(Product{}).GroupBy("category").
    CountAs("items").SumAs("stock", "units").
    Having("units", ">", 5).OrderBy("units", "desc").
    Aggregate(ctx, &totals)
```

分组查询的投影由 `groupSQL` 重写为"分组键 + 别名聚合", `Having` 与 `OrderBy` 引用的是这些输出列名, 所以 `CountAs`/`SumAs`/`AvgAs`/`MinAs`/`MaxAs` 的别名必须唯一。

## 事务与序列

`Transaction(ctx, fn)` 用 `BeginTx` 开启事务, 把 `{db, runner: tx}` 组成的新 `Engine` 交给回调; 回调返回 `nil` 则 `Commit`, 返回错误或 panic 则由 `defer tx.Rollback()` 回滚 (panic 继续向上传播)。`runner != db` 时再次调用会报 `orm: nested transaction`, 回调为 `nil` 报 `orm: transaction callback required`。回调里必须只用传入的 `tx` 引擎, 用外层 `db` 的查询不会加入事务。

`NextSequence(ctx, name)` 先 `CREATE TABLE IF NOT EXISTS yukino_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL)`, 再执行一条 `INSERT ... VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value`——自增与读取在同一条语句里完成, 首个值为 1; 在事务内调用时计数器随事务回滚。

## 流式读取

`Each(ctx, func(*Cursor) error)` 打开游标、逐行回调、自动 `Close`, 回调返回错误即停止。手动迭代用 `Cursor(ctx)` → `defer Close()` → 循环 `Next()` → `Decode(&row)` 或 `Scan(&a, &b)` → 结束后检查 `Err()`。一个打开的游标占用一条连接, 在单连接池 (内存库) 上必须先读完再做别的查询。

## 并发、边界与容错

- **线程安全边界**: `Engine` 可跨 goroutine 复用; `Query` 不可复用, 链式调用原地修改。
- **标识符校验**: `validName` 在 `Table`、`Select`、`OrderBy`、`GroupBy`、map 键、`db` 标签列名上统一执行; 方括号引用 (`quote`) 让缺失的列被当作列名报错而不是退化成字符串字面量。
- **构建期错误模型**: 错误记录后并不中断链式调用, `validate()` 与终结方法负责返回; `SQL()` 可以在不触库的情况下检视最终语句与参数。
- **驱动与测试**: `modernc.org/sqlite` 是纯 Go 实现, `CGO_ENABLED=0 go test ./...` 即可运行; race 套件需要 CGO 版驱动单独跑。并发测试使用 `t.TempDir()` 下的文件数据库, 因为私有内存库只有一条连接。

## 适用与不适用

**适用**:

- 以 SQLite 为存储的 CLI 工具、桌面应用、单机服务, 需要一层类型安全的查询构建而不是完整 ORM。
- 需要在事务里混用构建器与手写 SQL 的场景, 二者共用同一 `runner`。
- 教学与原型: 十个以内的源文件覆盖了反射映射、参数绑定、事务与游标的完整链路。

**不适用**:

- 需要关系加载、实体跟踪、迁移版本管理、多数据库方言——本库都没有。
- 表达式、子查询、JOIN 密集的查询: 构建器不覆盖, 应直接写 SQL。
- 高并发写入的热点库: SQLite 的单写者模型与 5 秒 busy timeout 需要在架构层面评估。

## 交叉链接

- 把查询结果挡在数据库之前的缓存层设计见 [yukino_cache_go](./yukino-cache.md)。
- 同样以"反射 + 标签"做行式映射与持久化的例子见 [yukino_skiplist](./yukino-skiplist.md)。

**核心源码文件清单**: `engine.go`、`query.go`、`filter.go`、`query_exec.go`、`query_aggregate.go`、`query_group.go`、`query_stream.go`、`schema.go`、`naming.go`、`log.go`、`yukino_orm.go`、`yukino_orm_test.go`、`README.md`。

## 批量插入怎么测原子性

准备三行数据, 让第二行违反唯一约束, 在事务结束后重新查询第一行和第三行

- 只断言返回 error, 无法发现第一行已经提交
- 使用独立查询检查新增行数为 0, 再用合法数据重试同一批次
- 对照 [`yukino_orm_test.go`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/yukino_orm_test.go) 的 [`TestBatchInsertIsAtomic`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/yukino_orm_test.go). 查询对象复用时另看 [`TestParameterBindingAndClone`](https://github.com/hangtiancheng/yukino.go/blob/main/libs/yukino_orm/yukino_orm_test.go), 避免上一条语句的条件串到下一条
