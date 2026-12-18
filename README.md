# 压缩键 compact-key

一个 Claude Code 插件：让 Claude 自己决定什么时候压缩（`/compact`）对话，以及压缩时要特别留下什么。

## 它做什么

- **press（压缩键）**：一件事做完、要换话题，或者对话已经很长时，Claude 可以自己按下它，并在 `keep` 里写清这次总结要特别保留的内容。等这一轮回复说完、对话空闲下来，插件就压缩主对话。如果这一轮还在收尾、压缩被拒，插件会隔几秒再试。
- **meter（看用量）**：告诉 Claude 主对话的记忆用了多少，离自动压缩线还有多远。
- **自动**：走到自动压缩线的 70% 时提醒 Claude 一次；走到 85% 时趁空闲自己压缩，免得一件事做到一半被打断。
- 子代理不能按压缩键。

## 安装

在终端版 Claude Code 的输入框里输入：

```
/plugin install compact-key --marketplace prism-pulse-h2hg5/compact-key
```

或者在命令行里：

```bash
claude plugin install compact-key --marketplace prism-pulse-h2hg5/compact-key
```

装的时候会先问要不要添加插件市场（`github:prism-pulse-h2hg5/compact-key`），输入 `y`；再选安装范围，直接按回车（用户范围）。

桌面版里 `/plugin` 用不了：点输入框旁边的 +，再点 Plugins，用 Add marketplace 添加 `prism-pulse-h2hg5/compact-key`，然后 Add plugin。

如果仓库是私有的：只有能在 GitHub 上看到它、并且电脑上已经存好 github.com 登录凭据的人才能安装（SSH 密钥，或者先运行 `gh auth login` 再运行 `gh auth setup-git`）。安装过程不会弹出登录。

需要支持插件模块（hooks modules）的较新版本 Claude Code。

## 开发

`claude plugin validate .` 检查插件，`claude plugin test .` 运行 `test/` 里的测试。
