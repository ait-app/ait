export type LogKind = "group" | "command" | "warning" | "error" | "plain";

function classify(text: string): LogKind {
  const message = text.trimStart();
  if (/^(?:##\[(?:end)?group\]|::(?:end)?group::)/i.test(message)) return "group";
  if (/^(?:\[command\]|##\[command\]|\$ )/.test(message)) return "command";
  if (
    /^(?:##\[warning\]|::warning(?: |::)|warn(?:ing)?\b(?![./])|npm warn\b)|\b\w+Warning:/i.test(
      message,
    )
  )
    return "warning";
  if (
    /^(?:##\[error\]|::error(?: |::)|\[error\]|error(?:\[\w+\])?:|fatal:|npm (?:err!|error) |panic:|fail(?:ed)?(?:\s|$))|\b(?:[1-9]\d* failed\b|panicked at |\w+Error:|exited with (?:code |status )[1-9]|failed to (?:run|build|compile)|error TS\d+:)/i.test(
      message,
    )
  )
    return "error";
  return "plain";
}

// Ignore SGR style codes for classification. Copy still uses the original text.
const ansiStyle = new RegExp(String.fromCharCode(27) + String.raw`\[[\d;]*m`, "g");
export function parseLog(log: string) {
  return log
    .replace(/\r?\n$/, "")
    .split(/\r?\n/)
    .map((raw, index) => {
      const clean = raw.replace(ansiStyle, "");
      const stamp = /^\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)(?:\.\d+)?Z /.exec(clean);
      const text = clean.slice(stamp?.[0].length ?? 0);
      return { number: index + 1, kind: classify(text), time: stamp?.[1], text };
    });
}
