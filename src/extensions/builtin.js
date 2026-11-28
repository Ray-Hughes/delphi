/**
 * What a built-in extension's activate(ctx) does.
 *
 * The features themselves (the MCP tools, the CLI commands, the screens) are
 * implemented where they always were, because they are trusted code that is
 * part of this repository. What changes is that each is now declared in its own
 * delphi-extension.json and gated by the host: a disabled built-in's tools are
 * left out of tools/list, its commands refuse to run and its views are left out
 * of the contribution registry. So a built-in's activate has little to do: it
 * answers for its view and command through the same ctx an installed extension
 * uses, which is what lets one be moved out of the repo later unchanged.
 */

/** Registers the built-in's view and its "open" command; the command says where to navigate. */
async function activateScreen(ctx, { view, command }) {
  if (view) await ctx.ui.registerView(view, () => ({ builtin: ctx.extension.id, view }));
  if (command) await ctx.commands.register(command, () => ({ navigate: view }));
}

module.exports = { activateScreen };
