# 喜鹊酒馆 · Magpie Tavern

全中文的 AI 角色扮演 / 互动小说前端：角色卡（PNG / JSON）、世界书、预设、总结记忆、存档分支、立绘正则，
上下文交给 **Magpie** 路由到你要的具体模型来写。零 npm 依赖，自带 Node 运行时，数据只存在本机。

## 目录结构

```
喜鹊酒馆/
├─ 01-程序/            程序本体
│  ├─ 喜鹊酒馆.exe      启动器（起服务、最小化到任务栏）
│  ├─ server.js        本地服务：静态托管 + /api/chat 代理 + 配置 + 备份 + 保存
│  ├─ public/          前端（index.html / app.js / style.css / lib/cardparse.js）
│  ├─ runtime/         自带 node.exe（不入库，见 .gitignore）
│  ├─ config.example.json  配置样例，复制成 config.json 填自己的值
│  └─ assets/          图标
├─ 02-角色卡/          导出角色卡自动落这里
├─ 03-世界书/          导出世界书
├─ 04-对话记录/        导出对话（.md）
├─ 05-预设/            导出预设（.preset.json）
├─ 06-备份/            自动备份（留最近 50 份 + latest.json）
└─ 07-素材/            示例卡、外部导入素材
```

程序、数据、备份都在一个大文件夹里，整个拷走就能用。数据目录与 `runtime/`、`config.json` 已在 `.gitignore` 里排除。

## 启动

1. 双击 `01-程序/喜鹊酒馆.exe` → 起服务，缩到任务栏；
2. 双击桌面「喜鹊酒馆（浏览器）」或浏览器打开 `http://127.0.0.1:8787`（同时监听 80 和 8787）。

没有 exe 环境：`node 01-程序/server.js`。
配置文件：`01-程序/config.json`（首次用请复制 `config.example.json`）。

## 接 Magpie

⚙ 设置里填：

| 字段 | 说明 |
|---|---|
| 上游类型 | Magpie 路由（OpenAI 兼容） |
| baseURL / chatPath | 拼成最终地址，如 `http://127.0.0.1:3425` + `/chat/completions` |
| API Key | 以 `Authorization: Bearer` 发送，可留空 |
| 模型 model | 填具体模型名；填了就用它。留空时请求里不带 model 字段（是否接受取决于上游） |

- 右上「模型」下拉从 `baseURL + /models` 拉列表，支持筛选；点「验证」会发一个最小请求，显示上游**实际回传的 model**。
- 下拉里每个模型后面标了 `≤ 推荐 max_tokens`（按模型家族给的建议值）。
- 代理 `/api/chat` 支持任意 OpenAI 兼容端点；非兼容协议需要自己写 shim。

## 功能

- **角色卡**：PNG 内嵌 `chara` / `ccv3` 的 tEXt 分块，或 V1/V2/V3 JSON；支持导出 V2 JSON 和 **PNG 卡**（写入 chara + ccv3 块，可再导回）。
- **群聊**：左侧「＋ 群聊」勾选多个角色，每轮由一个角色发言（默认轮流，可在输入框上方切换本轮发言者）；群聊里所有角色设定、世界书一起注入，历史里标注每句是谁说的。
- **世界书**：关键词、次级关键词 + 逻辑、常驻、概率、depth 插入位置、order；支持**递归触发**（已注入条目的内容可再触发别的条目，设置里可关）。
- **预设**：系统提示 / 破限段 / 后置指令三层 + 采样参数 + 文风（小说体·对话体·剧本体）+ 人称（含「第三人称·你」）+ 输出字数 + 抢话；支持导入导出（本工具 JSON / SillyTavern 预设 / 纯文本）。
- **一键接入模型**：设置里提供 Magpie / OpenAI / DeepSeek / OpenRouter / Ollama / LM Studio 的快捷填入，填好地址后自动刷新模型列表。
- **总结剧情**：可选总结模型、格式（角色优先/剧情优先/表格）、记忆总容量、滚动更新；保存后可折叠旧消息（可展开/恢复），每轮自动注入【前情摘要】。
- **存档分支**：一条对话可存多个存档，随时切换、改名、复制、删除。
- **消息**：重写、多 swipe 切换、编辑、从任意一条重开、复制、删除。
- **正则立绘 / 卡内 HTML**：按卡里带的正则替换成图片（安全规则），HTML 渲染走消毒（去脚本/事件）。
- **用户人设**、**快捷指令条**、界面三档密度、响应式布局、使用说明面板。
- **数据**：浏览器 localStorage 存角色/对话/摘要/预设/存档；每次改动自动备份到 `06-备份\`；导出自动写入对应分类文件夹。

## 接口

- `POST /api/chat` — 代理对话（SSE 流式）
- `POST /api/models` — 拉模型列表（`baseURL + /models`）
- `POST /api/ping` — 探活并列出模型
- `GET/POST /api/config` — 读写 config.json
- `POST /api/backup` / `GET /api/backup` — 自动备份 / 列出备份
- `POST /api/save` — 导出写入对应分类目录（kind: card / worldbook / chat / preset / backup）
- `GET /api/health`

## 已知边界

只监听 127.0.0.1，无鉴权，不要暴露公网；PNG 只读不写；没有群聊和扩展系统；导入导出依赖浏览器；localStorage 约 5MB 上限。
