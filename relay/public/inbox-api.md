# Awen 收件箱接入说明

把任何地方的消息推进 Awen 收件箱：一个 HTTP 接口，不用改 Awen。这份说明可以整份交给 AI，让它照着写脚本。

## 开始之前

1. 在 Awen 的「设置 › 外部接入」给这个来源起个名，生成一个地址。地址只显示一次，最后一段 `awi_…` 就是令牌。
2. 一个来源用一个令牌。令牌等于密码：放环境变量，不要写进代码、日志或聊天里。漏了就去设置里吊销。
3. 在同一个地方可以选「叫 Awen 看」或「只留底」。脚本不用管这个，接口也改不了它。

## 接口

```
POST {{BASE}}/api/inbox/hook
Authorization: Bearer <令牌>
Content-Type: application/json; charset=utf-8
```

设不了请求头的，用 `POST {{BASE}}/api/inbox/hook/<令牌>`，效果一样（地址里带着令牌，注意别进日志）。

### 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `key` | 文字或数字，最多 200 字 | 外部编号：这条在你那边的唯一标识，比如工单号。**建议都带上**，去重、更新、标完成都靠它。在同一个令牌里唯一 |
| `text` | 文字，最多 20000 字 | 正文 |
| `title` | 文字，最多 200 字 | 标题 |
| `from` | 文字，最多 60 字 | 谁说的，只用来显示 |
| `url` | 文字，最多 2000 字 | 原文链接 |
| `state` | `open` / `done` / `withdrawn` | 见下面「标完成和撤回」。平时不用写，新的一条写 `open` 也没关系。要和 `key` 一起用 |
| `files` | 数组，最多 20 个 | `[{ "name": "a.png", "mime": "image/png", "data": "<base64>" }]`，单个最大 50MB，整个请求最大 70MB。`mime` 可以不写。`data` 不要带 `data:…;base64,` 前缀 |

第一次推，`text`、`url`、`files` 至少有一个。

### 成功的返回

HTTP 200：

```json
{ "ok": true, "id": "ib1abc", "result": "added" }
```

| `result` | 意思 |
|---|---|
| `added` | 新收了一条 |
| `duplicate` | 这个 `key` 推过，内容和状态都没变，什么都没动（用户把那条删掉了、又推来一样的也是这个；有新内容才会当新的一条收） |
| `updated` | 原来那条换成了新内容 |
| `done` / `withdrawn` | 标成已处理 / 撤回了 |
| `reopened` | 重新打开了 |

文字超长**不会报错**：前面的部分照收，并在返回里说明，例如 `"truncated": ["text"]`、`"warnings": ["正文太长：最多 20000 字，你发了 23456 字，后面的没收"]`。不想丢内容，就把全文当文件放进 `files`。有 `warnings` 时请打印出来。

## 去重和更新

带同一个 `key` 再推就行，不用先查有没有：

- 内容一样：返回 `duplicate`，不会多一条，也不会再叫 Awen。所以超时、断线后可以放心原样重推。
- 内容变了：更新原来那条，没写的字段保持不变，写成空文字（`files` 写 `[]`）就是清空。`files` 要么不写，要么写全：会整个换掉，文件名和内容都一样才算没变。Awen 看过的会再看一次（来源设成「只留底」的不会）。
- 不带 `key`：每推一次就是新的一条，重推会重复。

时间戳、阅读数这种每次都变的东西别放进内容，不然每次都算更新。

## 标完成和撤回

事情在你那边已经办完了：

```json
{ "key": "ticket-42", "state": "done" }
```

发错了、不用管了，`state` 写 `withdrawn`。两种都会把那条归档，原文留着给用户查；Awen 专门为它挂的待确认卡片会一起撤掉。可以顺带写新的 `text`。

- 重复标返回 `duplicate`，可以放心重试。
- 标完以后不写 `state` 再推，内容变了只更新内容（返回 `updated`），没变返回 `duplicate`，都不会重新打开。要重新打开，明确写 `"state": "open"`。
- 用户或 Awen 自己处理掉的，你重推一样的内容不会把它翻出来。
- 只能动自己这个令牌推的。别的来源的 `key` 对你来说就是不存在，返回 404。

## 出错怎么办

出错时返回 `{ "error": "给人看的原因", "code": "给程序认的" }`。

| HTTP | `code` | 意思 | 要重试吗 |
|---|---|---|---|
| 400 | `bad_json` / `bad_key` / `bad_state` / `bad_file` / `too_many_files` / `empty` / `key_required` | 请求写错了，看 `error` | 不要，改对再推 |
| 401 | `bad_token` | 令牌不对或已吊销 | 不要，停下来告诉用户 |
| 404 | `not_found` | 标完成 / 撤回时，这个 `key` 没推过，或者早就清掉了 | 不要，跳过 |
| 405 | `method_not_allowed` | 只收 POST | 不要 |
| 413 | `too_large` | 文件或整个请求太大 | 不要，缩小再推 |
| 429 | `rate_minute` / `rate_day` | 推得太快，或今天的条数用完了 | 等响应头 `Retry-After` 那么多秒再推。`rate_minute` 最多等 60 秒；`rate_day` 要等到明天零点，脚本先退出就好 |
| 507 | `full` | 收件箱的文件满了 | 先不要，告诉用户去归档 |
| 5xx（其他） | `server_error` 等 | Awen 这边出错或正在更新 | 要：等 2、4、8、16 秒，最多试 5 次 |

连不上、超时：和 5xx 一样重试，带着同一个 `key`，不会重复。

## 限制

- 每个令牌每分钟 30 次请求、每天 500 条。`duplicate` 不占每天的条数，但算每分钟的次数。每分钟按整分钟算，到下一分钟就清零。
- 处理完的、只留底的，30 天没有更新就清掉，收件箱最多留 1000 条，更早的先清。清掉以后再推同一个 `key`，会当成新的一条。
- 每次换了令牌就是新来源，旧令牌推的条目，新令牌动不了。

## 怎么写脚本

- 定时跑的脚本，在本地记一份「`key` → 上次推成功的内容」，只推有变化的。推成功了再记。
- 上次还在、这次没有了的，推一次 `state: "done"`。先确认这次是真的查全了：查询失败时别把所有条目都标成完成。
- 别把密码、令牌、用户没打算分享的内容推进来。

## 能直接跑的示例

Python 3，只用标准库。把 `fetch_items()` 换成你自己的来源就行。

```python
#!/usr/bin/env python3
"""把某个来源的条目同步进 Awen 收件箱。用法：
AWEN_INBOX_URL={{BASE}}/api/inbox/hook AWEN_INBOX_TOKEN=awi_xxx python3 sync.py"""
import json, os, sys, time, urllib.error, urllib.request

URL = os.environ["AWEN_INBOX_URL"]
TOKEN = os.environ["AWEN_INBOX_TOKEN"]
STATE = os.environ.get("AWEN_INBOX_STATE", "awen-inbox-state.json")


def fetch_items():
    """换成你的来源：返回现在还没办完的全部条目，查询失败就抛异常。"""
    return [
        {"key": "ticket-42", "title": "登录页打不开", "text": "iPhone 上点登录没反应", "from": "小林"},
        {"key": "ticket-43", "title": "导出报表很慢", "text": "超过一万行就超时"},
    ]


def push(item):
    """推一条，返回结果；这条不该再试的返回 None。"""
    body = json.dumps(item, ensure_ascii=False).encode()
    headers = {"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json; charset=utf-8"}
    for attempt in range(5):
        wait = 2 ** (attempt + 1)
        try:
            req = urllib.request.Request(URL, body, headers, method="POST")
            with urllib.request.urlopen(req, timeout=30) as r:
                res = json.load(r)
            for w in res.get("warnings", []):
                print("注意：", item["key"], w, file=sys.stderr)
            return res
        except urllib.error.HTTPError as e:
            try:
                err = json.load(e)
            except ValueError:
                err = {"error": str(e)}
            if e.code == 429:
                wait = int(e.headers.get("Retry-After", 60))
                if wait > 120:
                    sys.exit(f"今天的条数用完了，{wait} 秒后再跑")
            elif e.code in (401, 507):
                sys.exit(err["error"])
            elif e.code < 500:
                print("没推成：", item["key"], err["error"], file=sys.stderr)
                return None
        except OSError as e:
            print("连不上，等会儿再试：", e, file=sys.stderr)
        time.sleep(wait)
    sys.exit("试了 5 次都不行，下次再跑")


def save(sent):
    with open(STATE + ".tmp", "w") as f:
        json.dump(sent, f, ensure_ascii=False)
    os.replace(STATE + ".tmp", STATE)


def main():
    try:
        with open(STATE) as f:
            sent = json.load(f)
    except FileNotFoundError:
        sent = {}
    items = {i["key"]: i for i in fetch_items()}
    for key, item in items.items():
        if sent.get(key) == item:
            continue
        # 写明 open：以前标过完成、现在又冒出来的，会重新打开
        res = push({**item, "state": "open"})
        if res:
            print(key, res["result"])
            sent[key] = item
            save(sent)
    for key in [k for k in sent if k not in items]:
        res = push({"key": key, "state": "done"})
        print(key, res["result"] if res else "跳过")
        del sent[key]
        save(sent)


if __name__ == "__main__":
    main()
```

最短的试一下：

```sh
curl -sS -X POST "{{BASE}}/api/inbox/hook" \
  -H "Authorization: Bearer $AWEN_INBOX_TOKEN" -H "Content-Type: application/json" \
  -d '{"key":"hello-1","text":"接通了","from":"测试"}'
```

不想组 JSON 的：`Content-Type: text/plain`，整个请求体就是正文（最大 1MB）；别的类型，整个请求体就是一个文件（文件名写在 `?name=`）。这两种的 `key`、`state`、`title`、`from`、`url` 都写在地址的参数里，文件附的话写 `?text=`。
