# 喜鹊酒馆 · 安卓版

一个真正装在手机上的独立 App：把网页界面 + 模型调用 + 配置 + 保存文件都放在手机里，不依赖电脑。
（电脑版用的是 server.js，这里用 Java 写了一个同样接口的小服务 LocalServer.java。）

## 怎么用

1. 安装 apk（手机上要允许「安装未知来源应用」）
2. 打开 App → 点左下角 `☰` → `⚙ 模型与生成设置`
3. 填模型地址（baseURL）、API Key、模型（或从列表里选）
4. 开始聊

模型地址要手机能访问到：云端 API 直接填官方地址；想连电脑上的 Magpie，就填电脑的局域网 IP
（例如 `http://192.168.1.20:3425`，需要电脑上的 Magpie 监听局域网、防火墙放行）。

数据存在手机里（WebView 本地存储）。导出 / 备份会保存到手机的 `下载/喜鹊酒馆/…` 下面。

## 目录

| 文件 | 作用 |
|---|---|
| `AndroidManifest.xml` | 应用信息、权限、入口 |
| `src/.../MainActivity.java` | WebView 壳（加载本机服务、文件选择） |
| `src/.../LocalServer.java` | 本机 HTTP 服务：静态页面 + `/api/chat` 代理 + 配置 / 模型 / 保存 / 备份 |
| `assets/www/` | 前端文件，由 `build.ps1` 从 `01-程序/public` 同步（不入库） |
| `res/` | 图标、字符串 |
| `keystore/` | 应用签名密钥（不入库；升级要沿用同一个，否则覆盖安装失败） |
| `build.ps1` | 一条命令构建 apk（不依赖 Gradle） |

## 构建

需要 JDK 17 和 Android SDK（platform 34、build-tools 34.0.0）。

```powershell
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

产物：`build\xique-tavern-android-<版本>.apk`
