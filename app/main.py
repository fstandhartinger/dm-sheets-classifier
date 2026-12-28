import asyncio, hashlib, hmac, json, os, re, secrets, time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from jinja2 import Environment, FileSystemLoader, select_autoescape
from . import dm, mail, pay
from .pages import PAGES, UI, SAMPLES, SAMPLE_TEXTS, EVAL
from .store import Store

HERE = Path(__file__).parent
BASE = os.getenv("PUBLIC_BASE_URL", "https://sheets.decisionmodels.io").rstrip("/")
FREE_ROWS = 200
FREE_GLOBAL = int(os.getenv("FREE_GLOBAL_ROWS_PER_DAY", "30000"))
MAX_BATCH, MAX_CHARS, UNIT, MAX_LABELS, MAX_LABEL_TEXT = 200, 8000, 1000, 50, 3000
VERSION = hashlib.sha256(b"".join(p.read_bytes() for p in sorted((HERE / "static").glob("*.*")))).hexdigest()[:10]
env = Environment(loader=FileSystemLoader(HERE / "templates"), autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)

env.globals["faq_ld"] = lambda faq: [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]


class Free:
    """Free allowance per visitor and day. Only in memory, keyed by a hash whose salt is thrown away every day."""
    def __init__(self):
        self.day, self.rows, self.keys, self.mails, self.total, self.salt = "", {}, {}, {}, 0, b""

    def roll(self):
        d = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        if d != self.day:
            self.day, self.rows, self.keys, self.mails, self.total, self.salt = d, {}, {}, {}, 0, secrets.token_bytes(16)

    def who(self, request):
        self.roll()
        fwd = request.headers.get("x-forwarded-for", "")
        ip = fwd.split(",")[-1].strip() or (request.client.host if request.client else "?")
        if ":" in ip:  # one IPv6 household = one /64
            ip = ":".join(ip.split(":")[:4])
        return hmac.new(self.salt, ip.encode(), hashlib.sha256).hexdigest()

    def bump(self, table, who, limit):
        if table.get(who, 0) >= limit:
            return False
        table[who] = table.get(who, 0) + 1
        return True


@asynccontextmanager
async def life(app):
    app.state.store = getattr(app.state, "store", None) or Store()
    app.state.up = getattr(app.state, "up", None) or dm.Upstream()
    app.state.free = Free()
    yield
    await app.state.up.client.aclose()


app = FastAPI(lifespan=life, docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")
app.add_middleware(GZipMiddleware, minimum_size=800)
CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; "
       "base-uri 'self'; object-src 'none'; form-action 'self' https://checkout.stripe.com https://billing.stripe.com")


@app.middleware("http")
async def headers(request, call_next):
    if "transfer-encoding" in request.headers and "content-length" not in request.headers:
        return err("length_required", "Send the request with a Content-Length header.", 411)
    if int(request.headers.get("content-length") or 0) > 3_000_000:
        return JSONResponse({"error": "too_large", "message": "Request too large."}, 413)
    r = await call_next(request)
    r.headers.update({"Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin",
                      "Strict-Transport-Security": "max-age=31536000", "Permissions-Policy": "camera=(), microphone=(), geolocation=()"})
    p = request.url.path
    r.headers["Cache-Control"] = ("public, max-age=31536000, immutable" if p.startswith("/static/") and "v=" in str(request.query_params)
                                  else "public, max-age=86400" if p.startswith("/static/") else "no-store" if p.startswith("/api/") else "no-cache")
    return r


def internal(request):
    ua = request.headers.get("user-agent", "").lower()
    return not ua or bool(re.search(r"bot|crawl|spider|headless|playwright|curl|python|httpx|lighthouse|monitor|preview|facebookexternal|slurp", ua)) or "x-dm-internal" in request.headers


async def count(request, event, page="-"):
    if internal(request):
        return
    try:
        await asyncio.to_thread(request.app.state.store.count, event, page)
    except Exception:
        pass  # a lost counter must never break a page


def err(code, message, status, **k):
    return JSONResponse({"error": code, "message": message, **k}, status)


def bearer(request):
    h = request.headers.get("authorization", "")
    return h[7:].strip() if h.lower().startswith("bearer ") else ""


# pages --------------------------------------------------------------------
def render(path, status=200, **extra):
    p = PAGES[path]
    lang = p["lang"]
    alts = {PAGES[x]["lang"]: BASE + (x if x != "/" else "/") for x in (path, p.get("alt")) if x}
    ctx = dict(p=p, path=path, lang=lang, t=UI[lang], pre="/de" if lang == "de" else "", base=BASE, canonical=BASE + path, alts=alts, v=VERSION,
               samples=SAMPLES[lang], ev=EVAL, pages=PAGES, plans=pay.PLANS, addon=ADDON, js=json.dumps({"t": UI[lang]["js"], "samples": SAMPLES[lang], "lang": lang, "free": FREE_ROWS}, ensure_ascii=False).replace("<", "\\u003c"))
    return HTMLResponse(env.get_template(p["tpl"]).render(**ctx, **extra), status)


ADDON = (HERE.parent / "sheets-addon" / "Code.gs").read_text()


def page_route(path):
    async def view(request: Request):
        await count(request, "visit", path)
        return render(path)
    app.add_api_route(path, view, methods=["GET", "HEAD"], include_in_schema=False)


for _p, _d in PAGES.items():
    if not _d.get("dynamic"):
        page_route(_p)


async def welcome(request: Request, session_id: str = ""):
    path = request.url.path
    if not re.fullmatch(r"cs_(live|test)_[A-Za-z0-9]{10,120}", session_id):
        return render(path, 400, key=None)
    try:
        key, plan, email, first = await pay.redeem(request.app.state.store, session_id)
    except pay.PayError:
        return render(path, 402, key=None)
    if first:
        await count(request, "paid", plan)
        lang = PAGES[path]["lang"]
        try:
            await asyncio.to_thread(mail.send, email, *mail.key_mail(key, BASE, lang))
        except Exception as e:
            print("mail.failed", type(e).__name__, flush=True)
    return render(path, key=key, plan=plan)

app.add_api_route("/welcome", welcome, methods=["GET"])
app.add_api_route("/de/welcome", welcome, methods=["GET"])


@app.get("/healthz")
def health(request: Request):
    request.app.state.store.one("SELECT 1 AS ok")
    return {"status": "ok"}


@app.get("/robots.txt")
def robots():
    return PlainTextResponse(f"User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /welcome\nDisallow: /de/welcome\n\nSitemap: {BASE}/sitemap.xml\n")


@app.get("/sitemap.xml")
def sitemap():
    out = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">']
    for path, p in PAGES.items():
        if p.get("noindex"):
            continue
        out.append(f"<url><loc>{BASE}{path}</loc><lastmod>{p.get('updated', '2026-12-28')}</lastmod>")
        if p.get("alt"):
            out += [f'<xhtml:link rel="alternate" hreflang="{PAGES[x]["lang"]}" href="{BASE}{x}"/>' for x in (path, p["alt"])]
        out.append("</url>")
    return Response("\n".join(out + ["</urlset>"]), media_type="application/xml")


@app.get("/favicon.ico")
def favicon():
    return Response((HERE / "static/favicon.ico").read_bytes(), media_type="image/x-icon")


@app.get("/addon/Code.gs")
def addon():
    return PlainTextResponse(ADDON)


# api ------------------------------------------------------------------------
class Bad(ValueError):
    pass


def check(body):
    if not isinstance(body, dict):
        raise Bad("Send a JSON object.")
    rows, kind = body.get("rows"), body.get("kind", "choice")
    if kind not in ("choice", "yesno", "score"):
        raise Bad("kind must be choice, yesno or score.")
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_BATCH or not all(isinstance(r, str) for r in rows):
        raise Bad(f"rows must be a list of 1 to {MAX_BATCH} texts.")
    question = body.get("question") or ""
    if not isinstance(question, str) or len(question) > 1000:
        raise Bad("The question can have at most 1,000 characters.")
    question, labels, levels = question.strip(), [], []
    if kind == "yesno" and not question:
        raise Bad("Enter a yes/no question.")
    if kind == "choice":
        raw = body.get("labels")
        if not isinstance(raw, list):
            raise Bad("labels must be a list.")
        for l in raw:
            l = {"name": l} if isinstance(l, str) else l
            if not isinstance(l, dict) or not isinstance(l.get("name"), str) or not l["name"].strip() or not isinstance(l.get("description") or "", str):
                raise Bad("Each category needs a name.")
            labels.append({"name": l["name"].strip()[:120], "description": (l.get("description") or "").strip()})
        if len({l["name"] for l in labels}) != len(labels):
            raise Bad("Two categories have the same name.")
        if not 2 <= len(labels) <= MAX_LABELS:
            raise Bad(f"Enter 2 to {MAX_LABELS} categories.")
        if sum(len(l["name"]) + len(l["description"]) for l in labels) > MAX_LABEL_TEXT:
            raise Bad("Category names and descriptions can have 3,000 characters in total.")
    if kind == "score":
        levels = body.get("levels") or ["Very low", "Low", "Medium", "High", "Very high"]
        if not isinstance(levels, list) or not 2 <= len(levels) <= 11 or not all(isinstance(x, str) and 0 < len(x) <= 200 for x in levels):
            raise Bad("levels must be 2 to 11 short texts, from low to high.")
        if not question:
            raise Bad("Enter what to rate.")
    return kind, rows, labels, question, levels


def units(text):
    """One row = up to 1,000 characters; longer texts count as several rows; empty cells are free."""
    n = len(text.strip())
    return 0 if n == 0 or n > MAX_CHARS else (n + UNIT - 1) // UNIT


@app.post("/api/classify")
async def classify(request: Request):
    st = request.app.state
    try:
        kind, rows, labels, question, levels = check(await request.json())
    except Bad as e:
        return err("invalid_request", str(e), 400)
    except (ValueError, UnicodeDecodeError):
        return err("invalid_request", "The request is not valid JSON.", 400)
    cost, key = [units(r) for r in rows], bearer(request)
    lic = who = None
    if key:
        lic = await asyncio.to_thread(st.store.licence, key)
        if not lic:
            return err("invalid_key", "This licence key is not known. Check it for typing errors.", 401)
        if not await pay.current(st.store, lic):
            return err("key_ended", "This licence has ended. Renew it on the pricing page.", 402)
        left = await asyncio.to_thread(st.store.reserve, lic, sum(cost))
        if left is None:
            left = lic["row_limit"] - await asyncio.to_thread(st.store.used, lic)
            return err("allowance_used", f"Your allowance has {left:,} rows left and this step needs {sum(cost):,}.", 402, remaining=left)
    else:
        cost = [0 if r in SAMPLE_TEXTS else c for r, c in zip(rows, cost)]
        who = st.free.who(request)
        used = st.free.rows.get(who, 0)
        if used + sum(cost) > FREE_ROWS:
            return err("free_limit", f"You have {FREE_ROWS - used} of {FREE_ROWS} free rows left today.", 402, remaining=FREE_ROWS - used)
        if st.free.total + sum(cost) > FREE_GLOBAL:
            return err("busy", "The free tool is very busy today. Please try again tomorrow or use a paid key.", 503)
        st.free.rows[who] = used + sum(cost)
        st.free.total += sum(cost)
        left = FREE_ROWS - st.free.rows[who]
    q = dm.build_question(kind, labels, question, levels)

    async def one(text):
        text = text.strip()
        if not text:
            return {"error": "empty"}
        if len(text) > MAX_CHARS:
            return {"error": "too_long"}
        a = await st.up.ask(text, q)
        return (dm.parse(kind, a, labels, levels) if a else None) or {"error": "unavailable"}

    results = await asyncio.gather(*(one(r) for r in rows))
    back = sum(c for c, r in zip(cost, results) if r.get("error"))
    if back and lic:
        await asyncio.to_thread(st.store.refund, lic, back)
    elif back:
        st.free.rows[who] = max(0, st.free.rows.get(who, 0) - back)
    if all(r.get("error") == "unavailable" for r in results):
        return err("unavailable", "The model is busy right now. Nothing was counted. Please try again in a moment.", 503)
    return {"results": results, "remaining": left + back}


@app.post("/api/trial-key")
async def trial_key(request: Request):
    f = request.app.state.free
    who = f.who(request)  # first: this also starts a new day
    if not f.bump(f.keys, who, 2):
        return err("limit", "You already created free keys today. Use one of them or come back tomorrow.", 429)
    key = "dmt_" + secrets.token_hex(16)
    await asyncio.to_thread(request.app.state.store.save_licence, key, "trial", FREE_ROWS, None, None, None, time.time() + 30 * 86400, pay.TERMS_VERSION)
    await count(request, "trial_key")
    return {"key": key, "rows": FREE_ROWS}


@app.get("/api/key")
async def key_info(request: Request):
    st = request.app.state.store
    lic = await asyncio.to_thread(st.licence, bearer(request)) if bearer(request) else None
    if not lic:
        return err("invalid_key", "This licence key is not known. Check it for typing errors.", 404)
    active = await pay.current(request.app.state.store, lic)
    used = await asyncio.to_thread(st.used, lic)
    return {"plan": lic["kind"], "active": active, "rows": lic["row_limit"], "used": used, "remaining": max(0, lic["row_limit"] - used) if active else 0,
            "expires": lic["expires"] and datetime.fromtimestamp(lic["expires"], timezone.utc).strftime("%Y-%m-%d"), "billing": bool(lic["stripe_customer"])}


@app.post("/api/key/mail")
async def key_mail(request: Request):
    """Always the same answer, so nobody can find out which addresses are customers."""
    try:
        b = await request.json()
        email, lang = str(b.get("email", "")).strip(), "de" if b.get("lang") == "de" else "en"
    except (ValueError, AttributeError):
        return err("invalid_request", "Invalid request.", 400)
    if not re.fullmatch(r"[^@\s,;<>]{1,64}@[^@\s,;<>]{3,190}", email):
        return err("invalid_request", "Enter a valid email address.", 400)
    f = request.app.state.free
    who = f.who(request)
    if not f.bump(f.mails, who, 5) or not f.bump(f.mails, "to:" + email.lower(), 3):
        return err("limit", "Too many requests today. Write to info@decisionmodels.io.", 429)

    async def work():
        store = request.app.state.store
        try:
            found = await pay.find_purchases(store, email)
        except pay.PayError:
            found = [(pay.licence_key(x["stripe_ref"]), x["email"]) for x in await asyncio.to_thread(store.by_email, email) if x["stripe_ref"]]
        for key, to in found[:5]:
            try:
                await asyncio.to_thread(mail.send, to, *mail.key_mail(key, BASE, lang))
            except Exception as e:
                print("mail.failed", type(e).__name__, flush=True)
    task = asyncio.create_task(work())
    TASKS.add(task); task.add_done_callback(TASKS.discard)
    return {"ok": True}

TASKS = set()


@app.post("/api/checkout/{plan}")
async def checkout(plan: str, request: Request, lang: str = "en"):
    if plan not in pay.PLANS:
        return err("invalid_request", "Unknown plan.", 404)
    lang = "de" if lang == "de" else "en"
    await count(request, "checkout", plan)
    try:
        return RedirectResponse(await pay.checkout(plan, lang, BASE), 303)
    except pay.PayError as e:
        print("checkout.failed", e, flush=True)
        return render("/de/checkout-error" if lang == "de" else "/checkout-error", 502)


@app.post("/api/portal")
async def portal(request: Request):
    lic = await asyncio.to_thread(request.app.state.store.licence, bearer(request)) if bearer(request) else None
    if not lic or not lic["stripe_customer"]:
        return err("invalid_key", "No billing account belongs to this key.", 404)
    try:
        return {"url": await pay.portal(lic, BASE)}
    except pay.PayError:
        return err("unavailable", "The billing page is not reachable right now. Please try again.", 502)


EVENTS = {"run", "done", "export", "review"}


@app.post("/api/event")
async def event(request: Request):
    try:
        b = json.loads((await request.body())[:300])
        name, page = b["e"], b.get("p", "-")
    except (ValueError, KeyError, TypeError, AttributeError):
        return Response(status_code=204)
    if name in EVENTS and page in PAGES:
        await count(request, name, page)
    return Response(status_code=204)


@app.get("/api/stats")
async def stats(request: Request):
    tok = os.getenv("STATS_TOKEN", "")
    if not tok or not hmac.compare_digest(bearer(request).encode(), tok.encode()):
        return err("not_found", "Not found.", 404)
    return {"funnel": await asyncio.to_thread(request.app.state.store.funnel)}


@app.exception_handler(404)
async def nf(request, exc):
    if request.url.path.startswith("/api/"):
        return err("not_found", "Not found.", 404)
    return render("/de/404" if request.url.path.startswith("/de") else "/404", 404)
