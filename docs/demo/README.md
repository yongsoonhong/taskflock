# Demo recording

`demo.svg` replays a real run: five user stories done by Claude Code, driven through the MCP server.

```sh
node docs/demo/record.mjs ../recording      # runs the example, uses Claude quota
node docs/demo/render.mjs ../recording/recording.json docs/demo/demo.svg
```

The order, states, session ids and commits are as recorded. Only the waiting time between screens is shortened.
