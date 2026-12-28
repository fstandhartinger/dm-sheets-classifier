"""Decision Models API adapter: one row = one request to reax-1.5 on the EU tier. Never logs content."""
import asyncio, os, random
import httpx

BASE = os.getenv("DM_API_BASE", "https://api.decisionmodels.io")
MODEL = "reax-1.5"
CONCURRENCY = int(os.getenv("DM_CONCURRENCY", "8"))
RETRYABLE = {429, 500, 502, 503, 504}


class Upstream:
    def __init__(self, transport=None):
        self.client = httpx.AsyncClient(base_url=BASE, timeout=httpx.Timeout(36, connect=8), transport=transport,
                                        headers={"Authorization": "Bearer " + os.getenv("DM_API_KEY", ""), "S1-Region": "eu"})
        self.sem = asyncio.Semaphore(CONCURRENCY)

    async def ask(self, text, question):
        """Returns the answer dict or None when the model could not answer (nothing is guessed)."""
        body = {"model": MODEL, "state": {"text": text}, "questions": {"q": question}}
        for attempt in range(4):
            wait = 0.4 * 2 ** attempt + random.random() * 0.3
            try:
                async with self.sem:
                    r = await self.client.post("/v1/systemone", json=body)
                if r.status_code == 200:
                    return r.json()["answers"]["q"]
                if r.status_code not in RETRYABLE:
                    return None
                try:
                    wait = max(wait, min(float(r.headers.get("retry-after", 0)), 5))
                except ValueError:
                    pass
            except (httpx.HTTPError, KeyError, ValueError):
                pass
            if attempt < 3:
                await asyncio.sleep(wait)
        return None


def build_question(kind, labels, question, levels):
    if kind == "yesno":
        return {"type": "noul", "instructions": question}
    if kind == "score":
        return {"type": "score", "instructions": question or "Rate this text.", "criteria": levels}
    return {"type": "choice", "instructions": question or "Which category fits this text best?",
            "criteria": {l["name"]: (l.get("description") or None) for l in labels}}


def _p(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 <= v <= 1.0001:
        raise ValueError("probability")
    return min(float(v), 1.0)


def parse(kind, a, labels, levels):
    """Validate the answer: a label outside the given list is never passed on."""
    try:
        if kind == "yesno":
            p = _p(a["noul"])
            return {"label": "Yes" if p >= .5 else "No", "confidence": round(max(p, 1 - p), 4), "yes_probability": round(p, 4)}
        if kind == "score":
            s = float(a["score"])
            if not 0 <= s <= len(levels) - 1 + 1e-6:
                return None
            return {"score": round(s, 3), "label": levels[min(int(s + .5), len(levels) - 1)], "confidence": round(_p(a["confidence"]), 4)}
        names = [l["name"] for l in labels]
        if a["choice"] not in names:
            return None
        probs = {n: round(_p(a["probabilities"][n]), 4) for n in names}
        return {"label": a["choice"], "confidence": round(_p(a["confidence"]), 4), "probabilities": probs}
    except (KeyError, TypeError, ValueError):
        return None
