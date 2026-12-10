// Fast-forwards the code when there are no local changes, then reinstalls the locked packages.
module.exports = {
  run: [{
    method: "shell.run",
    params: { path: "..", venv: "pinokio/env", message: "python scripts/pinokio.py update" },
  }],
};
