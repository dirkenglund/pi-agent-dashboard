#!/usr/bin/env python3
"""
End-to-end: pin a folder in the dashboard, spawn a pi session, set its model,
send a chat message, and capture the genuine model response.
"""
import time, json, sys
from playwright.sync_api import sync_playwright

UI = "http://127.0.0.1:8138"
API = "http://127.0.0.1:8137"
CWD = "/Users/englund/Projects/pidash-graphviz-wt"
# Answer 'EGNARO' (ORANGE reversed) is NOT in the prompt text -> an echo can't
# produce it; only a genuine model reply can.
TOKEN = "EGNARO"
PROMPT = "Spell the word ORANGE backwards. Reply with only that one uppercase word, nothing else."

def log(*a): print(*a); sys.stdout.flush()

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    ctx = b.new_context(viewport={"width":1500,"height":950})
    pg = ctx.new_page()
    errs=[]
    pg.on("console", lambda m: errs.append(m.text[:160]) if m.type=="error" else None)
    pg.goto(UI, wait_until="domcontentloaded")
    pg.wait_for_timeout(3500)
    pg.screenshot(path="chat/01-landing.png")

    # 1) onboarding unlocked?
    step1_done = pg.locator('[data-testid="onboarding-step-1-done"]').count()
    add_btn = pg.locator('[data-testid="onboarding-step-2-cta"], [data-testid="dashboard-add-folder-btn"]').first
    log("step1 credentials done:", step1_done, "| add-folder present:", add_btn.count())

    # 2) pin folder
    add_btn.click()
    pg.wait_for_selector('[data-testid="pin-directory-dialog"]', timeout=8000)
    dlg = pg.locator('[data-testid="pin-directory-dialog"]')
    inp = dlg.locator('input').first
    inp.click(); inp.fill(CWD)
    pg.wait_for_timeout(400)
    pg.screenshot(path="chat/02-pin-dialog.png")
    inp.press("Enter")
    pg.wait_for_timeout(2500)
    pg.screenshot(path="chat/03-after-pin.png")

    # 3) spawn a session (reveal the folder's spawn button)
    spawn = pg.locator('[data-testid="folder-spawn-session-btn"]').first
    if not spawn.count():
        # try clicking the folder row to expand
        rows = pg.locator('text=pidash-graphviz-wt')
        if rows.count(): rows.first.click(); pg.wait_for_timeout(800)
    spawn = pg.locator('[data-testid="folder-spawn-session-btn"]').first
    log("spawn button present:", spawn.count())
    if spawn.count():
        spawn.first.click()
    pg.wait_for_timeout(1500)
    pg.screenshot(path="chat/04-spawn-clicked.png")

    # 4) wait for the session to register
    sid=None
    for _ in range(60):
        r = pg.request.get(f"{API}/api/sessions")
        data = r.json().get("data", [])
        if data:
            sid = data[0].get("id") or data[0].get("sessionId")
            log("session registered:", sid, "| status:", data[0].get("status"))
            break
        pg.wait_for_timeout(1000)
    if not sid:
        log("NO SESSION registered. console errors:", errs[:6]); pg.screenshot(path="chat/05-no-session.png"); b.close(); sys.exit(1)

    # wait for the bridge to actually connect before setting model / sending
    log("waiting for bridge to connect…"); pg.wait_for_timeout(9000)

    # 5) set model -> anthropic/claude-haiku-4-5
    mr = pg.request.post(f"{API}/api/session/{sid}/model",
                         data=json.dumps({"provider":"anthropic","modelId":"claude-haiku-4-5"}),
                         headers={"content-type":"application/json"})
    log("set_model:", mr.status, mr.text()[:120])
    pg.wait_for_timeout(1500)

    # 6) wait for composer, type + send
    pg.wait_for_selector('[data-testid="composer-root"] textarea', timeout=20000)
    ta = pg.locator('[data-testid="composer-root"] textarea').first
    ta.click(); ta.fill(PROMPT)
    pg.screenshot(path="chat/06-typed.png")
    pg.locator('[data-testid="send-button"]').first.click()
    log("message sent; waiting for model response…")

    # 7) poll the chat for the response token
    got=None
    for _ in range(90):
        pg.wait_for_timeout(1000)
        body = pg.inner_text("body")
        if TOKEN in body:
            got = TOKEN
            break
    pg.screenshot(path="chat/07-response.png", full_page=False)
    # capture assistant text region
    body = pg.inner_text("body")
    log("=== RESPONSE TOKEN SEEN:", bool(got), "===")
    # crude extract around token
    if got:
        i = body.find(TOKEN); log("context:", repr(body[max(0,i-60):i+40]))
    else:
        log("last console errors:", errs[:8])
        log("body tail:", body[-500:])
    b.close()
    print("RESULT:", "CHAT WORKS — real model response captured" if got else "NO RESPONSE")
