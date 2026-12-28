"""Small store: licences, monthly usage, anonymous funnel counts. No customer content is ever written."""
import hashlib, os, time
from datetime import datetime, timezone
from sqlalchemy import create_engine, text

DDL = [
    """CREATE TABLE IF NOT EXISTS licence(id TEXT PRIMARY KEY, kind TEXT NOT NULL, stripe_ref TEXT, stripe_customer TEXT, email TEXT,
       row_limit INTEGER NOT NULL, created DOUBLE PRECISION NOT NULL, expires DOUBLE PRECISION, status TEXT NOT NULL, checked DOUBLE PRECISION NOT NULL, terms TEXT)""",
    "CREATE TABLE IF NOT EXISTS usage_rows(licence_id TEXT NOT NULL, period TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(licence_id, period))",
    "CREATE TABLE IF NOT EXISTS funnel(day TEXT NOT NULL, event TEXT NOT NULL, page TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(day, event, page))",
]


def url():
    u = os.getenv("DATABASE_URL", "sqlite:///sheets.db")
    for p in ("postgresql://", "postgres://"):
        if u.startswith(p):
            return "postgresql+psycopg://" + u[len(p):]
    return u


class Store:
    def __init__(self, u=None):
        u = u or url()
        args = {"prepare_threshold": None} if u.startswith("postgresql") else {"check_same_thread": False}
        self.db = create_engine(u, pool_pre_ping=True, connect_args=args)
        with self.db.begin() as c:
            for d in DDL:
                c.execute(text(d))

    def one(self, q, **k):
        with self.db.begin() as c:
            r = c.execute(text(q), k).mappings().first()
            return dict(r) if r else None

    def run(self, q, **k):
        with self.db.begin() as c:
            c.execute(text(q), k)

    # licences -----------------------------------------------------------
    def licence(self, key):
        return self.one("SELECT * FROM licence WHERE id=:i", i=key_id(key))

    def save_licence(self, key, kind, row_limit, ref=None, customer=None, email=None, expires=None, terms=None):
        now = time.time()
        self.run("""INSERT INTO licence(id,kind,stripe_ref,stripe_customer,email,row_limit,created,expires,status,checked,terms)
                    VALUES(:i,:k,:r,:c,:e,:l,:n,:x,'active',:n,:t) ON CONFLICT(id) DO NOTHING""",
                 i=key_id(key), k=kind, r=ref, c=customer, e=(email or "").lower() or None, l=row_limit, n=now, x=expires, t=terms)

    def by_email(self, email):
        with self.db.begin() as c:
            return [dict(r) for r in c.execute(text("SELECT * FROM licence WHERE email=:e ORDER BY created DESC LIMIT 5"), {"e": email.lower()}).mappings()]

    def set_status(self, lid, status):
        self.run("UPDATE licence SET status=:s, checked=:n WHERE id=:i", s=status, n=time.time(), i=lid)

    # allowance ----------------------------------------------------------
    def used(self, lic):
        r = self.one("SELECT n FROM usage_rows WHERE licence_id=:i AND period=:p", i=lic["id"], p=period(lic))
        return r["n"] if r else 0

    def reserve(self, lic, n):
        """Atomically take n units; returns the units left, or None when the allowance does not cover them."""
        k = dict(i=lic["id"], p=period(lic))
        with self.db.begin() as c:
            c.execute(text("INSERT INTO usage_rows VALUES(:i,:p,0) ON CONFLICT(licence_id,period) DO NOTHING"), k)
            got = c.execute(text("UPDATE usage_rows SET n=n+:n WHERE licence_id=:i AND period=:p AND n+:n<=:l"), dict(k, n=n, l=lic["row_limit"])).rowcount
            now = c.execute(text("SELECT n FROM usage_rows WHERE licence_id=:i AND period=:p"), k).scalar()
        return lic["row_limit"] - now if got else None

    def refund(self, lic, n):
        if n:
            self.run("UPDATE usage_rows SET n=n-:n WHERE licence_id=:i AND period=:p AND n>=:n", n=n, i=lic["id"], p=period(lic))

    # funnel -------------------------------------------------------------
    def count(self, event, page):
        self.run("""INSERT INTO funnel VALUES(:d,:e,:p,1) ON CONFLICT(day,event,page) DO UPDATE SET n=funnel.n+1""",
                 d=datetime.now(timezone.utc).strftime("%Y-%m-%d"), e=event, p=page)

    def funnel(self):
        with self.db.begin() as c:
            return [dict(r) for r in c.execute(text("SELECT * FROM funnel ORDER BY day DESC, event, page LIMIT 1000")).mappings()]


def key_id(key):
    return hashlib.sha256(key.encode()).hexdigest()


def period(lic):
    return datetime.now(timezone.utc).strftime("%Y-%m") if lic["kind"] in ("solo", "team") else "all"
