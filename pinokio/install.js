// Installs uv into a launcher-only virtual environment, then the app's locked packages with uv sync.
module.exports = {
  run: [{
    method: "shell.run",
    params: { path: "..", venv: "pinokio/env", message: ["python -m pip install --quiet --upgrade pip uv", "python scripts/pinokio.py install"] },
  }],
};
