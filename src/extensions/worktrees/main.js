const { activateScreen } = require("../builtin");

exports.activate = (ctx) => activateScreen(ctx, { view: "worktrees.main", command: "worktrees.open" });
