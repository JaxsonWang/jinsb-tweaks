# jinsb-tweaks

适用于 [jinsb](https://github.com/34306/jinsb) 的 JavaScript 插件源，按 App 分目录维护

## 添加插件源

在 jinsb 的「源」页面点「+」，粘贴以下地址

```text
https://raw.githubusercontent.com/JaxsonWang/jinsb-tweaks/refs/heads/main/public/repo.json
```

确认「Jaxson Tweaks」加载成功后，如果之前添加过旧源，可以左滑移除旧源，已安装的插件会保留

## 当前插件

| 插件 | 目标 | 版本 | 说明 |
| --- | --- | --- | --- |
| 微信防撤回 | 微信 `com.tencent.xin` | 1.1.0 | 对方撤回消息时保留原消息，并在聊天流中插入居中灰色系统提示（可在设置中开关） |

## 微信防撤回

已验证环境：

- iPhone 16 Pro Max（A18 Pro）
- iOS 27.0.1（24A446）
- jinsb 2.0.2+
- 微信 App Store 版 8.0.81.35

需要 jinsb 2.0.2 或更高版本；jinsb 2.0.1 在 A15–A18 设备上无法向微信注入，见上游 [issue #66](https://github.com/34306/jinsb/issues/66)

不支持 LiveContainer，jinsb 需要直接安装并保留 arm64e

安装：

1. 在「源」页面打开「Jaxson Tweaks」
2. 安装“微信防撤回”，确认插件开关已打开
3. 在 Apps 标签页选择“微信”并点按注入
4. 保持 jinsb 在后台，打开微信测试

注入只在当前微信进程内有效，微信被关闭或杀掉后需要重新注入

功能与设置：

- 对方撤回消息时保留原消息，默认在聊天流中插入原生居中灰色提示（如 `"昵称" 阻止了一条撤回消息`），不弹系统通知、不增加未读红点
- 可在插件设置中关闭「聊天中显示防撤回提示」，切换为静默保留原消息
- 可在插件设置中开启「自己撤回也保留」（默认关闭，自己撤回照常执行）
- 每次命中都会在 jinsb 日志中写入 `[防撤回]` 诊断记录

## 新增插件

1. 在 `tweaks/<PluginName>/` 放入 `package.json`、`tweak.js`，可选 `icon.png`
2. App 插件在 `package.json` 里填写 `"app": "<bundle id>"`，插件 `id` 使用全局唯一值
3. 运行 `python3 tools/build_source.py` 重新生成 `public/`
4. 将插件源码和生成的 `public/` 一起提交并推送到 `main` 分支，GitHub Raw 会直接提供这些文件

字段和 JS API 见 jinsb 的 [source_template/README.md](https://github.com/34306/jinsb/blob/main/source_template/README.md)

## 目录结构

```text
source.json                            jinsb 源信息
tweaks/<Plugin>/package.json           插件元数据、目标 App 和设置项
tweaks/<Plugin>/tweak.js               插件脚本
public/                                构建后可直接部署的 jinsb 源目录
tools/build_source.py                  从 tweaks/ 生成 public/
```

## 本地构建

```bash
python3 tools/build_source.py
```

生成的 `public/` 包含 `repo.json`、内嵌脚本的插件 JSON 和图标
