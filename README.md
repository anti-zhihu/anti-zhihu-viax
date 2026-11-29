# anti-zhihu-viax — 知乎反诈版（Via 基底）

基于官方 Via 浏览器 6.4.0（`via.apk`，versionCode 20250414）反编译重打包。**保留 Via 全部代码与行为**，只做包名/外观定制——知乎游客态页面在 Via 上可以正常打开（干净 WebView、无请求改写、Cookie 不被检测手术污染），这正是自研壳（`zhihu-antifraud-browser`）无法做到的，故换用 Via 作为内核。

产物：`anti-zhihu-viax-v1.0.0-unsigned.apk`（项目根目录，未签名，自行签名安装）。

## 与官方 Via / 自研壳的共存

| 应用 | 包名 | 说明 |
|---|---|---|
| 本项目 | `com.antifraud.zhihu.via` | Via 基底 + 反诈脚本 |
| 官方 Via | `mark.via` | 可继续共存安装 |
| 自研壳 | `com.antifraud.zhihu.browser` | 旧方案，保留对照 |

## 相对官方 via.apk 的全部改动（可复现，见 `build-anti-via.bat`）

1. **包名** `mark.via` → `com.antifraud.zhihu.via`：
   - `AndroidManifest.xml` 全局替换（package 属性、自定义权限 `com.antifraud.zhihu.via.permission.BROADCAST`、FileProvider authorities `com.antifraud.zhihu.via.provider`、桌面快捷方式 `res/xml{,-v22}/f.xml` 的 targetPackage/action/targetClass）
   - smali 中 82 处 `const-string "mark.via…"` 同步（广播 action / provider authority / 下载目录名），**类引用 `Lmark/via/` 未动**——smali 类路径保持原位
2. **版本** versionCode `20250414` → `1`，versionName `6.4.0` → `1.0.0`（apktool.yml）
3. **应用名** `Via` → `知乎反诈版`（`res/values*/strings.xml` 的 c1，含 zh-rCN/zh-rTW）
4. **图标**（与 anti-zhihu-app 一致的荒原图标）：
   - adaptive-icon 背景 `@color/a_`：白 → 知乎蓝 `#FF0066FF`（该色仅被图标背景引用）
   - 前景：删除 `drawable-anydpi-v21/ca.xml`（vector 变体，删变体不删资源条目 → 资源 ID 不变），`drawable-xxxhdpi/ca.png` 替换为荒原图 432×432（内容 88% 居中）
   - `mipmap-xxhdpi/ic_launcher.png` 替换为荒原图 144×144
5. **未改动**：dex 逻辑、WebView 配置、UA、assets、更新检查端点

## 反诈脚本 `scripts/via-antifraud.user.js`

Via 内置用户脚本引擎（27 个 GM_* API、@run-at document-start、unsafeWindow）。脚本移植自壳工程 hook.js + checker.js：

- **捕获**：patch 页面 fetch/XHR，观察评论写请求（POST/PUT 且 URL 含 comment、排除 like/report 等动词），从成功响应提取评论对象存 GM 存储，10 秒后自动检测
- **双视角检测**：旧版评论接口 `/api/v4/answers|articles/<id>/comments`（v5 被风控墙时依旧 200）
  - 登录视角：GM_xmlhttpRequest 默认带 Cookie
  - 游客视角：`anonymous: true`——Via 的 GM 实现中该参数完全跳过 Cookie 组装（逆向自 `d/g/e/c/e.smali`），等价壳工程的原生摘 z_c0，且**不污染浏览器 Cookie**
- **判定**：游客可见=正常发出；登录可见+游客缺失=仅自己可见（shadowban 嫌疑）；登录也不可见=未公开；403=该视角被风控、如实标注无法判定
- **限制**：无跨账号复核视角（脚本拿不到其他账号的 HttpOnly z_c0）；游客视角结果依赖 IP 信誉；仅支持 answer/article 两类资源

导入方式（二选一）：
1. 把 `via-antifraud.user.js` 传到手机，用本 APP 打开该文件（Via 识别 `.user.js` 自动进入安装页）；
2. 或 Via 菜单 → 设置 → 通用 → 脚本 → 右上 `+` → 导入（剪贴板/文件）。

## 构建

```
cd anti-zhihu-viax
cmd.exe //c build-anti-via.bat unpack   # via.apk -> via-dec（含全部修改后状态在 git 无,重做修改需按上表）
cmd.exe //c build-anti-via.bat pack     # via-dec -> 根目录 anti-zhihu-viax-v1.0.0-unsigned.apk
```

签名（自备 keystore）：

```
.build-env\android-sdk\build-tools\34.0.0\apksigner.bat sign --ks my.jks --out signed.apk anti-zhihu-viax-v1.0.0-unsigned.apk
```

## 已知事项

- dex 无签名自检（`GET_SIGNATURES` 0 处，仅 Crashlytics SDK 内部取签名）——重打包换签名不会被应用自身拒绝，已逆向确认
- 应用内更新检查仍连 viayoo.com：若提示更新**不要点**（下载的是官方版，签名不同无法覆盖安装）
- 真机验证状态：见根目录交付说明（安装、游客态知乎页面、图标/名称、脚本检测）
