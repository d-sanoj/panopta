// Starts Panopta on 127.0.0.1 at the port Pinokio picks and hands Pinokio the URL once the API answers.
module.exports = {
  daemon: true,
  run: [
    {
      method: "shell.run",
      params: {
        path: "..",
        venv: "pinokio/env",
        // Sharing stays off: the helper refuses to start when Pinokio's tunnel sharing is switched on.
        env: {
          PORT: "{{port}}",
          PINOKIO_SHARE_CLOUDFLARE: "{{env.PINOKIO_SHARE_CLOUDFLARE || 'false'}}",
          PINOKIO_SHARE_LOCAL: "{{env.PINOKIO_SHARE_LOCAL || 'false'}}",
          PINOKIO_SHARE_VAR: "{{env.PINOKIO_SHARE_VAR || '__panopta_sharing_disabled__'}}",
        },
        message: "python scripts/pinokio.py start",
        on: [{ event: "/\\[Pinokio\\] Ready at (http:\\/\\/127\\.0\\.0\\.1:[0-9]+\\/)/", done: true }],
      },
    },
    { method: "local.set", params: { url: "{{input.event[1]}}" } },
  ],
};
