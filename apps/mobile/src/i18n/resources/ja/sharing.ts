const sharedSharing = {
  sharedWithMeCount: "共有されたリソース（{{count}}）",
  incomingHostHint: "有効なホストと共有されたプロジェクトやワークスペースが一覧に表示されます。",
  showHostInHosts: "{{host}} をホスト一覧に表示",
  sharedByMeCount: "自分が共有（{{count}}）",
  action: "共有…",
  direct: "個人と共有",
  directHint: "メールアドレスまたはユーザー名で招待します。",
  openInvitations: "ウェブで招待を管理",
  openInvitationsError: "共有ページを開けませんでした。",
  invitation: {
    recipient: "メールアドレスまたはユーザー名",
    generate: "招待リンクを作成",
    copyLink: "リンクをコピー",
    signIn: "招待リンクを作成するには AIT にサインインしてください。",
    error: "招待リンクを作成できませんでした。",
  },
  directUnsupported: "このサービスは直接共有に対応していません。",
  manage: "管理",
  refresh: "更新",
  stop: "共有を停止",
  active: "有効",
  loading: "共有リソースを読み込み中…",
  hostSection: "共有",
  hostTitle: "このノードを共有",
  hostHint:
    "個人やグループに、このホスト上のすべてのプロジェクトとワークスペースへのアクセスを許可します。",
  shareTitle: "{{name}} を共有",
  resourceTitle: "リソースを共有",
  intro: "ホストがオンラインの間、招待した人やグループのメンバーはこのリソースを開けます。",
  projectHostHint: "選択したホスト上のこのプロジェクトとワークスペースを共有します。",
  hostUnavailable: "このホストは利用できません。接続して共有を管理してください。",
  scope: { node: "ノード", project: "プロジェクト", workspace: "ワークスペース" },
  scopeHint: {
    node: "このノード上のすべて",
    project: "このプロジェクトとワークスペース",
    workspace: "このワークスペースのみ",
  },
  status: {
    shared: "共有済み",
    rejected: "未共有 · {{code}}",
    waiting: "サービスを待機中",
    groupAdmin: "このグループを管理しています",
    groupMember: "グループメンバー",
  },
  nodeSettingsOnly:
    "この設定にはノード全体の共有が必要です。この共有でアクセスできるのはプロジェクトまたはワークスペースだけです。",
  ownerOnly:
    "共有を管理できるのはノード所有者だけです。共有されたリソースを再共有することはできません。",
  unsupported: "このノードは共有管理に対応していません。更新して再試行してください。",
  loadError: "共有設定を読み込めません。",
  updateError: "共有を更新できません。",
  stopError: "共有を停止できません。",
  emptyIncomingTitle: "まだ共有されたものはありません",
  emptyIncomingHint: "直接またはグループを通じて共有されたリソースがここに表示されます。",
  emptyOutgoingTitle: "何も共有していません",
  emptyOutgoingHint:
    "ワークスペースやプロジェクトのメニューを使うか、ホスト設定を開いてノード全体を共有してください。",
} as const;

export const sharing = {
  pageDescription:
    "ホスト、プロジェクト、ワークスペースを同僚と共有したり、共有されたものを確認したりできます。",
  ...sharedSharing,
  title: "共有",
  listError: "共有リソースを読み込めませんでした。",
};
