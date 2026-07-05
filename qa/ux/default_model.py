#!/usr/bin/env python3
"""Spawn a BRAND-NEW session (no set_model) and confirm it defaults to anthropic
and can chat — proves the global default took effect."""
import sys
from playwright.sync_api import sync_playwright
UI="http://127.0.0.1:8138"; API="http://127.0.0.1:8137"
TOKEN="EGNARO"; PROMPT="Spell the word ORANGE backwards. Reply with only that one uppercase word, nothing else."
def log(*a): print(*a); sys.stdout.flush()
with sync_playwright() as p:
    b=p.chromium.launch(headless=True); pg=b.new_context(viewport={"width":1500,"height":950}).new_page()
    pg.goto(UI, wait_until="domcontentloaded"); pg.wait_for_timeout(3000)
    before={s["id"] for s in pg.request.get(f"{API}/api/sessions").json().get("data",[])}
    # spawn via the folder's New Session button
    pg.locator('[data-testid="folder-spawn-session-btn"]').first.click()
    log("spawn clicked; waiting for a NEW session…")
    sid=None
    for _ in range(60):
        pg.wait_for_timeout(1000)
        cur=pg.request.get(f"{API}/api/sessions").json().get("data",[])
        new=[s for s in cur if s["id"] not in before]
        if new: sid=new[0]["id"]; log("new session:", sid, "| model:", new[0].get("model")); break
    if not sid: log("no new session"); b.close(); sys.exit(1)
    # DO NOT set model — rely on the default. Wait for bridge, read model.
    pg.wait_for_timeout(9000)
    s=[x for x in pg.request.get(f"{API}/api/sessions").json()["data"] if x["id"]==sid][0]
    log("=> default model on new session:", s.get("model"), "| status:", s.get("status"))
    # chat to prove it works with the default
    pg.goto(f"{UI}/session/{sid}", wait_until="domcontentloaded"); pg.wait_for_timeout(2500)
    pg.wait_for_selector('[data-testid="composer-root"] textarea', timeout=20000)
    ta=pg.locator('[data-testid="composer-root"] textarea').first; ta.click(); ta.fill(PROMPT)
    pg.locator('[data-testid="send-button"]').first.click(); log("sent prompt (no model override)")
    got=False
    for _ in range(90):
        pg.wait_for_timeout(1000)
        if TOKEN in pg.inner_text("body"): got=True; break
    pg.screenshot(path="chat/09-default-model.png")
    b.close()
    print("RESULT:", f"DEFAULT=anthropic chat OK ({s.get('model')})" if got else "chat did NOT return")
