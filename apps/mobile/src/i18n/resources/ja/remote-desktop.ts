export const remoteDesktop = {
  unattendedAccessSessionActive:
    "現在のリモートデスクトップ接続を切断してから、このコンピューターで無人アクセスを有効にしてください。",
  unattendedAccess: "無人アクセスを許可",
  unattendedAccessHint:
    "同じ Ait アカウントでサインインしたほかのデスクトップからは、接続ごとの承認なしでこのコンピューターの画面を表示・操作できます。OS が画面収録や入力の許可を求める場合があります。",
  disabled:
    "リモートデスクトップを使うには、設定 → アプリ情報で「実験的な機能」を有効にしてください。",
  restricted: "両方のコンピューターの Ait Desktop で同じアカウントにサインインしてください。",
  declined: "ホストがリクエストを拒否しました。",
  timeout: "ホストが利用できないか、承認がタイムアウトしました。",
  busy: "ホストは使用中です。現在のセッションが終了してから再試行してください。",
  title: "リモートデスクトップ",
  noDevices:
    "ほかにオンラインのデスクトップはありません。もう一方のコンピューターで Ait Desktop を開き、このアカウントにサインインしてください。",
  open: "デスクトップを開く",
  consent: "承認が必要かどうかはホストの設定によって決まります。",
  desktopRequired: "リモートデスクトップを使用するには Ait Desktop が必要です。",
  unavailable: "現在のホストセッションでは画面を共有できません。",
  loading: "画面の状態を確認中…",
  gathering: "接続を準備中…",
  approval: "ホストの応答を待っています。リクエストコード {{code}}。",
  connecting: "画面に接続中…",
  connected: "接続済み",
  disconnect: "切断",
  watch: "画面を見る",
  control: "操作をリクエスト",
  retry: "再試行",
  keys: "画面をクリックするとキー入力が送信されます。Shift + Esc でキーボードを解放します。",
  lost: "ホストとの接続が終了しました。",
  network:
    "デスクトップに接続できません。両方のコンピューターのネットワークとオンラインサービスの TURN 設定を確認してください。",
} as const;
