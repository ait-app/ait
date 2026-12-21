import type { Definition, Root, RootContent } from "mdast";

// Prepend the document's first definitions after splitting, so fragment-local
// duplicates cannot override them. Original source slices and offsets stay intact.
export function referenceDefinitions(tree: Root): string {
  const definitions = new Map<string, Definition>();
  function visit(node: RootContent) {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    else if ("children" in node) node.children.forEach(visit);
  }
  tree.children.forEach(visit);
  return [...definitions.values()]
    .map((node) => {
      const label = node.identifier.replace(/[\\[\]]/g, "\\$&");
      const url = node.url.replace(/[\\<>]/g, "\\$&");
      const title = node.title ? ` "${node.title.replace(/[\\"]/g, "\\$&")}"` : "";
      return `[${label}]: <${url}>${title}`;
    })
    .join("\n");
}
