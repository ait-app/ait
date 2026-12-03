export const remoteDesktop = {
  unattendedAccessSessionActive:
    "현재 원격 데스크톱 세션의 연결을 끊은 다음 이 컴퓨터에서 무인 액세스를 켜세요.",
  unattendedAccess: "무인 액세스 허용",
  unattendedAccessHint:
    "같은 Ait 계정으로 로그인한 다른 데스크톱은 연결할 때마다 승인받지 않고 이 컴퓨터를 보거나 제어할 수 있습니다. 운영체제에서 화면이나 입력 권한을 요청할 수 있습니다.",
  disabled: "원격 데스크톱을 사용하려면 설정 → 정보에서 실험적 기능을 켜세요.",
  restricted: "두 컴퓨터의 Ait Desktop에서 같은 계정으로 로그인하세요.",
  declined: "호스트에서 요청을 거부했습니다.",
  timeout: "호스트를 사용할 수 없거나 승인 시간이 초과되었습니다.",
  busy: "호스트가 사용 중입니다. 현재 세션이 끝난 후 다시 시도하세요.",
  title: "원격 데스크톱",
  noDevices:
    "온라인 상태인 다른 데스크톱이 없습니다. 다른 컴퓨터에서 Ait Desktop을 열고 이 계정으로 로그인하세요.",
  open: "데스크톱 열기",
  consent: "승인이 필요한지는 호스트 설정에 따라 결정됩니다.",
  desktopRequired: "원격 데스크톱을 사용하려면 Ait Desktop이 필요합니다.",
  unavailable: "현재 호스트 세션에서 화면을 공유할 수 없습니다.",
  loading: "데스크톱 상태 확인 중…",
  gathering: "연결 준비 중…",
  approval: "호스트의 응답을 기다리는 중입니다. 요청 코드 {{code}}.",
  connecting: "화면에 연결 중…",
  connected: "연결됨",
  disconnect: "연결 끊기",
  watch: "화면 보기",
  control: "제어 요청",
  retry: "다시 시도",
  keys: "화면을 클릭하면 키 입력을 보냅니다. Shift + Esc를 누르면 키보드 제어가 해제됩니다.",
  lost: "호스트 연결이 종료되었습니다.",
  network:
    "데스크톱에 연결할 수 없습니다. 두 컴퓨터의 네트워크와 온라인 서비스의 TURN 설정을 확인하세요.",
} as const;
