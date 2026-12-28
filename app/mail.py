"""Sends the licence key by mail (Amazon SES in Frankfurt or Resend). Never customer content."""
import os, smtplib, ssl
from email.message import EmailMessage
import httpx

SENDER = "Sheet Classifier by Decision Models <noreply@mail.decisionmodels.io>"
REPLY = "info@decisionmodels.io"


def send(to, subject, body):
    if any(ch in to for ch in "\r\n ,;<>") or "@" not in to:
        raise ValueError("address")
    if os.getenv("SES_SMTP_USER"):
        m = EmailMessage()
        m["From"], m["To"], m["Reply-To"], m["Subject"] = SENDER, to, REPLY, subject
        m.set_content(body)
        with smtplib.SMTP(os.getenv("SES_SMTP_HOST", "email-smtp.eu-central-1.amazonaws.com"), 587, timeout=20) as s:
            s.starttls(context=ssl.create_default_context())
            s.login(os.environ["SES_SMTP_USER"], os.environ["SES_SMTP_PASSWORD"])
            s.send_message(m)
        return True
    key = os.getenv("RESEND_API_KEY")
    if not key:
        return False
    r = httpx.post("https://api.resend.com/emails", headers={"Authorization": "Bearer " + key}, timeout=20,
                   json={"from": SENDER, "to": [to], "reply_to": REPLY, "subject": subject, "text": body})
    r.raise_for_status()
    return True


def key_mail(key, base, lang):
    if lang == "de":
        return ("Ihr Lizenzschlüssel für Sheet Classifier",
                f"Ihr Lizenzschlüssel:\n\n{key}\n\nIm Browser: {base}/de/key öffnen und den Schlüssel eintragen.\nIn Google Sheets: Menü DM Classifier > Lizenzschlüssel eintragen.\nAnleitung: {base}/de/classify-text-google-sheets\n\nVerbrauch, Rechnungen und Kündigung: {base}/de/key\n\nFragen? Einfach auf diese E-Mail antworten.\n")
    return ("Your Sheet Classifier licence key",
            f"Your licence key:\n\n{key}\n\nIn the browser: open {base}/key and enter the key.\nIn Google Sheets: menu DM Classifier > Set licence key.\nGuide: {base}/classify-text-google-sheets\n\nUsage, invoices and cancellation: {base}/key\n\nQuestions? Just reply to this email.\n")
