import { execFileSync } from "node:child_process";

// The vendored closure must be files of the app commit the sources record names: the paths of
// `paths` that commit's tree does not hold (index, working tree and build outputs do not count).
export function missingAtCommit(root, commit, paths) {
  const tree = new Set(
    execFileSync("git", ["-C", root, "ls-tree", "-r", "--name-only", "-z", commit], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    }).split("\0"),
  );
  return paths.filter((rel) => !tree.has(rel)).sort();
}
