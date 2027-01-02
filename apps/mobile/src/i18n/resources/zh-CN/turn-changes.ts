export const turnChanges = {
  title_one: "已更改 {{count}} 个文件",
  title_other: "已更改 {{count}} 个文件",
  added: "新增",
  edited: "已编辑",
  checkpoint: {
    rewind: "回滚文件到此轮",
    fork: "从此轮分叉工作区",
    rewindTitle: "回滚文件到此轮？",
    rewindMessage:
      "工作区的文件会恢复到这一轮结束时的状态，之后的文件改动会被替换。Git 提交和对话保持不变。",
    rewindConfirm: "回滚文件",
    rewound: "文件已回滚到此轮",
    busy: "此工作区中还有 Agent 在运行。请等它完成或先停止它，然后重试。",
    rewindFailed: "回滚文件失败",
    forkFailed: "分叉工作区失败",
  },
};
