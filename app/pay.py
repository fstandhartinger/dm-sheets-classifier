"""Stripe Checkout without webhooks: the paid session or subscription is read back from Stripe before a key is issued or renewed."""
import base64, hashlib, hmac, os, time
from urllib.parse import urlencode
import httpx

TERMS_VERSION = "SH-1.0"
PLANS = {
    "solo": dict(rows=100_000, eur=9, mode="subscription", price=os.getenv("STRIPE_PRICE_SOLO", "")),
    "team": dict(rows=300_000, eur=19, mode="subscription", price=os.getenv("STRIPE_PRICE_TEAM", "")),
    "pack": dict(rows=25_000, eur=5, mode="payment", price=os.getenv("STRIPE_PRICE_PACK", "")),
}
YEAR = 365 * 86400


class PayError(RuntimeError):
    pass


async def stripe(method, path, data=None):
    key = os.getenv("STRIPE_SECRET_KEY", "")
    if not key:
        raise PayError("not configured")
    async with httpx.AsyncClient(timeout=25) as c:
        try:
            r = await c.request(method, "https://api.stripe.com/v1/" + path, auth=(key, ""), data=data)
        except httpx.HTTPError as e:
            raise PayError("unreachable") from e
    if r.status_code >= 400:
        raise PayError(f"stripe {r.status_code}")
    return r.json()


def licence_key(ref):
    """Deterministic, so the success page and the recovery mail show the same key."""
    mac = hmac.new(os.environ["SECRET_KEY"].encode(), ("licence:" + ref).encode(), hashlib.sha256).digest()
    return "dms_" + base64.b32encode(mac).decode().lower().rstrip("=")[:32]


async def checkout(plan, lang, base):
    p = PLANS[plan]
    pre = "/de" if lang == "de" else ""
    msg = ("Nur für Unternehmen. Mit der Zahlung akzeptieren Sie die [Nutzungsbedingungen]({b}/de/terms) und den [AVV]({b}/de/dpa)."
           if lang == "de" else "Business customers only. By paying you accept the [Terms]({b}/terms) and the [DPA]({b}/dpa).").format(b=base)
    d = {"mode": p["mode"], "line_items[0][price]": p["price"], "line_items[0][quantity]": "1", "locale": lang,
         "success_url": base + pre + "/welcome?session_id={CHECKOUT_SESSION_ID}", "cancel_url": base + pre + "/pricing?checkout=cancelled",
         "billing_address_collection": "required", "tax_id_collection[enabled]": "true", "automatic_tax[enabled]": "true", "adaptive_pricing[enabled]": "false",
         "custom_text[submit][message]": msg, "metadata[app]": "dm-sheets", "metadata[plan]": plan, "metadata[terms]": TERMS_VERSION,
         "custom_fields[0][key]": "company", "custom_fields[0][type]": "text", "custom_fields[0][label][type]": "custom",
         "custom_fields[0][label][custom]": "Unternehmen" if lang == "de" else "Company"}
    if p["mode"] == "payment":
        d |= {"customer_creation": "always", "invoice_creation[enabled]": "true"}
    else:
        d |= {"subscription_data[metadata][app]": "dm-sheets", "subscription_data[metadata][plan]": plan}
    return (await stripe("POST", "checkout/sessions", d))["url"]


async def redeem(store, session_id):
    """Turn a paid Checkout session of this app into a licence. Returns (key, plan, email, first_time)."""
    s = await stripe("GET", "checkout/sessions/" + session_id)
    meta = s.get("metadata") or {}
    plan = meta.get("plan")
    if meta.get("app") != "dm-sheets" or plan not in PLANS or s.get("status") != "complete" or s.get("payment_status") != "paid":
        raise PayError("not paid")
    ref = s["subscription"] if PLANS[plan]["mode"] == "subscription" else s["id"]
    email = (s.get("customer_details") or {}).get("email")
    key = licence_key(ref)
    first = store.licence(key) is None
    if first:
        store.save_licence(key, plan, PLANS[plan]["rows"], ref, s.get("customer"), email,
                           s["created"] + YEAR if plan == "pack" else None, meta.get("terms"))
    return key, plan, email, first


async def find_purchases(store, email):
    """Purchases of an address, read from Stripe, so a buyer who closed the tab too early still gets the key."""
    out = []
    for e in {email, email.lower()}:
        d = await stripe("GET", "checkout/sessions?" + urlencode({"customer_details[email]": e, "status": "complete", "limit": 20}))
        for s in d.get("data", []):
            try:
                if (s.get("metadata") or {}).get("app") == "dm-sheets":
                    key, _, to, _ = await redeem(store, s["id"])
                    if (key, to) not in out:
                        out.append((key, to))
            except PayError:
                pass
    return out


async def current(store, lic):
    """Refresh a subscription at most once an hour. A Stripe outage keeps the last known state."""
    now = time.time()
    if lic["expires"] and lic["expires"] < now:
        return False
    if lic["kind"] in ("solo", "team") and now - lic["checked"] > 3600:
        try:
            sub = await stripe("GET", "subscriptions/" + lic["stripe_ref"])
            lic["status"] = "active" if sub.get("status") in ("active", "trialing", "past_due") else "ended"
            store.set_status(lic["id"], lic["status"])
        except PayError:
            pass
    return lic["status"] == "active"


async def portal(lic, base):
    return (await stripe("POST", "billing_portal/sessions", {"customer": lic["stripe_customer"], "return_url": base + "/key"}))["url"]
