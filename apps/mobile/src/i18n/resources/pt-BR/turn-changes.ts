export const turnChanges = {
  title_one: "{{count}} arquivo alterado",
  title_many: "{{count}} arquivos alterados",
  title_other: "{{count}} arquivos alterados",
  added: "Adicionado",
  edited: "Editado",
  checkpoint: {
    rewind: "Reverter arquivos para este turno",
    fork: "Bifurcar workspace a partir deste turno",
    rewindTitle: "Reverter os arquivos para este turno?",
    rewindMessage:
      "Os arquivos do workspace voltam ao estado em que este turno os deixou, e as alterações posteriores são substituídas. Os commits do Git e a conversa não mudam.",
    rewindConfirm: "Reverter arquivos",
    rewound: "Arquivos revertidos para este turno",
    busy: "Um agente ainda está trabalhando neste workspace. Aguarde ele terminar ou interrompa-o e tente novamente.",
    rewindFailed: "Falha ao reverter os arquivos",
    forkFailed: "Falha ao bifurcar o workspace",
  },
};
