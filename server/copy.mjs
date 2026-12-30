// Windows has no cp. Run the copy in the same sandbox as the checkpoints.
import { cp, lstat } from "node:fs/promises";

const [from, to] = process.argv.slice(2);
await cp(from, to, {
  recursive: true,
  preserveTimestamps: true,
  verbatimSymlinks: true,
  // A junction in the copy would still lead into the original folder.
  async filter(file) {
    const info = await lstat(file);
    return info.isDirectory() || (info.isFile() && info.nlink === 1);
  },
});
