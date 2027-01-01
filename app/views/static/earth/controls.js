// Every on-screen control carries data-control="<id>", its name in the control catalog
// (control-catalog.js). A connected MCP client can find, read and press controls by that name, which
// stays the same in every interface language, and a test fails when a control has no name.

/** Name `node` as catalog control `id` and hand it back, so it can wrap the line that makes it. */
export function control(id, node) {
  node.dataset.control = id;
  return node;
}
