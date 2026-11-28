const { activateScreen } = require("../builtin");

// The Copilot session service (ctx.agent) is provided through the host's backend
// when one is configured; see docs/extensions.md.
exports.activate = (ctx) => activateScreen(ctx, { view: "agent.runs", command: "agent.open" });
