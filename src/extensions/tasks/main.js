const { activateScreen } = require("../builtin");

exports.activate = (ctx) => activateScreen(ctx, { view: "tasks.board", command: "tasks.open" });
