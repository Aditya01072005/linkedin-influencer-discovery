"""Local Ollama structured text generation."""
import json

import httpx


def _json_schema(value):
    """Convert Gemini's uppercase type names without changing enum values."""
    if isinstance(value, dict):
        return {k: v.lower() if k == "type" else _json_schema(v) for k, v in value.items()}
    return value


class Ollama:
    def __init__(self, base_url: str, model: str, timeout: float):
        url = httpx.URL(base_url)
        if url.scheme not in ("http", "https") or url.host not in ("localhost", "127.0.0.1", "::1"):
            raise ValueError("OLLAMA_BASE_URL must point to localhost")
        if model.lower().endswith((":cloud", "-cloud")):
            raise ValueError("OLLAMA_MODEL must be a local model")
        self.url = base_url.rstrip("/") + "/api/generate"
        self.model = model
        self.timeout = timeout

    def generate_json(self, prompt: str, schema: dict) -> list:
        response = httpx.post(
            self.url,
            json={
                "model": self.model, "prompt": prompt, "format": _json_schema(schema),
                "stream": False, "think": False, "options": {"num_ctx": 4096, "temperature": 0},
            },
            timeout=self.timeout,
            trust_env=False,
        )
        response.raise_for_status()
        data = response.json()
        if (not isinstance(data, dict) or "error" in data or data.get("done") is False
                or not isinstance(data.get("response"), str)):
            raise ValueError("Invalid Ollama response")
        rows = json.loads(data["response"])
        if not isinstance(rows, list):
            raise ValueError("Expected a JSON array from Ollama")
        return rows
