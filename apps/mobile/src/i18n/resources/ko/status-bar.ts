export const statusBar = {
  label: "상태 표시줄",
  menu: {
    groups: {
      host: "호스트",
      workspace: "현재 워크스페이스",
      session: "현재 세션",
      global: "전체",
    },
    items: {
      host: "호스트",
      cpu: "프로세서",
      branch: "브랜치",
      sync: "앞섬과 뒤처짐",
      diff: "변경된 줄",
      pr: "풀 리퀘스트",
      sessionCost: "세션 비용",
      tasks: "작업",
      appVersion: "앱 버전",
    },
  },
  host: {
    connected: "{{host}} · 연결됨",
    uptime: "가동 {{hours}}시간",
    offlineDetail: "Ait가 자동으로 다시 연결합니다. 호스트의 작업은 계속 실행됩니다",
    reconnect: "다시 연결",
    action: "클릭하여 호스트 상태 보기",
  },
  cpu: {
    headline: "프로세서 사용률 {{value}}",
    high: "90% 이상",
  },
  memory: {
    headline: "메모리 사용 {{value}}",
    pressureHeadline: "메모리 압력 {{value}}",
  },
  disk: {
    headline: "시스템 디스크 사용 {{value}}",
  },
  branch: {
    headline: "브랜치 {{name}}",
  },
  sync: {
    headline: "원격보다 {{ahead}}개 앞섬, {{behind}}개 뒤처짐",
  },
  diff: {
    lines: "{{added}}줄 추가, {{removed}}줄 삭제",
  },
  changesAction: "클릭하여 변경 사항 보기",
  pr: {
    passed_one: "유일한 검사가 통과했습니다",
    passed_other: "검사 {{count}}개 모두 통과",
    failed_one: "검사 {{count}}개 실패: {{names}}",
    failed_other: "검사 {{count}}개 실패: {{names}}",
    failedUnnamed: "검사 실패",
    passedAlongside: "{{passed}}개 통과",
    pending_one: "검사 {{count}}개 진행 중",
    pending_other: "검사 {{count}}개 진행 중",
    pendingUnnamed: "검사 진행 중",
    action: "클릭하여 풀 리퀘스트 열기",
    action_mr: "클릭하여 머지 리퀘스트 열기",
  },
  context: {
    high: "곧 가득 참",
    critical: "거의 가득 찼습니다. 오래된 컨텍스트는 곧 압축됩니다",
  },
  tasks: {
    running_one: "작업 {{count}}개 실행 중",
    running_other: "작업 {{count}}개 실행 중",
    failed_one: "작업 {{count}}개 실패",
    failed_other: "작업 {{count}}개 실패",
    idle: "실행 중인 작업 없음",
    idleDetail: "모든 에이전트가 대기 중입니다",
    action: "클릭하여 작업 열기",
  },
  usage: {
    headline: "{{source}} 요금제 사용량",
    action: "클릭하여 사용량 설정 열기",
  },
  appVersion: {
    headline: "앱 버전 {{version}}",
  },
};
