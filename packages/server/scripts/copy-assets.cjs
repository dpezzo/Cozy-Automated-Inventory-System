// Copies the chat widget script next to the compiled chat code. tsc only compiles .ts files, and the Docker image
// copies the dist folder as it is, so the widget has to be in dist for the server to serve it.
const fs = require("node:fs");
const path = require("node:path");

const from = path.join(__dirname, "..", "src", "chat", "widget", "widget.js");
const toDir = path.join(__dirname, "..", "dist", "chat", "widget");
fs.mkdirSync(toDir, { recursive: true });
fs.copyFileSync(from, path.join(toDir, "widget.js"));
console.log("Copied chat widget to dist.");
