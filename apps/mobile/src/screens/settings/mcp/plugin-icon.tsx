import { Brain, Clock3, FileText, Plug, Workflow } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { GitHubIcon } from "@/components/icons/github-icon";

// Keep catalog artwork local so browsing the host never contacts a plugin vendor.
export function PluginIcon({ id, size = 42 }: { id: string; size?: number }) {
  const glyph = Math.round(size * 0.56);
  const badge = (backgroundColor: string, content: ReactNode) => (
    <View
      accessible={false}
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: Math.round(size / 4),
        borderColor: "#8892a329",
        borderWidth: 1,
        backgroundColor,
      }}
    >
      {content}
    </View>
  );
  const logo = (background: string, content: ReactNode, scale = 0.66) => {
    const side = Math.round(size * scale);
    return badge(
      background,
      <Svg width={side} height={side} viewBox="0 0 24 24">
        {content}
      </Svg>,
    );
  };

  switch (id) {
    case "github":
      return badge("#191C21", <GitHubIcon color="#FFF" size={Math.round(size * 0.68)} />);
    case "context7":
      return logo(
        "#007D5C",
        <Path
          fill="none"
          stroke="#FFF"
          strokeWidth={2.6}
          strokeLinejoin="round"
          d="M9 2H2Q6 6 6 10.5M15 2H22Q18 6 18 10.5M9 22H2Q6 18 6 13.5M15 22H22Q18 18 18 13.5"
        />,
        0.58,
      );
    case "playwright":
      return logo(
        "#FFF",
        <>
          <Path fill="#D65348" d="M.5 8Q6 8 11 4C14 13 13 18 9 19S2 17 .5 8" />
          <Path fill="#B42E24" d="M.5 8Q3 8 6 7L9 19Q3 20 .5 8" />
          <Path fill="#2D4552" d="M3 12Q4 9 7 11ZM5 16Q6 13 10 14Z" />
          <Path fill="#2EAD33" d="M10.5 3Q16 7 23.5 6C22 15 17 22 12 21S7 13 10.5 3" />
          <Path fill="#1D8D22" d="M10.5 3Q13 5 16.5 5.7L12 21Q5 19 10.5 3" />
          <Path
            fill="#2D4552"
            d="M10 10Q13 7 14 11ZM16 11.5Q19 8.5 20 12.5ZM10.5 13.5L18 15.5Q13 20 10.5 13.5"
          />
        </>,
        0.82,
      );
    case "chrome":
      return logo(
        "#FFF",
        <>
          <Circle cx={12} cy={12} r={12} fill="#34A853" />
          <Path fill="#EA4335" d="M1.6 6A12 12 0 0 1 22.4 6L12 12L6.8 15Z" />
          <Path fill="#FBBC04" d="M12 6H22.4A12 12 0 0 1 12 24L17.2 15Z" />
          <Circle cx={12} cy={12} r={5.3} fill="#4285F4" stroke="#FFF" strokeWidth={1.4} />
        </>,
      );
    case "git":
      return logo(
        "#FFF7F4",
        <>
          <Path
            fill="#F05032"
            d="M1 10.5L10.5 1Q12-.5 13.5 1L23 10.5Q24.5 12 23 13.5L13.5 23Q12 24.5 10.5 23L1 13.5Q-.5 12 1 10.5"
          />
          <Path stroke="#FFF" strokeWidth={2} fill="none" d="M7.3 4L17.5 14.2M11 8V18" />
          <Circle fill="#FFF" cx={11} cy={8} r={2.1} />
          <Circle fill="#FFF" cx={11} cy={18} r={2.1} />
          <Circle fill="#FFF" cx={17.5} cy={14.2} r={2.1} />
        </>,
        0.76,
      );
    case "memory":
      return badge("#EDE9FF", <Workflow size={glyph} color="#6C42D6" />);
    case "thinking":
      return badge("#FFE6EF", <Brain size={glyph} color="#BC3467" />);
    case "fetch":
      return badge("#DAF6F1", <FileText size={glyph} color="#047B72" />);
    case "time":
      return badge("#E2EEFF", <Clock3 size={glyph} color="#235DCC" />);
    case "learn":
      return logo(
        "#FFF",
        <>
          <Path fill="#F25022" d="M0 0H11.5V11.5H0Z" />
          <Path fill="#7FBA00" d="M12.5 0H24V11.5H12.5Z" />
          <Path fill="#00A4EF" d="M0 12.5H11.5V24H0Z" />
          <Path fill="#FFB900" d="M12.5 12.5H24V24H12.5Z" />
        </>,
        0.56,
      );
    case "deepwiki":
      return logo(
        "#101114",
        <Path
          fill="#FFF"
          d="M6 0L11 3V6Q11 10 14 8L17 6L22 9V15L17 18L14 16Q11 14 11 18V21L6 24L1 21V15L6 12.5L9 14C12 16 12 8 9 10L6 11.5L1 9V3Z"
        />,
      );
    case "aws":
      return logo(
        "#232F3E",
        <>
          <Path
            stroke="#FFF"
            strokeWidth={1.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            d="M2 7.3Q6.5 5.5 6.5 9V13.6M6.5 10C-.5 8.5 .8 16.5 6.5 12.5M8.5 7L10.5 13.5L12.5 7.5L14.5 13.5L16.5 7M22 7.5C17 5 16.5 10 20 10.2S23 15.5 18 13"
          />
          <Path
            fill="#FF9900"
            d="M1 15Q11 20.5 20 16.5Q12 23 1 15M18 15.5Q21 14 23 15Q23 18 21 19L21.5 16Z"
          />
        </>,
        0.84,
      );
    case "sentry":
      return logo(
        "#362D59",
        <Path
          fill="none"
          stroke="#FFF"
          strokeWidth={1.85}
          strokeLinejoin="round"
          d="M3.2 16.6L1.3 20H9A10.7 10.7 0 0 0 4.8 11.5L7 7.7A15 15 0 0 1 13.4 20H22.7L12.9 3Q12 1.5 11.1 3L9.2 6.2M3.2 16.6Q5 17.8 5 20"
        />,
      );
    case "brave":
      return logo(
        "#FFF",
        <>
          <Path
            fill="#FF5500"
            d="M8 0H16L18 2Q21 1 23 4L22 6L23 8L20 17Q19 20 12 24Q5 20 4 17L1 8L2 6L1 4Q3 1 6 2Z"
          />
          <Path
            fill="#FFF"
            d="M6 4L9 5L12 4L15 5L18 4L21 8L17 11Q19 18 14 15L12 13.5L10 15Q5 18 7 11L3 8ZM8 17L12 15L16 17L12 20Z"
          />
          <Path fill="#FF5500" d="M5 7L10 8L9 11L12 13L15 11L14 8L19 7L14 6L12 7L10 6Z" />
        </>,
        0.72,
      );
    case "tavily":
      return logo(
        "#1F1E1E",
        <Path
          fill="#FFFCF6"
          d="M7 12V6H4L9 0L14 6H11V12ZM12 13H18V10L24 15L18 20V17H12ZM10 17L5.5 21.5L8 24H0V16L2.5 18.5L7 14Z"
        />,
        0.6,
      );
    case "figma":
      return logo(
        "#1E1E1E",
        <>
          <Path fill="#F24E1E" d="M12 0H8A4 4 0 0 0 8 8H12Z" />
          <Path fill="#FF7262" d="M12 0H16A4 4 0 0 1 16 8H12Z" />
          <Path fill="#A259FF" d="M12 8H8A4 4 0 0 0 8 16H12Z" />
          <Circle fill="#1ABCFE" cx={16} cy={12} r={4} />
          <Path fill="#0ACF83" d="M12 16H8A4 4 0 1 0 12 20Z" />
        </>,
      );
    default:
      return badge("#E8ECF2", <Plug size={glyph} color="#42536F" />);
  }
}
