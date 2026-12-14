# 好友试用

好友在工作台的「设置 → 使用试用码」粘贴试用码，就能选择你开放的解析模型和编译模型。各自的收藏和胶囊存储在自己的浏览器里。模型请求中的文字和截图会经过你运行的转发服务，应用层不会存储它们。

## 发起者配置

准备一个可运行 Node.js 22 或更新版本的环境。跨网试用时，给转发服务提供一个好友能访问的 HTTPS 地址。先在本机 `127.0.0.1` 联调也可以，其他电脑访问不了这个地址。

1. 安装项目依赖并运行 `pnpm --filter @taste-agent/core build`。
2. 复制 [Neco Neon 示例配置](../scripts/trial-relay.neco.example.json)。核对 Neco 后台中这枚 Key 对应的分组、模型 ID 和接口协议。Gemini 原生接口的 Base URL 填域名根地址，OpenAI 兼容接口用 `"provider": "openai"`，Base URL 填兼容接口根地址（通常以 `/v1` 结尾）。示例中的 Neon 同时用于解析和编译，新增选项时在 `models` 中配置。请先确认解析模型支持图片和结构化输出。
3. 在服务商端为本次试用设置额度。把上游 Key 配置为转发服务的环境变量 `TASTE_TRIAL_UPSTREAM_KEY`，把 `node scripts/trial-relay.mjs --new-invite` 生成的随机凭据配置为 `TASTE_TRIAL_INVITE`。可以额外设置 `TASTE_TRIAL_EXPIRES_AT`，填写带时区的 ISO 日期时间。两项凭据都放在运行环境的秘密配置中。
4. 运行 `node scripts/trial-relay.mjs /path/to/relay-config.json`。默认监听 `127.0.0.1:43181`，可通过 `TASTE_TRIAL_HOST` 和 `TASTE_TRIAL_PORT` 调整。让 HTTPS 反向代理把 `/v1/models` 和 `/v1/generate` 转发到该服务，并关闭响应缓冲以便尽早把响应转给 Chrome。服务的每分钟请求限制和并发限制在进程内计算，重启后会重置。总费用使用上游额度控制。
5. 保持 `TASTE_TRIAL_INVITE` 和服务端一致，在发起者的终端运行 `node scripts/trial-relay.mjs --share-code https://your-trial-host.example`。把输出的一段试用码和扩展 ZIP 发给好友。替换服务端的 `TASTE_TRIAL_INVITE` 并重启即可停用旧码。

## 好友使用

1. 解压扩展 ZIP，在 Chrome 的 `chrome://extensions/` 开启开发者模式，加载包含 `manifest.json` 的文件夹。
2. 打开 Taste Agent，在「设置 → 使用试用码」粘贴试用码，点「连接并加载模型」。
3. 选择解析和编译模型，点「保存并启用试用」。可选做「测试所选模型」的文本连接检查，再收录一件网站或图片并解析，以验证图片输入。
4. 随时可以切回「自己的 API Key」，点击「保存模型设置」即可重新使用个人配置。
