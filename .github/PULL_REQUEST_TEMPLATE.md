## 改了什么 / What

<!-- 一两句话说清楚改了什么、为什么。关联的 Issue：Fixes #123 -->

## 怎么验证的 / How was it tested

- [ ] `agent`：`npx tsc --noEmit` + `npx tsx --test src/*.test.ts`
- [ ] `relay`：`npx tsc --noEmit` + `npx tsx --test src/*.test.ts`
- [ ] 改了界面：跑了相关的 `relay/test/ui-*.mjs`，附截图 / UI change: ran the related UI test, screenshots attached
- [ ] 改了安卓原生代码：`versionCode` 已加 1 / Bumped `versionCode` for native Android changes

## 注意 / Notes

- [ ] 没有提交密钥、服务器地址、私人路径、用户数据 / No secrets, server addresses, private paths or user data
- [ ] `shared/protocol.ts` 只加了可选字段 / Only optional fields added to `shared/protocol.ts`
