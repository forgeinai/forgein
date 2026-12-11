"""Claude API list prices in US dollars per million tokens, from Anthropic's published rates (checked 2026-12-10).

Edit this table if prices change or you use another model. Cache writes cost 1.25x input (5-minute cache);
cache reads cost 0.1x input. Haiku 5.5 prices are for prompts up to 100K tokens, which covers this lab.
"""
PRICES = {
    "claude-opus-5-5": {"input": 4.00, "output": 20.00, "cache_write": 5.00, "cache_read": 0.20},
    "claude-sonnet-5-5": {"input": 2.00, "output": 10.00, "cache_write": 2.50, "cache_read": 0.10},
    "claude-haiku-5-5": {"input": 0.10, "output": 0.50, "cache_write": 0.125, "cache_read": 0.01},
}


def cost_usd(model: str, usage: dict) -> float:
    p = PRICES.get(model)
    if not p:
        return 0.0
    return (usage.get("input_tokens", 0) * p["input"]
            + usage.get("output_tokens", 0) * p["output"]
            + usage.get("cache_creation_input_tokens", 0) * p["cache_write"]
            + usage.get("cache_read_input_tokens", 0) * p["cache_read"]) / 1_000_000
