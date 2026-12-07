# GitHub 连接说明

本文记录本仓库与 `github.com/xiaozutongxue/ai-frontend-playground` 的连接配置与踩过的坑，
供换机器、换会话、或协助他人配置时照着走。

> **当前状态（2026-12-08）**：密钥已迁移到用户级 `C:\Users\Admin\.ssh\`，
> 仓库内不再保存任何私钥，克隆后直接 `git pull` / `git push` 即可。

---

## 一、当前生效的配置

| 项 | 值 |
|---|---|
| 远程 origin | `ssh://git@github.com/xiaozutongxue/ai-frontend-playground.git` |
| 协议 | SSH over **443**（`ssh.github.com:443`） |
| 密钥位置 | `C:\Users\Admin\.ssh\github_ed25519`（ED25519） |
| 密钥指纹 | `SHA256:bTW2Hz9dDG5QjUPr7e3i/LUFjO08dg24du1oPHWYBkY` |
| known_hosts | `C:\Users\Admin\.ssh\known_hosts` |
| SSH 配置 | `C:\Users\Admin\.ssh\config` |
| 仓库可见性 | **private** |

### `C:\Users\Admin\.ssh\config`

```
Host github.com
    HostName ssh.github.com
    Port 443
    User git
    IdentityFile C:/Users/Admin/.ssh/github_ed25519
    IdentitiesOnly yes

Host github-ssh443
    HostName ssh.github.com
    Port 443
    User git
    IdentityFile C:/Users/Admin/.ssh/github_ed25519
    IdentitiesOnly yes
```

写了 `github.com` 这个常规 Host 块，这样 **remote URL 里不用再写 `ssh.github.com:443`**，
git 直接连 `github.com`，由 config 改写到 443 端口。`github-ssh443` 别名保留，方便手工调试。

### 验证连通性

```powershell
ssh -T git@github.com
# 期望输出：Hi xiaozutongxue! You've successfully authenticated, but GitHub does not provide shell access.
```

> 注意：GitHub 的 `ssh -T` **总是以退出码 1 结束**，这是正常的（它不提供 shell），
> 只要打印了 `You've successfully authenticated` 就是通的。
> 在 PowerShell 里 stderr 会被包成红字 `NativeCommandError`，**别被它骗了**。

---

## 二、三个坑及解法

### 坑 1：`github.com:443` 不通 → 改走 `ssh.github.com:443`

git 的 **HTTPS** 通道被阻断，报错：

```
schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS (0x8009030e)
```

这是 Windows **Schannel 凭据问题**（不是网络封锁），HTTPS 用不了。
但 `ssh.github.com` 的 **443 端口是连通的** —— GitHub 为此专门提供了 SSH-over-443 通道。

→ 所以协议换成 SSH，端口 443，主机名用 `ssh.github.com`。

### 坑 2：UTF-8 BOM 让 OpenSSH 直接拒绝配置

Windows PowerShell 的 `>` / `Out-File` 默认写 **UTF-8 with BOM**，
OpenSSH 读到 BOM 会报：

```
Bad configuration option: \357\273\277host
Host key verification failed.
```

→ **写 SSH 配置和 known_hosts 必须用无 BOM 的 UTF-8**：

```powershell
[System.IO.File]::WriteAllText($p, $t, (New-Object System.Text.UTF8Encoding($false)))
```

### 坑 3：`C:\Users\Admin\.ssh\known_hosts` 曾被写坏

当时用 `ssh-keyscan ... 2>&1 | Out-File` 重定向，PowerShell 把**错误输出也写进了文件**，
结果 known_hosts 里混进了报错文本，而且 GitHub 的主机公钥**根本没写进去**：

```
gitee.com ssh-ed25519 AAAA...
ssh-keyscan : # ssh.github.com:443 SSH-2.0-91c8027f
锟斤拷锟斤拷浣嶇綅缃?琛?1 瀛楃: 282
+ ... thub.com:443 key ==="; ssh-keyscan -p 443 ssh.github.com 2>&1 | Out-F ...
+ CategoryInfo          : NotSpecified: (# ssh.github.com:443 SSH-2.0-91c8027f:String) [], RemoteCommandError
```

→ 已修复：过滤出合法行 + 直接写入 GitHub 官方三把主机公钥（ed25519 / ecdsa / rsa）。

**GitHub 官方主机公钥（`ssh.github.com`）：**

```
ssh.github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl
ssh.github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=
ssh.github.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCj7ndNxQowgcQnjshcLrqPEiiphnt+VTTvDP6mHBL9j1aNUkY4Ue1gvwnGLVlOhGeYrnZaMgRK6+PKCUXaDbC7qtbW8gIkhL7aGCsOr/C56SJMy/BCZfxd1nWzAOxSDPgVsmerOBYfNqltV9/hWCqBywINIR+5dIg6JTJ72pcEpEjcYgXkE2YEFXV1JHnsKgbLWNlhScqb2UmyRkQyytRLtL+38TGxkxCflmO+5Z8CSSNY7GidjMIZ7Q4zMjA2n1nGrlTDkzwDCsw+wqFPGQA179cnfGWOWRVruj16z6XyvxvjJwbz0wQZ75XK5tKSb7FNyeIEs4TT4jk+S4dhPeAUC5y+bDYirYgM4GC7uEnztnZyaVWQ7B381AK4Qdrwt51ZqExKbQpTUNn+EjqoTwvqNj4kqx5QUCI0ThS/YkOxJCXmPUWZbhjpCg56i+2aB6CmK2JGhn57K5mj0MNdBXA4/WnwH6XoPWJzK5Nyu2zB3nAZp+S5hpQs+p1vN1/wsjk=
```

> 更稳的做法是官方页面取：
> `https://api.github.com/meta` → `ssh_key_fingerprints`（SHA256 指纹）

---

## 三、换机器 / 新克隆的完整步骤

```powershell
# 1. 生成密钥（ED25519）
ssh-keygen -t ed25519 -C "dsh-agent@ai-frontend-playground" -f "$env:USERPROFILE\.ssh\github_ed25519"

# 2. 复制公钥并粘贴到 GitHub → Settings → SSH and GPG keys → New SSH key
Get-Content "$env:USERPROFILE\.ssh\github_ed25519.pub"

# 3. 写 SSH config（必须无 BOM！）
$cfg = @"
Host github.com
    HostName ssh.github.com
    Port 443
    User git
    IdentityFile $env:USERPROFILE/.ssh/github_ed25519
    IdentitiesOnly yes
"@
[System.IO.File]::WriteAllText("$env:USERPROFILE\.ssh\config", ($cfg -replace "`r`n","`n"), (New-Object System.Text.UTF8Encoding($false)))

# 4. 写入 known_hosts（必须无 BOM！）
$kh = @"
ssh.github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl
ssh.github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=
"@
[System.IO.File]::WriteAllText("$env:USERPROFILE\.ssh\known_hosts", ($kh -replace "`r`n","`n"), (New-Object System.Text.UTF8Encoding($false)))

# 5. 验证
ssh -T git@github.com

# 6. 克隆
git clone ssh://git@github.com/xiaozutongxue/ai-frontend-playground.git
```

**不需要**再设置 `core.sshCommand` —— 之前在项目内用 `core.sshCommand` 硬指向项目里的
`.ssh/config`，正是为了让私钥能待在仓库目录里。现在密钥已在用户目录，
这条配置已删除（`git config --unset core.sshCommand`）。

---

## 四、私钥安全

- 私钥**只**存在于 `C:\Users\Admin\.ssh\github_ed25519`，权限 `SYSTEM / Administrators / Admin` 完全控制。
- 仓库内**不再有**任何 `.ssh/` 目录。
- `.gitignore` 第 7 行保留了 `.ssh/` 规则作为双保险，防止将来有人又把密钥丢进项目目录。
- 公钥（可以公开）：`ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL/kdgEnY0l1k3GNNexOs3JSCPomD7+Mwr2kzJgjIxIt dsh-agent@ai-frontend-playground`

---

## 五、相关文档

- [`学习总计划.md`](./学习总计划.md) —— 阶段 1→6 总路线图
- [`session-8e385f35-合并记录.md`](./session-8e385f35-合并记录.md) —— 项目起源会话的完整记录
