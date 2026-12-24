import { createContext, useContext, useMemo, type ReactNode } from "react";
import { router } from "expo-router";
import { buildTasksRoute } from "@/utils/host-routes";
import { useGithubTarget } from "./github-target";
import { itemNumber, linkReferences, repositoryUrl } from "./github-references";
import { View } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { isWeb } from "@/constants/platform";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { followLink } from "./review-ui";

type Links = { repository?: string; open?: (url: string, number: number) => void };
const Context = createContext<Links>({});
export function GithubLinks({
  url,
  open,
  workspace,
  children,
}: {
  url: string;
  open?: Links["open"];
  workspace?: { serverId: string; projectId: string };
  children: ReactNode;
}) {
  const parent = useContext(Context);
  const repository = repositoryUrl(url);
  const launch = workspace
    ? (url: string) => {
        useGithubTarget.setState({ target: { ...workspace, url } });
        router.push(buildTasksRoute());
      }
    : undefined;
  return (
    <Context.Provider value={{ repository, open: open ?? parent.open ?? launch }}>
      {children}
    </Context.Provider>
  );
}
export function useGithubLink() {
  const { repository, open } = useContext(Context);
  return (url: string) => {
    const number = repository && itemNumber(repository, url);
    if (!number || !open) return followLink(url);
    open(url, number);
    return false;
  };
}

export function GithubMarkdown({ text }: { text: string }) {
  const { repository } = useContext(Context);
  const linked = useMemo(() => linkReferences(text, repository), [text, repository]);
  const openLink = useGithubLink();
  const { theme } = useUnistyles();
  return (
    <View dataSet={{ "github-markdown": "true" }} style={{ minWidth: 0 }}>
      {isWeb ? (
        <style>{`
 [data-github-markdown] :is(p,li,td,h1,h2,h3,h4,h5,h6,code) { overflow-wrap:anywhere; }
 [data-github-markdown] :not(pre) > code { white-space:pre-wrap; box-decoration-break:clone; }
 [data-github-markdown] :is(h1,h2) { border-bottom:1px solid ${theme.colors.border}; padding-bottom:.3em; }
 `}</style>
      ) : null}
      <MarkdownRenderer variant="github" text={linked} onLinkPress={openLink} />
    </View>
  );
}
