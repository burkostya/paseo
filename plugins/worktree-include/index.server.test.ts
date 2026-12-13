import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PluginHookContext,
  PluginHookPayload,
  PluginServerContext,
} from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "./index.server.js";

let root: string;
let source: string;
let worktree: string;

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktree-include-plugin-"));
  source = join(root, "source");
  worktree = join(root, "worktree");
  await mkdir(source);
  git(source, ["init", "-b", "main", "-q"]);
  await writeFile(join(source, ".gitignore"), ".env\n");
  await writeFile(join(source, ".worktreeinclude"), ".env\n");
  git(source, ["add", ".gitignore", ".worktreeinclude"]);
  git(source, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "initial",
  ]);
  await writeFile(join(source, ".env"), "SECRET=local");
  git(source, ["worktree", "add", "-q", "-b", "feature", worktree]);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function registerAfterHook() {
  let handler:
    | ((
        payload: PluginHookPayload<"working-copy.create.after">,
        context: PluginHookContext,
      ) => Promise<void>)
    | undefined;
  const stub = {
    addHook(name: string, fn: (payload: never, context: PluginHookContext) => Promise<void>) {
      if (name === "working-copy.create.after") handler = fn as never;
      return () => {};
    },
    vcs: {},
  } as unknown as PluginServerContext;
  contribute(stub);
  if (!handler) throw new Error("Expected working-copy.create.after hook registration");
  return handler as (payload: PluginHookPayload<"working-copy.create.after">) => Promise<void>;
}

function gitBinding(bindingRoot: string) {
  return {
    providerId: "git",
    repositoryId: "repo-1",
    workingCopyId: "wc-1",
    root: bindingRoot,
    cwd: bindingRoot,
  };
}

const hookContext = { signal: new AbortController().signal } as PluginHookContext;

describe("worktree-include plugin", () => {
  it("skips copying .worktreeinclude files for untrusted worktrees", async () => {
    const onAfter = registerAfterHook();

    const binding = gitBinding(worktree);
    await onAfter(
      {
        source: gitBinding(source),
        workingCopy: { binding, owned: true },
        untrusted: true,
      },
      hookContext,
    );

    expect(existsSync(join(worktree, ".env"))).toBe(false);
  });

  it("copies .worktreeinclude files for trusted worktrees", async () => {
    const onAfter = registerAfterHook();

    const binding = gitBinding(worktree);
    await onAfter(
      {
        source: gitBinding(source),
        workingCopy: { binding, owned: true },
        untrusted: false,
      },
      hookContext,
    );

    expect(await readFile(join(worktree, ".env"), "utf8")).toBe("SECRET=local");
  });
});
