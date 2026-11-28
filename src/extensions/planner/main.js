const { activateScreen } = require("../builtin");

exports.activate = (ctx) => activateScreen(ctx, { view: "planner.main", command: "planner.open" });
