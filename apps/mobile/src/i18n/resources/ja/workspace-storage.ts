export const workspaceStorage = {
  title: "ワークスペースのストレージ",
  description: "このホスト上の各ワークスペースのフォルダが使用しているディスク容量です。",
  calculate: "計算",
  recalculate: "再計算",
  calculating: "計算中…",
  empty:
    "まだ計測されていません。計算では各ワークスペースのフォルダを読み取るため、大きなフォルダが多いと数分かかることがあります。",
  noWorkspaces: "このホストには計測できるワークスペースがありません。",
  offline: "ワークスペースのストレージを表示するには、このホストに接続してください",
  upgrade: "ワークスペースのストレージを表示するには、このホストを更新してください。",
  restricted:
    "ワークスペースのストレージは、ホスト全体にアクセスできるユーザーにのみ表示されます。",
  loading: "前回の計算結果を読み込み中…",
  progress: "計測中… {{done}} / {{total}}",
  summary: "合計 {{size}} · 計算: {{time}}",
  summaryAtLeast: "合計 {{size}} 以上 · 計算: {{time}}",
  total: "合計 {{size}}",
  totalAtLeast: "合計 {{size}} 以上",
  notListed: "この計算の後に追加されたワークスペース: {{added}}。再計算すると含まれます。",
  selectAll: "すべて選択",
  selectWorkspace: "{{name}} を選択",
  archive: "アーカイブ",
  archiveWorkspace: "{{name}} をアーカイブ",
  archiveSelected: "選択項目をアーカイブ（{{selected}}）",
  archivingSelected: "アーカイブ中 {{done}} / {{total}}…",
  frees: "{{size}} を解放",
  freesAtLeast: "{{size}} 以上を解放",
  freesUnknown: "解放される容量は未計測です",
  measuring: "計測中…",
  atLeast: "{{size}} 以上",
  keepsFiles: "アーカイブしてもこれらのファイルはディスクに残ります",
  insideFolder:
    "{{folder}} 内にあります。このフォルダは、中の最後のワークスペースをアーカイブすると削除されます",
  freesNothing: "ディスク容量は解放されません。アーカイブしてもファイルは削除されません。",
  commitsStay: "ブランチ上のコミットは、worktree のリポジトリに残ります。",
  missing: "フォルダが見つかりません",
  failed: "フォルダを読み取れませんでした",
  single: {
    closes: "このワークスペースのエージェントとターミナルは終了します。",
    frees: "アーカイブすると {{folder}} が削除され、{{size}} が解放されます。",
    freesAtLeast: "アーカイブすると {{folder}} が削除され、{{size}} 以上が解放されます。",
    freesUnknown: "アーカイブすると {{folder}} が削除されます。サイズは未計測です。",
    missing:
      "{{folder}} は計測時に見つかりませんでした。再び存在する場合、アーカイブすると削除されます。",
    held: "{{folder}} は、ほかのワークスペースが中にある間はディスクに残ります: {{names}}。それらがなければ、アーカイブすると削除されます。",
    wholeFolder:
      "これはこのフォルダ内の最後のワークスペースのため、フォルダの中身がすべて削除されます。すべての worktree とその未コミットの変更、およびそこにクローンされたリポジトリとそのすべてのコミットが含まれます。",
    unsaved: "このワークスペースには未コミットの変更があり、フォルダとともに削除されます。",
    repository:
      "このワークスペースは worktree ではなく独立したリポジトリです。未プッシュのものを含め、すべてのコミットとともに削除されます。",
  },
  bulk: {
    title: "選択したワークスペースをアーカイブしますか？",
    closes: "選択中のワークスペース: {{selected}}。それらのエージェントとターミナルは終了します。",
    frees: "これらのワークスペース用に Ait が作成したフォルダを削除して {{size}} を解放します。",
    freesAtLeast:
      "これらのワークスペース用に Ait が作成したフォルダを削除して {{size}} 以上を解放します。",
    freesUnknown:
      "これらのワークスペース用に Ait が作成したフォルダは削除されます。サイズは未計測です。",
    missing:
      "次のフォルダは計測時に見つかりませんでした。再び存在するものは削除されます: {{names}}",
    held: "次のフォルダは、ほかのワークスペースが中にある間はディスクに残ります。それらがなければ、アーカイブすると削除されます: {{names}}",
    unsaved:
      "次のワークスペースには未コミットの変更があり、フォルダとともに削除されます: {{names}}",
    isolated:
      "次のワークスペースはフォルダの分離コピーです。元のフォルダに適用していない変更は失われます: {{names}}",
    folders:
      "次のフォルダは中身ごとすべて削除されます。すべての worktree とその未コミットの変更、およびそこにクローンされたリポジトリとそのすべてのコミットが含まれます: {{names}}",
    repositories:
      "次のワークスペースは worktree ではなく独立したリポジトリです。未プッシュのものを含め、すべてのコミットとともに削除されます: {{names}}",
    failed: "アーカイブできませんでした: {{names}}",
  },
  shared: {
    title: "共有ワークスペースストレージ",
    subtitle: "{{workspaces}} 件のワークスペースが重複排除された共有ストレージを使用中",
    subtitlePlural: "{{workspaces}} 件のワークスペースが重複排除された共有ストレージを使用中",
    logicalTotal: "論理合計サイズ",
    physicalUsage: "実際のディスク使用量",
    dedupSaved: "重複排除による節約",
    dedupSavedWithPercent: "{{size}}（{{percent}}%）",
    reclaimable: "回収可能な容量",
    needsCompactHint: "解放済みのストレージ容量を回収するため、圧縮の実行をおすすめします。",
    compact: "圧縮して容量を回収",
    compacting: "圧縮中…",
    doctor: "ヘルスチェック",
    checking: "チェック中…",
    sharedHint:
      "重複排除された共有ストレージを使用しています — ワークスペースを 1 つアーカイブしても全容量がすぐに解放されるわけではありません。上の「圧縮して容量を回収」で解放できます",
    compactFreed: "圧縮が完了しました: {{freed}} を解放（{{before}} → {{after}}）。",
    compactAlreadyCompact: "圧縮が完了しました: これ以上回収できる容量はありません（{{after}}）。",
    compactBusy:
      "使用中のワークスペース {{busy}} 件をスキップしました。アクティブなセッションやターミナルを閉じて再試行してください。",
    compactFreedWithBusy:
      "{{freed}} を解放（{{before}} → {{after}}）、使用中のワークスペース {{busy}} 件をスキップしました。",
    doctorAllOk: "ヘルスチェックに合格しました。",
    doctorIssues: "ヘルスチェックで問題を検出しました: {{details}}",
    doctorIssuesUnspecified:
      "ヘルスチェックで問題を検出しました。詳細はホストのログを確認してください。",
  },
};
