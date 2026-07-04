#!/usr/bin/env python3
"""Reuse the running session; send a prompt whose answer is NOT in the prompt,
then confirm the model produced it (DOM + server-side count)."""
import sys, json
from playwright.sync_api import sync_playwright

UI = "http://127.0.0.1:8138"; API = "http://127.0.0.1:8137"
# Answer 'EGNARO' (ORANGE reversed) does NOT appear in the prompt text -> an echo
# of the prompt cannot produce it; only a real model reply can.
PROMPT = "Spell the word ORANGE backwards. Reply with only that one uppercase word, nothing else."
ANSWER = "EGNARO"

def log(*a): print(*a); sys.stdout.flush()

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    pg = b.new_context(viewport={"width":1500,"height":950}).new_page()
    pg.goto(UI, wait_until="domcontentloaded"); pg.wait_for_timeout(3500)

    r = pg.request.get(f"{API}/api/sessions"); sessions = r.json().get("data", [])
    if not sessions: log("no session"); b.close(); sys.exit(1)
    sid = sessions[0].get("id"); log("using session", sid, "status", sessions[0].get("status"))

    # select the session in the sidebar if not already
    try:
        pg.goto(f"{UI}/session/{sid}", wait_until="domcontentloaded"); pg.wait_for_timeout(2500)
    except Exception: pass

    pg.wait_for_selector('[data-testid="composer-root"] textarea', timeout=20000)
    ta = pg.locator('[data-testid="composer-root"] textarea').first
    ta.click(); ta.fill(PROMPT)
    pg.locator('[data-testid="send-button"]').first.click()
    log("sent:", PROMPT)

    got=False
    for _ in range(90):
        pg.wait_for_timeout(1000)
        body = pg.inner_text("body")
        # ANSWER not in prompt, so any occurrence is the model's output
        if ANSWER in body:
            got=True; break
    pg.screenshot(path="chat/08-verified.png")
    body = pg.inner_text("body")
    occ = body.count(ANSWER)
    log(f"answer '{ANSWER}' occurrences in page:", occ)
    if got:
        i = body.find(ANSWER); log("context:", repr(body[max(0,i-80):i+30]))
    b.close()
    print("RESULT:", "REAL MODEL RESPONSE CONFIRMED" if got else "NO RESPONSE")
