const { activateScreen } = require("../builtin");

exports.activate = (ctx) => activateScreen(ctx, { view: "memory.main", command: "memory.open" });
