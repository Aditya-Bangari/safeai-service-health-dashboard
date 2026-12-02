const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const projectRoot = path.resolve(__dirname, "..");
const major = Number(process.versions.node.split(".")[0]);
if (!Number.isFinite(major) || major < 22) {
  console.error(`Node 22+ required, found ${process.versions.node}. Run nvm install (uses .nvmrc), or nvm install 24 && nvm use 24 on nvm-windows, or download from nodejs.org`);
  process.exit(1);
}

if (!fs.existsSync(path.join(projectRoot, "node_modules"))) {
  console.log("node_modules is missing; installing project dependencies with npm install...");
  const command = process.platform === "win32" ? "npm.cmd" : "npm";
  const npmCommand = process.env.npm_execpath
    ? [process.execPath, [process.env.npm_execpath, "install"]]
    : [command, ["install"]];
  const result = spawnSync(npmCommand[0], npmCommand[1], {
    cwd: projectRoot,
    stdio: "inherit"
  });
  if (result.error) {
    console.error(`Could not run npm install: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status || 1);
}
