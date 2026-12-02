const fs = require("node:fs");
const path = require("node:path");

const SOURCE_FILES = [
  "package.json", "package-lock.json", "client/package.json",
  "server/package.json", "server/app.js", "server/startup.js",
  "server/cloud/app.js", "server/cloud/config.js", "server/cloud/index.js",
  "server/lib/accountDeletion.js", "server/lib/mailConfig.js",
  "server/middleware/requireAuthenticatedUser.js",
  "server/routes/AuthRoutes.js", "server/routes/ContactRoutes.js",
  "server/routes/ForgotPasswordRoutes.js", "server/routes/ProfileRoutes.js",
  "server/routes/RunAccessRoutes.js", "server/routes/RunLaunchRoutes.js",
  "server/db/schema.sql",
];

function prepareCloudPackage({ root = path.resolve(__dirname, "../.."), destination } = {}) {
  root = fs.realpathSync(root);
  if (!destination) throw new Error("A destination is required.");
  const target = path.resolve(destination);
  if (fs.existsSync(target)) throw new Error("Destination must be a new directory.");
  // Resolve the parent to reject repository aliases/junctions as well as literal paths.
  const resolvedTarget = path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
  const relative = path.relative(root, resolvedTarget);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
    throw new Error("Destination must be outside the repository.");
  }
  const files = [...SOURCE_FILES];
  function collectAssets(directory) {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`;
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) throw new Error(`Unsafe build asset: ${file}`);
      if (entry.isDirectory()) collectAssets(file);
      else if (entry.isFile()) files.push(file);
      else throw new Error(`Unsupported build asset: ${file}`);
    }
  }
  collectAssets("client/dist");
  if (!files.includes("client/dist/index.html")) throw new Error("Build the frontend first.");
  for (const file of files) {
    if (!fs.lstatSync(path.join(root, file)).isFile() || fs.realpathSync(path.join(root, file)) !== path.join(root, file)) {
      throw new Error(`Unsafe source: ${file}`);
    }
  }
  fs.mkdirSync(target);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(target, file));
  }
  return target;
}

if (require.main === module) {
  console.log(`Cloud source package prepared at: ${prepareCloudPackage({ destination: process.argv[2] })}`);
}

module.exports = { prepareCloudPackage, SOURCE_FILES };