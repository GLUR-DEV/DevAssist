# Vendored: Tree-sitter

Unmodified files from these npm packages, all under the MIT license (see `LICENSES.txt`). They are copied here because
the packaged extension leaves out `node_modules`. They are WebAssembly, so nothing has to be compiled.

| File | Package |
| --- | --- |
| `web-tree-sitter.cjs`, `web-tree-sitter.wasm` | `web-tree-sitter` 0.27.3 |
| `tree-sitter-c_sharp.wasm` | `tree-sitter-c-sharp` 0.25.1 |
| `tree-sitter-javascript.wasm` | `tree-sitter-javascript` 0.25.0 |
| `tree-sitter-python.wasm` | `tree-sitter-python` 0.25.0 |

To update one, run `npm pack <package>@<version>`, copy the same files from the archive, and check the code map of a
project in each language: node names can change between grammar versions.
