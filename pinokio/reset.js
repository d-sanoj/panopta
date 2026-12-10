// Removes the Python environment and installs it again; keys in pinokio/ENVIRONMENT are kept.
module.exports = {
  run: [{
    method: "shell.run",
    params: { path: "..", venv: "pinokio/env", message: "python scripts/pinokio.py reset" },
  }],
};
