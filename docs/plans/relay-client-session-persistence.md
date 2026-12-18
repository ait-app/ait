# 客户端登录续期部署与验收

客户端行为见[统一登录](../operations/authing-client-login.md#登录保持)，节点授权与连接租约的关系见
[Hub](../architecture/hub.md#租约与状态)。历史期限调整见[旧登录保持方案](../archive/plans/relay-client-session-persistence.md)。

- [ ] 先部署支持续期且兼容旧客户端的中心，在实际 Authing 应用上启用离线授权，确认可获得续期凭据。
      检查各入口的 `session_refresh_enabled`，再发布客户端。没有续期凭据的旧会话需要重新登录才能启用续期。
- [ ] 用 Desktop、Android 和 iOS 安装包验证隔夜重开、回前台、断网重试和安全存储暂时不可用时的恢复。
      在旧令牌到期后确认原 Hub 仍在线，重启可用保存的新凭据登录。
- [ ] 验证多设备和 Web 多标签页的续期、退出、撤销和账号到期。确认退出用户登录不会撤销 daemon 的机器授权。
