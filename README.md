# jinsb-tweaks

适用于 [jinsb](https://github.com/34306/jinsb) 的插件源，按 App 分目录维护，不限微信；当前已收录微信防撤回，后续可在 `tweaks/` 下加入其他 App 的插件

## 添加源

在 jinsb 的 Sources 页面添加：

```
https://history.iiong.com/jinsb-tweaks/
```

GitHub Pages 原始地址 `https://jaxsonwang.github.io/jinsb-tweaks/` 会跳转到上面的自定义域名，两个地址都可以添加

GitHub 仓库：[JaxsonWang/jinsb-tweaks](https://github.com/JaxsonWang/jinsb-tweaks)

## 已收录插件

| 插件 | App | 版本 | 说明 |
| --- | --- | --- | --- |
| 微信防撤回 | 微信 `com.tencent.xin` | 1.0 | 对方撤回消息时保留原消息，不显示撤回气泡和撤回提示 |

## 微信防撤回

已验证环境：

- iPhone 16 Pro Max（A18 Pro）
- iOS 27.0.1（24A446）
- jinsb 2.0.2
- 微信 App Store 版 8.0.81.35

需要 jinsb 2.0.2 或更高版本；jinsb 2.0.1 在 A15–A18 设备上无法向微信注入，见上游 [issue #66](https://github.com/34306/jinsb/issues/66)

不支持 LiveContainer，jinsb 需要直接安装并保留 arm64e

安装：

1. 在 Sources 页面添加源地址并安装“微信防撤回”
2. 确认插件开关已打开
3. 在 Apps 标签页选择“微信”并点按注入
4. 保持 jinsb 在后台，打开微信测试

注入只在当前微信进程内有效，微信被关闭或杀掉后需要重新注入

当前版本不显示 Toast 或横幅提示，只在 jinsb 日志中记录 `[防撤回] ... -> 吞掉(原消息保留)`

## 新增其他 App 插件

1. 在 `tweaks/<PluginName>/` 放入 `package.json`、`tweak.js`，可选 `icon.png`
2. App 插件在 `package.json` 里填写 `"app": "<bundle id>"`，插件 `id` 使用全局唯一值
3. 运行 `python3 tools/build_source.py` 重新生成 `public/`
4. 提交并推送到 `main`，GitHub Actions 会自动部署到 GitHub Pages

字段和 JS API 见 jinsb 的 [source_template/README.md](https://github.com/34306/jinsb/blob/main/source_template/README.md)

## 仓库结构

```
source.json                            jinsb 源信息
tweaks/<Plugin>/package.json           插件元数据、App 和设置项
tweaks/<Plugin>/tweak.js               插件脚本
public/                                GitHub Pages 提供的 jinsb 源目录
tools/build_source.py                  从 tweaks/ 生成 public/
.github/workflows/pages.yml            推送后自动构建并部署 Pages
```

## 本地构建

```bash
python3 tools/build_source.py
```

生成的 `public/` 就是 jinsb 源目录，可直接部署到任意 HTTPS 静态服务器
