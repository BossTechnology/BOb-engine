# The drone

The program that runs on the customer's server and asks the model what the box
needs: the mood of a chat turn, and BObee's two questions. The spec is
`docs/drone.md`; §10 is the guide for whoever operates it.

**Built off.** Nothing connects to it until the box switches a source or an
organization on.

| File | What it does |
|---|---|
| `main.mjs` | Reads the files, refuses to start badly placed, listens. `comprobar` checks the server |
| `servidor.mjs` | HTTPS with client certificates; which certificate opens which route |
| `forma.mjs` | The closed shapes and the limits of what comes in |
| `lotes.mjs` | The sentiment batches, in memory, ten minutes at most |
| `trabajos.mjs` | The instructions, the schemas and the version the box compares |
| `claude.mjs` | The provider, one request with a deadline |

| Variable | What it names |
|---|---|
| `DRONE_CLAUDE_KEY_FILE` | The API key, one line, readable by its owner only |
| `DRONE_CA_FILE` | The authority that signs the box's certificates and this one |
| `DRONE_CERT_FILE`, `DRONE_KEY_FILE` | The drone's certificate, and its key, readable by its owner only |
| `DRONE_PUERTO` | 8443 unless given |

No variable of the provider (`ANTHROPIC_*`) or of telemetry (`OTEL_*`) is accepted:
the SDK would read it by itself.

The certificates of the box carry `CN=relay` or `CN=bobee`. Changing an
instruction, a schema or an effort in `trabajos.mjs` changes the version, and the
box stays off until the bench runs again.

Tests: `tests/drone.test.mjs`, from the root, after
`pnpm install --dir drone --ignore-workspace --frozen-lockfile`. They call no
provider and need no key. `probar-imagen.sh` installs the image as §10 says; it is
for CI, not for a server in use.
