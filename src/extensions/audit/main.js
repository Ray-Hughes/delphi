const { activateScreen } = require("../builtin");

exports.activate = (ctx) => activateScreen(ctx, { view: "audit.main", command: "audit.open" });
