import { View } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { isWeb } from "@/constants/platform";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { followLink } from "./review-ui";

export function GithubMarkdown({ text }: { text: string }) {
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
      <MarkdownRenderer variant="github" text={text} onLinkPress={followLink} />
    </View>
  );
}
