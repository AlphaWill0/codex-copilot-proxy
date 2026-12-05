# Codex 的本地 GitHub Copilot 代理

让这台 Mac 上新建的 Codex 会话通过 GitHub Copilot SDK 发起模型请求。代理只监听 `127.0.0.1:49281`，由当前用户的 macOS 登录启动项运行。Copilot 拒绝请求时，调用会报错，不会切换到 OpenAI 额度。

## 在新 Mac 上安装

1. 登录 macOS 桌面并安装 Codex。也可以使用 ChatGPT 桌面应用内置的 Codex；安装器会自动查找。需要可访问目标模型的 GitHub Copilot Token，以及能下载 Node.js 和 npm 依赖的网络。本项目已在 Apple Silicon 上实测，Intel Mac 尚未实测。
2. 用自己的 GitHub 账号下载这个私有仓库，打开终端，进入包含 `install.sh` 的目录，运行以下命令。安装器会下载固定版本的 Node.js、核对 SHA-256，并按锁文件安装依赖，无需预装 Node.js 或使用 `sudo`。

   ```sh
   bash install.sh
   ```

3. 在终端的 `GitHub Copilot token:` 提示处粘贴 Token，按回车。输入时不会回显。Token 保存在当前用户的登录钥匙串，每台 Mac 的本地代理密钥单独生成。看到 `Installed for new Codex conversations` 后，新建一个 Codex 会话使用代理。已有会话可能仍沿用创建时的提供方。

## 验证与更换 Token

```sh
bash install.sh --verify
bash install.sh --set-token
```

`--verify` 会发送一条使用 Copilot 额度的随机校验请求，并按响应 ID 核对 SDK 上报的提供方、模型和输入输出 token 数。成功时输出 `"provider": "copilot"` 及用量。可在 `--verify` 后附上模型 ID。`--set-token` 会重新提示输入，在单独端口验证新 Token 后再切换服务。

## 升级与恢复

在新版本的源码目录运行 `bash install.sh` 即可升级，已有 Token 会从钥匙串读取。安装器先验证候选版本，再等待旧服务从 `launchd` 卸载。遇到临时注册冲突会重试，切换失败会尝试恢复上一个启动项并检查它能响应。切换期间正在进行的请求可能需要重试。

如果 Codex 一直重连，在 macOS 自带的终端运行以下命令，即使 Codex 无法回复也可以操作。

```sh
launchctl print "gui/$(id -u)/com.local.codex-copilot"
curl --noproxy '*' -fsS http://127.0.0.1:49281/health
```

如果端口能响应，先运行 `bash install.sh --verify` 检查上游；如果凭据已过期，运行 `bash install.sh --set-token`。若启动项缺失或服务未恢复，从已知可用的源码重新运行 `bash install.sh`。安装器会保留旧版本文件，并在切换前将已有启动项和 Codex 配置备份到该次安装的 `~/.local/share/codex-copilot/releases/<版本目录>/recovery/`。手动恢复配置前先对照备份，保留安装后新增的个人设置。

## 文件位置

| 位置 | 内容 |
| --- | --- |
| `src/` | HTTP 服务、Codex 输入转换、Copilot 请求、流式响应和钥匙串访问 |
| `scripts/` | 安装、登录启动项、Codex 配置和路由验证 |
| `test/` | 使用临时服务名和端口的 macOS 升级与回滚回归测试 |
| `~/.local/share/codex-copilot/` | 仅本机使用的运行时、已安装版本、模型目录、密钥和恢复副本 |
| `~/Library/Logs/codex-copilot/` | `requests.jsonl` 记录响应 ID 和 SDK 用量，`service.log` 记录服务诊断 |
