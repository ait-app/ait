/** A path a shell command removed. `recursive` also removes everything below it. */
export interface ShellRemoval {
  /** Absolute, or relative to the directory the command started in. */
  path: string;
  recursive: boolean;
  /** Never asks before removing: `rm -f`, a command spelled as a path, or `unlink`. */
  forced: boolean;
}

interface Word {
  text: string;
  /** False when the shell would expand the word: a variable, a glob, a brace or `~`. */
  literal: boolean;
}

type Token = Word | { op: ";" | "&&" | "||" | "|" | ">" };

const NO_REMOVALS: readonly ShellRemoval[] = [];
const REMOVER_PATTERN = /\b(?:rm|unlink)\b/;
const DIRECTORY_CHANGE_PATTERN = /\b(?:cd|pushd|popd)\b/;
const SHELL_PATTERN = /^(?:.*\/)?(?:ba|z|da)?sh$/;
const SCRIPT_FLAG_PATTERN = /^-l?c$/;
const EXPANDING_CHARACTERS = "$*?[{}";
const ESCAPED_IN_DOUBLE_QUOTES = '"\\$`';
/**
 * Command names that decide whether or where the rest of a script runs. A script that uses one is
 * not read at all: `rm` on a line of its own may sit inside a branch, a loop or a function body,
 * or after an `exit`.
 */
const FLOW_WORDS = new Set(
  (
    "if then else elif fi for while until do done case esac select function time ! { } [[ " +
    "exit return break continue exec eval trap set source . alias unalias shopt setopt"
  ).split(" "),
);

function isWord(token: Token | undefined): token is Word {
  return token !== undefined && "text" in token;
}

/**
 * Splits a command into words and control operators. Returns null for syntax whose effect cannot
 * be read off the text: an unclosed quote, a here-document, a subshell, a command substitution or
 * a background job.
 */
function tokenize(command: string): Token[] | null {
  const tokens: Token[] = [];
  let text = "";
  let literal = true;
  let started = false;
  function flush() {
    if (started) {
      tokens.push({ text, literal });
    }
    text = "";
    literal = true;
    started = false;
  }
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];
    if (char === "'") {
      const end = command.indexOf("'", index + 1);
      if (end === -1) {
        return null;
      }
      text += command.slice(index + 1, end);
      started = true;
      index = end;
    } else if (char === '"') {
      started = true;
      for (index += 1; command[index] !== '"'; index += 1) {
        const quoted = command[index];
        const escaped = command[index + 1] ?? "\0";
        if (quoted === undefined || quoted === "`") {
          return null;
        }
        if (quoted === "\\" && escaped === "\n") {
          index += 1;
        } else if (quoted === "\\" && ESCAPED_IN_DOUBLE_QUOTES.includes(escaped)) {
          index += 1;
          text += escaped;
        } else {
          literal &&= quoted !== "$";
          text += quoted;
        }
      }
    } else if (char === "\\") {
      index += 1;
      if (next !== undefined && next !== "\n") {
        text += next;
        started = true;
      }
    } else if (char === " " || char === "\t") {
      flush();
    } else if (char === "\n" || char === ";") {
      flush();
      const last = tokens.at(-1);
      // A line that ends in `&&`, `||` or `|` continues on the next one.
      if (char === ";" || isWord(last) || last?.op === ">") {
        tokens.push({ op: ";" });
      }
    } else if (char === "<" || char === ">" || (char === "&" && next === ">")) {
      if (next === "<" || next === "(") {
        return null;
      }
      // A number right before the operator is the file descriptor, not an argument.
      if (/^\d*$/.test(text)) {
        text = "";
        started = false;
      }
      flush();
      tokens.push({ op: ">" });
      while (">&|".includes(command[index + 1] ?? "\0")) {
        index += 1;
      }
    } else if ((char === "&" || char === "|") && next === char) {
      flush();
      tokens.push({ op: char === "&" ? "&&" : "||" });
      index += 1;
    } else if (char === "|") {
      flush();
      tokens.push({ op: "|" });
    } else if (char === "&" || char === "(" || char === ")" || char === "`") {
      return null;
    } else if (char === "#" && !started) {
      const end = command.indexOf("\n", index);
      index = end === -1 ? command.length : end - 1;
    } else {
      literal &&= !EXPANDING_CHARACTERS.includes(char) && !(char === "~" && !started);
      text += char;
      started = true;
    }
  }
  flush();
  return tokens;
}

/** Whether a word at the start of a command is one of `FLOW_WORDS`. */
function hasFlowWord(tokens: readonly Token[]): boolean {
  let atStart = true;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!isWord(token)) {
      // The word after a redirection operator is its target.
      index += token.op === ">" ? 1 : 0;
      atStart ||= token.op !== ">";
    } else if (atStart && FLOW_WORDS.has(token.text)) {
      return true;
    } else {
      atStart = false;
    }
  }
  return false;
}

/** A path argument without the `./` in front and the slashes at its end. */
function trimPath(path: string): string {
  return path.replace(/^(?:\.\/+)+/, "").replace(/(?!^)\/+$/, "");
}

function hasDotSegment(path: string): boolean {
  return path.split("/").some((segment) => segment === "." || segment === "..");
}

/** `path` as seen from `directory`; an empty `directory` is where the command started. */
function joinPath(directory: string, path: string): string {
  return path.startsWith("/") || directory === "" ? path : `${directory}/${path}`;
}

function isCommand(word: Word, name: string): boolean {
  return word.literal && (word.text === name || word.text.endsWith(`/${name}`));
}

interface RemovedOperands {
  operands: readonly string[];
  recursive: boolean;
  forced: boolean;
}

const NOTHING_REMOVED: RemovedOperands = { operands: [], recursive: false, forced: false };

/** What one simple command deletes: the operands of `rm` (unless it may ask first) or `unlink`. */
function removedOperands(name: Word, words: readonly Word[]): RemovedOperands {
  if (isCommand(name, "unlink")) {
    return words.length === 1 && words[0].literal
      ? { operands: [words[0].text], recursive: false, forced: true }
      : NOTHING_REMOVED;
  }
  if (!isCommand(name, "rm")) {
    return NOTHING_REMOVED;
  }
  const operands: string[] = [];
  let recursive = false;
  // An alias such as `rm -i` does not apply to a command spelled as a path.
  let forced = name.text !== "rm";
  let flagsEnded = false;
  for (const word of words) {
    if (!flagsEnded && word.text === "--") {
      flagsEnded = true;
    } else if (!flagsEnded && word.text.startsWith("--")) {
      // Long options may be shortened, so `--i` is `--interactive`.
      if (word.text.startsWith("--i")) {
        return NOTHING_REMOVED;
      }
      recursive ||= word.text === "--recursive";
      forced ||= word.text === "--force";
    } else if (!flagsEnded && word.text.startsWith("-") && word.text.length > 1) {
      if (/[iI]/.test(word.text)) {
        return NOTHING_REMOVED;
      }
      recursive ||= /[rR]/.test(word.text);
      forced ||= word.text.includes("f");
    } else if (word.literal) {
      operands.push(word.text);
    }
  }
  return { operands, recursive, forced };
}

/** Words of one simple command, without its redirections. */
function commandWords(tokens: readonly Token[]): Word[] {
  const words: Word[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (isWord(token)) {
      words.push(token);
    } else {
      // The word after a redirection operator is its target.
      index += 1;
    }
  }
  return words;
}

function splitTokens(tokens: readonly Token[], ops: readonly string[]): Token[][] {
  const parts: Token[][] = [[]];
  for (const token of tokens) {
    if (!isWord(token) && ops.includes(token.op)) {
      parts.push([]);
    } else {
      parts.at(-1)?.push(token);
    }
  }
  return parts;
}

/** The script of a `sh -c '<script>'` wrapper that is the whole command, else null. */
function wrappedScript(tokens: readonly Token[]): string | null {
  const [shell, flag, script] = tokens;
  if (tokens.length !== 3 || !isWord(shell) || !isWord(flag) || !isWord(script)) {
    return null;
  }
  return shell.literal && SHELL_PATTERN.test(shell.text) && SCRIPT_FLAG_PATTERN.test(flag.text)
    ? script.text
    : null;
}

function changesDirectory(name: Word): boolean {
  return isCommand(name, "cd") || isCommand(name, "pushd") || isCommand(name, "popd");
}

/** The directory after `cd <words>` from `directory`, or null when the text does not say. */
function directoryAfter(directory: string | null, name: Word, words: readonly Word[]) {
  const target = words.length === 1 && words[0].literal ? trimPath(words[0].text) : "";
  if (
    directory === null ||
    name.text !== "cd" ||
    target === "" ||
    target.startsWith("-") ||
    hasDotSegment(target)
  ) {
    return null;
  }
  return joinPath(directory, target);
}

function collectRemovals(tokens: readonly Token[]): ShellRemoval[] {
  let removals: ShellRemoval[] = [];
  // Where the next command runs: "" is where the script started, null is unknown.
  let directory: string | null = "";
  const lists = splitTokens(tokens, [";"]).filter((list) => list.length > 0);
  for (const [listIndex, list] of lists.entries()) {
    const alternatives = splitTokens(list, ["||"]);
    // The script's exit status proves a command after `&&` ran only when this list decides it.
    const provesGuarded = listIndex === lists.length - 1 && alternatives.length === 1;
    let guarded = false;
    for (const [alternativeIndex, alternative] of alternatives.entries()) {
      for (const pipeline of splitTokens(alternative, ["&&"])) {
        const commands = splitTokens(pipeline, ["|"]);
        // A later command that names a removed path (`mv new old`, `> old`) may put it back.
        const named = commands.flat().filter(isWord);
        removals = removals.filter(({ path }) => {
          const name = path.slice(path.lastIndexOf("/") + 1);
          return !named.some((word) => word.text.includes(name));
        });
        // After `||` a command runs only when an earlier one failed.
        const ran = alternativeIndex === 0 && (!guarded || provesGuarded);
        for (const [name, ...words] of commands.map(commandWords)) {
          if (name === undefined) {
            continue;
          }
          if (changesDirectory(name)) {
            // Each command of a pipeline runs in its own subshell.
            const alone = ran && commands.length === 1;
            directory = alone ? directoryAfter(directory, name, words) : null;
            continue;
          }
          const { operands, ...how } = ran ? removedOperands(name, words) : NOTHING_REMOVED;
          for (const operand of operands) {
            const path = trimPath(operand);
            const isAbsolute = path.startsWith("/");
            // `rm` refuses `.` and `..`, and neither is resolved here.
            if (path === "" || path === "/" || hasDotSegment(path)) {
              continue;
            }
            if (!isAbsolute && directory === null) {
              continue;
            }
            removals.push({ path: joinPath(directory ?? "", path), ...how });
          }
        }
        // `cd` is taken to succeed, so it does not make what follows it conditional.
        guarded ||= !commands.every((command) => {
          const [name] = commandWords(command);
          return name !== undefined && isCommand(name, "cd");
        });
      }
    }
  }
  return removals;
}

/**
 * Paths a shell command that exited successfully removed with `rm` or `unlink` and did not name
 * again afterwards. `rm` of an existing file is taken to succeed. Everything the text leaves open
 * is left out: an operand the shell would expand, a command that may have been skipped (after
 * `||`, or after `&&` when a later command decides the exit status), a relative path after an
 * unreadable `cd`, and the whole command when it has control flow, a subshell or a background job.
 */
export function parseShellRemovals(command: string): readonly ShellRemoval[] {
  if (!REMOVER_PATTERN.test(command)) {
    return NO_REMOVALS;
  }
  let tokens = tokenize(command);
  const script = tokens && wrappedScript(tokens);
  if (typeof script === "string") {
    tokens = tokenize(script);
  }
  return tokens && !hasFlowWord(tokens) ? collectRemovals(tokens) : NO_REMOVALS;
}

/** Whether a command may leave a shell that keeps its directory between calls somewhere else. */
export function changesShellDirectory(command: string): boolean {
  return DIRECTORY_CHANGE_PATTERN.test(command);
}
