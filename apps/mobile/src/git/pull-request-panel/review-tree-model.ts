export type TreeItem<T> = {
  name: string;
  path: string;
  file?: T;
  children: Map<string, TreeItem<T>>;
};

export function fileTree<T extends { path: string }>(files: readonly T[], filter: string) {
  const roots = new Map<string, TreeItem<T>>();
  const needle = filter.trim().toLowerCase();
  for (const file of files) {
    if (!file.path.toLowerCase().includes(needle)) continue;
    let nodes = roots;
    let path = "";
    const parts = file.path.split("/");
    for (const [i, name] of parts.entries()) {
      path = path ? path + "/" + name : name;
      // A diff can replace a file with a directory of the same name.
      const leaf = i === parts.length - 1;
      const key = leaf ? name : name + "/";
      let node = nodes.get(key);
      if (!node) {
        node = { name, path, file: leaf ? file : undefined, children: new Map() };
        nodes.set(key, node);
      }
      nodes = node.children;
    }
  }
  return roots;
}

// react-native-web only implements trailing ellipsis.
export function middlePath(path: string, columns: number) {
  const letters = Array.from(path);
  if (letters.length <= columns || columns <= 1) return path;
  const lead = Math.floor((columns - 1) / 3);
  return letters.slice(0, lead).join("") + "…" + letters.slice(-(columns - lead - 1)).join("");
}

// Keep insertion order from the diff. Collapse only unambiguous chains of folders.
export function compactFolder<T>(node: TreeItem<T>): TreeItem<T> {
  let name = node.name;
  while (node.children.size === 1) {
    const only = node.children.values().next().value;
    if (!only || only.file) break;
    name += "/" + only.name;
    node = only;
  }
  return { ...node, name };
}
