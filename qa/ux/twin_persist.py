#!/usr/bin/env python3
"""Feature (c): the Ask-the-twin conversation survives a page reload (per-twin)."""
import sys
from playwright.sync_api import sync_playwright
UI="http://127.0.0.1:8138"
MARK="MARKER-Q-7788"
def log(*a): print(*a); sys.stdout.flush()
def user_msgs(pg):
    return pg.locator('[data-testid="twin-msg-user"]').all_inner_texts()
with sync_playwright() as p:
    b=p.chromium.launch(headless=True)
    ctx=b.new_context(viewport={"width":1500,"height":950})  # one context -> localStorage persists across reload
    pg=ctx.new_page()
    pg.goto(f"{UI}/twin-graph", wait_until="domcontentloaded")
    pg.wait_for_selector('[data-testid="twin-chat-input"]', timeout=20000)
    pg.wait_for_timeout(1500)
    ta=pg.locator('[data-testid="twin-chat-input"]'); ta.click()
    ta.fill(f"{MARK}: in one word, what wavelength does this twin target?")
    pg.locator('[data-testid="twin-chat-send"]').click()
    log("sent message with marker; awaiting twin reply…")
    for _ in range(60):
        pg.wait_for_timeout(1000)
        if pg.locator('[data-testid="twin-msg-twin"]').count(): break
    before_user=user_msgs(pg); before_twin=pg.locator('[data-testid="twin-msg-twin"]').count()
    log("BEFORE reload — user msgs:", len(before_user), "| twin msgs:", before_twin, "| marker present:", any(MARK in m for m in before_user))
    pg.wait_for_timeout(1200)  # let the save effect flush

    # RELOAD (same context → localStorage persists)
    pg.reload(wait_until="domcontentloaded")
    pg.wait_for_selector('[data-testid="twin-chat"]', timeout=20000)
    pg.wait_for_timeout(2500)  # let the restore effect (fetch context → load) run
    after_user=user_msgs(pg); after_twin=pg.locator('[data-testid="twin-msg-twin"]').count()
    log("AFTER reload  — user msgs:", len(after_user), "| twin msgs:", after_twin, "| marker present:", any(MARK in m for m in after_user))
    pg.screenshot(path="chat/14-persist.png")
    b.close()
    restored = any(MARK in m for m in after_user) and after_twin >= 1
    print("RESULT:", "CONVERSATION PERSISTED across reload" if restored else "NOT restored")
