import { describe, expect, it } from "vitest";
import { parseShellRemovals } from "./shell-removals";

function removed(command: string): string[] {
  return parseShellRemovals(command).map(({ path, recursive }) =>
    recursive ? `${path}/**` : path,
  );
}

describe("parseShellRemovals", () => {
  it("marks a removal that cannot ask first", () => {
    const forced = (command: string) =>
      parseShellRemovals(command).map((removal) => removal.forced);

    expect(forced("rm a.py; rm -rf b; rm --force c.py")).toEqual([false, true, true]);
    expect(forced("/bin/rm a.py; unlink b.py")).toEqual([true, true]);
  });

  it("reads the operands of rm and unlink", () => {
    expect(removed("rm /tmp/a.py")).toEqual(["/tmp/a.py"]);
    expect(removed("rm -f a.py ./b.py -- -c.py")).toEqual(["a.py", "b.py", "-c.py"]);
    expect(removed("/bin/rm -rf /tmp/scratch/ build")).toEqual(["/tmp/scratch/**", "build/**"]);
    expect(removed("rm a.py --recursive")).toEqual(["a.py/**"]);
    expect(removed("unlink /tmp/a.py")).toEqual(["/tmp/a.py"]);
  });

  it("reads quoted and escaped paths as the shell would", () => {
    expect(removed(`rm 'my file.txt' "other file.txt" third\\ file.txt`)).toEqual([
      "my file.txt",
      "other file.txt",
      "third file.txt",
    ]);
  });

  it("leaves out operands the shell expands", () => {
    expect(removed('rm /tmp/*.py "$TMP/a.py" ~/a.py /tmp/{a,b}.py /tmp/keep.py')).toEqual([
      "/tmp/keep.py",
    ]);
  });

  it("leaves out rm that may ask first and commands that are not rm", () => {
    expect(removed("rm -i a.py")).toEqual([]);
    expect(removed("rm --interactive=always a.py")).toEqual([]);
    expect(removed("rm --inter a.py")).toEqual([]);
    expect(removed("echo rm a.py")).toEqual([]);
    expect(removed("git rm a.py")).toEqual([]);
    expect(removed("xargs rm < list.txt")).toEqual([]);
  });

  it("skips redirections and comments", () => {
    expect(removed("rm a.py 2>/dev/null >> log.txt 2>&1 # rm b.py")).toEqual(["a.py"]);
    expect(removed("rm a.py &> /dev/null; rm b.py")).toEqual(["a.py", "b.py"]);
  });

  it("follows every command that is certain to run", () => {
    expect(removed("python t.py; rm t.py\nrm u.py")).toEqual(["t.py", "u.py"]);
    expect(removed("rm t.py && npm test")).toEqual(["t.py"]);
    expect(removed("python t.py && rm t.py")).toEqual(["t.py"]);
    expect(removed("cat t.py | rm t.py")).toEqual(["t.py"]);
  });

  it("leaves out a command that may have been skipped", () => {
    // The exit status belongs to `git status`, so `rm` may not have run.
    expect(removed("python t.py && rm t.py; git status")).toEqual([]);
    expect(removed("python t.py || rm t.py")).toEqual([]);
    expect(removed("python t.py && rm t.py || true")).toEqual([]);
    expect(removed("test -f keep.flag ||\nrm t.py")).toEqual([]);
    expect(removed("false &&\n  rm t.py\necho ok")).toEqual([]);
    expect(removed("false && rm t.py &")).toEqual([]);
    expect(removed("sleep 30 && rm t.py & rm u.py")).toEqual([]);
  });

  it("reads nothing from a script with control flow", () => {
    expect(removed("if [ -f t.py ]; then rm t.py; fi")).toEqual([]);
    expect(removed("for f in a b; do rm $f; done")).toEqual([]);
    expect(removed("if grep -q KEEP t.py\nthen\n  echo keep\nelse\n  rm t.py\nfi")).toEqual([]);
    expect(removed("if ! grep -q X a; then\n  rm t.py\nfi\nrm u.py")).toEqual([]);
    expect(removed("while false\ndo\n  rm t.py\ndone")).toEqual([]);
    expect(removed("function cleanup {\n  rm t.py\n}\necho done")).toEqual([]);
    expect(removed("[ -f keep ] && exit 0\nrm t.py")).toEqual([]);
    expect(removed("rm t.py 2>/dev/null; exit 0")).toEqual([]);
  });

  it("leaves out a path a later command names again", () => {
    expect(removed("rm foo.py && mv foo_new.py foo.py")).toEqual([]);
    expect(removed("rm -f out.txt keep.txt && cp gen.txt out.txt")).toEqual(["keep.txt"]);
    expect(removed("rm x.txt; echo hi > x.txt")).toEqual([]);
    expect(removed("python t.py; rm t.py; rm t.py")).toEqual(["t.py"]);
  });

  it("leaves out the directory itself", () => {
    expect(removed("cd /tmp/w && rm -rf . ; echo cleaned")).toEqual([]);
    expect(removed("rm -rf /tmp/w/. /")).toEqual([]);
  });

  it("resolves relative operands after cd", () => {
    expect(removed("cd /repo && rm -f t.py")).toEqual(["/repo/t.py"]);
    expect(removed("cd /repo && python t.py; rm t.py")).toEqual(["/repo/t.py"]);
    expect(removed("cd sub/dir/ && rm ./t.py /abs.py")).toEqual(["sub/dir/t.py", "/abs.py"]);
  });

  it("leaves out relative operands once the directory is unknown", () => {
    expect(removed("cd .. && rm t.py /abs.py")).toEqual(["/abs.py"]);
    expect(removed('cd "$DIR" && rm t.py')).toEqual([]);
    expect(removed("python t.py && cd sub; rm t.py")).toEqual([]);
    expect(removed("true || cd sub; rm t.py")).toEqual([]);
    expect(removed("pushd sub; rm t.py")).toEqual([]);
    expect(removed("rm ../t.py")).toEqual([]);
  });

  it("reads the script of a shell wrapper", () => {
    expect(removed("/bin/zsh -lc 'cd /repo && rm -f t.py'")).toEqual(["/repo/t.py"]);
    // An interactive shell may alias `rm` to ask first.
    expect(removed("bash -ic 'rm t.py'")).toEqual([]);
    expect(removed('bash -c "rm \\"$f\\" /tmp/a.py"')).toEqual(["/tmp/a.py"]);
  });

  it("reads nothing from syntax it does not follow", () => {
    expect(removed("rm 'unclosed")).toEqual([]);
    expect(removed("(cd sub && rm t.py)")).toEqual([]);
    expect(removed("rm $(cat list.txt) a.py")).toEqual([]);
    expect(removed("rm `cat list.txt` a.py")).toEqual([]);
    expect(removed("cat <<EOF\nrm a.py\nEOF")).toEqual([]);
  });
});
