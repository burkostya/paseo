import type { PluginServerContext } from "@getpaseo/plugin/server";
import { copyProviderWorktreeIncludes, copyWorktreeIncludes } from "./server/copy.js";

export default function contribute(server: PluginServerContext) {
  return server.addHook("working-copy.create.after", async ({ source, workingCopy }, context) => {
    if (source.providerId === "git" && workingCopy.binding.providerId === "git") {
      await copyWorktreeIncludes(workingCopy.binding.root, source.root);
      return;
    }
    await copyProviderWorktreeIncludes({
      source,
      target: workingCopy.binding,
      vcs: server.vcs,
      signal: context.signal,
    });
  });
}
