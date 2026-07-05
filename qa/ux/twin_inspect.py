#!/usr/bin/env python3
"""Feature (b): clicking a ref chip opens that node's inspector in the explorer."""
import sys
from playwright.sync_api import sync_playwright
UI="http://127.0.0.1:8138"
def log(*a): print(*a); sys.stdout.flush()
def inspector_text(pg):
    return pg.evaluate("""() => { const ifr=document.querySelector('[data-testid="twin-graph-iframe"]');
      const d=ifr&&ifr.contentDocument; const el=d&&(d.getElementById('inspector')||d.querySelector('.inspector'));
      return el? el.innerText : ''; }""")
with sync_playwright() as p:
    b=p.chromium.launch(headless=True); pg=b.new_context(viewport={"width":1600,"height":950}).new_page()
    pg.goto(f"{UI}/twin-graph", wait_until="domcontentloaded")
    pg.wait_for_selector('[data-testid="twin-chat"]', timeout=20000)
    fr=pg.frame_locator('[data-testid="twin-graph-iframe"]'); fr.locator('#cy canvas').first.wait_for(timeout=20000)
    pg.wait_for_timeout(2500)
    before=inspector_text(pg); log("inspector BEFORE:", repr(before[:60]))
    ta=pg.locator('[data-testid="twin-chat-input"]'); ta.click()
    ta.fill("Why does SYS-002 fail? Name the node.")
    pg.locator('[data-testid="twin-chat-send"]').click()
    log("asked; awaiting ref chips…")
    chip=None
    for _ in range(60):
        pg.wait_for_timeout(1000)
        chips=pg.locator('[data-testid="twin-refchip"]')
        if chips.count():
            # find the SYS-002 chip
            for i in range(chips.count()):
                t=chips.nth(i).inner_text()
                if "SYS-002" in t: chip=chips.nth(i); break
            if chip: break
    if not chip: log("no SYS-002 ref chip"); b.close(); sys.exit(1)
    log("clicking ref chip:", chip.inner_text().strip())
    chip.click()
    pg.wait_for_timeout(1500)
    after=inspector_text(pg); log("inspector AFTER:", repr(after[:200]))
    pg.screenshot(path="chat/13-inspect.png")
    b.close()
    ok = ("SYS-002" in after) and after != before and any(k in after for k in ["Quality factor","7360","10000","measured","target","fail"])
    print("RESULT:", "REF CHIP → INSPECTOR opens node details" if ok else f"FAIL (after={after[:120]!r})")
