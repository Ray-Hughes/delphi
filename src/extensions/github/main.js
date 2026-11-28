const { activateScreen } = require("../builtin");

// The host setting is the whole of it for now; ctx.github answers "not configured"
// until an authenticated client is provided through the host's backend.
exports.activate = (ctx) => activateScreen(ctx, {});
