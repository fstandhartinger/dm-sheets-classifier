import json, os, re, time
os.environ.update(SECRET_KEY="test", DATABASE_URL="sqlite:////tmp/dms-test-%d.db" % os.getpid(), STRIPE_SECRET_KEY="sk_test_x", STRIPE_PRICE_SOLO="p1", STRIPE_PRICE_PACK="p3")
import httpx, pytest
from fastapi.testclient import TestClient
from app import dm, main, pay
from app.pages import PAGES, SAMPLES

SEEN = []

def fake(req):
    b = json.loads(req.content); SEEN.append(b); q, t = b["questions"]["q"], b["state"]["text"]
    if "FAIL" in t: return httpx.Response(400, json={})
    if "ALIEN" in t: return httpx.Response(200, json={"answers": {"q": {"choice": "Other", "confidence": .9, "probabilities": {}}}})
    if q["type"] == "noul": a = {"noul": .2}
    elif q["type"] == "score": a = {"score": 1.6, "confidence": .5}
    else:
        n = list(q["criteria"]); a = {"choice": n[0], "confidence": .7, "probabilities": {x: .7 if i == 0 else .3 / (len(n) - 1) for i, x in enumerate(n)}}
    return httpx.Response(200, json={"answers": {"q": a}})

@pytest.fixture
def c(tmp_path):
    main.app.state.up = dm.Upstream(httpx.MockTransport(fake)); main.app.state.store = main.Store("sqlite:///" + str(tmp_path / "t.db"))
    with TestClient(main.app, base_url="https://t", follow_redirects=False) as x: yield x

L = {"labels": ["A", {"name": "B", "description": "bee"}]}

def test_pages_complete(c):
    for path, p in PAGES.items():
        if p.get("dynamic"): continue
        r = c.get(path); assert r.status_code == 200, path
        assert r.text.count("<h1") == 1 and "{{" not in r.text and p["title"].split("|")[0].strip()[:20].replace("&", "&amp;") in r.text
        for ld in re.findall(r'<script type="application/ld\+json">(.*?)</script>', r.text, re.S): json.loads(ld)
        for href in re.findall(r'href="(/[^"#?]*)', r.text):
            if not href.startswith(("/static", "/addon")): assert href in PAGES, (path, href)
    assert c.get("/nope").status_code == 404 and c.get("/de/nope").status_code == 404
    assert c.get("/sitemap.xml").text.count("<loc>") == sum(not p.get("noindex") for p in PAGES.values())
    mp = "https://workspace.google.com/marketplace/app/dm_classifier_ai_text_classification/839405172961"
    for sp in ("/", "/de", "/classify-text-google-sheets", "/de/classify-text-google-sheets"):
        assert mp in c.get(sp).text, sp

def test_free_limit_and_samples(c):
    body = dict(L, rows=[f"text {i}" for i in range(150)])
    r = c.post("/api/classify", json=body); assert r.json()["remaining"] == 50 and r.json()["results"][0]["label"] == "A"
    r = c.post("/api/classify", json=body); assert r.status_code == 402 and r.json()["remaining"] == 50
    assert c.post("/api/classify", json=dict(L, rows=SAMPLES["en"][0]["rows"])).json()["remaining"] == 50
    # the client cannot choose its own address: only the entry added by our proxy counts
    r = c.post("/api/classify", json=body, headers={"x-forwarded-for": "9.9.9.9, testclient"}); assert r.status_code == 402
    assert c.post("/api/classify", json=body, headers={"x-forwarded-for": "8.8.8.8"}).status_code == 200

def test_row_errors_are_free_and_never_guessed(c):
    r = c.post("/api/classify", json=dict(L, rows=["ok", "", "FAIL", "ALIEN", "x" * 8001, "y" * 1500])).json()
    assert [x.get("error") for x in r["results"]] == [None, "empty", "unavailable", "unavailable", "too_long", None]
    assert r["remaining"] == 200 - 1 - 2
    assert c.post("/api/classify", json=dict(L, rows=["FAIL"])).status_code == 503

@pytest.mark.parametrize("bad", [{}, {"rows": []}, {"rows": ["a"], "labels": ["A"]}, {"rows": ["a"], "labels": ["A", "A"]}, {"rows": [1], "labels": ["A", "B"]}, {"rows": ["a"] * 201, "labels": ["A", "B"]},
    {"rows": ["a"], "labels": ["A", "B" * 100] + [{"name": "C", "description": "z" * 3000}]}, {"rows": ["a"], "kind": "yesno"}, {"rows": ["a"], "kind": "x"}, []])
def test_bad_input(c, bad): assert c.post("/api/classify", json=bad).status_code == 400

def test_kinds(c):
    assert c.post("/api/classify", json={"rows": ["a"], "kind": "yesno", "question": "Angry?"}).json()["results"] == [{"label": "No", "confidence": .8, "yes_probability": .2}]
    assert c.post("/api/classify", json={"rows": ["a"], "kind": "score", "question": "Urgent?", "levels": ["lo", "mid", "hi"]}).json()["results"][0] == {"score": 1.6, "label": "hi", "confidence": .5}

def test_trial_key(c):
    k = c.post("/api/trial-key").json()["key"]; h = {"authorization": "Bearer " + k}
    assert c.post("/api/classify", json=dict(L, rows=["a"] * 200), headers=h).json()["remaining"] == 0
    assert c.post("/api/classify", json=dict(L, rows=["a"]), headers=h).status_code == 402
    assert c.get("/api/key", headers=h).json()["used"] == 200
    assert c.post("/api/classify", json=dict(L, rows=["a"]), headers={"authorization": "Bearer dms_wrong"}).status_code == 401
    c.post("/api/trial-key"); assert c.post("/api/trial-key").status_code == 429

def test_purchase(c, monkeypatch):
    calls, sub, mails = [], {"status": "active"}, []
    async def st(method, path, data=None):
        calls.append((path, data))
        if path == "checkout/sessions": return {"url": "https://checkout.stripe.com/x"}
        if path.startswith("checkout/sessions?"): return {"data": [{"id": "cs_live_paid0000000", "metadata": {"app": "dm-sheets"}}] if "a%40b.de" in path.lower() else []}
        if path.startswith("checkout/sessions/cs_live_unpaid"): return {"metadata": {"app": "dm-sheets", "plan": "solo"}, "status": "open", "payment_status": "unpaid"}
        if path.startswith("checkout/sessions/cs_live_foreign"): return {"metadata": {}, "status": "complete", "payment_status": "paid"}
        if path.startswith("checkout/sessions/"): return {"id": "cs", "created": time.time(), "metadata": {"app": "dm-sheets", "plan": "solo", "terms": "SH-1.0"}, "status": "complete", "payment_status": "paid", "subscription": "sub_1", "customer": "cus_1", "customer_details": {"email": "A@b.de"}}
        if path == "subscriptions/sub_1": return sub
        return {"url": "https://billing.stripe.com/y"}
    monkeypatch.setattr(pay, "stripe", st); monkeypatch.setattr(main.mail, "send", lambda *a: mails.append(a))
    r = c.post("/api/checkout/solo?lang=de"); assert r.status_code == 303 and calls[-1][1]["automatic_tax[enabled]"] == "true"
    assert c.post("/api/checkout/nope").status_code == 404
    assert c.get("/welcome?session_id=cs_live_unpaid00000").status_code == 402 and c.get("/welcome?session_id=cs_live_foreign0000").status_code == 402
    assert c.get("/welcome?session_id=../x").status_code == 400
    t = c.get("/welcome?session_id=cs_live_paid0000000").text; key = re.search(r"dms_[a-z2-7]{32}", t).group()
    assert c.get("/welcome?session_id=cs_live_paid0000000").text.count(key) == 1 and len(mails) == 1 and key in mails[0][2]
    h = {"authorization": "Bearer " + key}; assert c.get("/api/key", headers=h).json()["remaining"] == 100000
    assert c.post("/api/portal", headers=h).json()["url"].startswith("https://billing.stripe.com")
    sub["status"] = "canceled"; main.app.state.store.run("UPDATE licence SET checked=0")
    assert c.post("/api/classify", json=dict(L, rows=["a"]), headers=h).status_code == 402
    assert c.post("/api/key/mail", json={"email": "a@b.de"}).json() == {"ok": True} == c.post("/api/key/mail", json={"email": "no@b.de"}).json()
    time.sleep(.3); assert len(mails) == 2

def test_funnel(c):
    ua = {"user-agent": "Mozilla/5.0 Firefox"}
    c.get("/pricing", headers=ua); c.get("/pricing", headers={"user-agent": "HeadlessChrome"}); c.post("/api/event", content='{"e":"run","p":"/"}', headers=ua); c.post("/api/event", content='{"e":"evil","p":"/"}', headers=ua)
    rows = {(r["event"], r["page"]): r["n"] for r in main.app.state.store.funnel()}
    assert rows[("visit", "/pricing")] == 1 and rows[("run", "/")] == 1 and ("evil", "/") not in rows
    assert c.get("/api/stats").status_code == 404


def test_body_needs_a_length(c):
    r = c.post("/api/classify", content=(x for x in [b'{"rows":["a"]', b',"labels":["A","B"]}']))
    assert r.status_code == 411


def test_long_category_names_come_back_unchanged(c):
    n = "Beschwerde über " + "sehr " * 24 + "späte Lieferung"
    assert len(n) > 120 and c.post("/api/classify", json={"rows": ["a"], "labels": [n, "B"]}).json()["results"][0]["label"] == n
