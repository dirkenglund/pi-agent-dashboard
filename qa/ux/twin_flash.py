#!/usr/bin/env python3
"""Feature (a): highlighting flashes nodes WITHOUT moving the viewport."""
import sys
from playwright.sync_api import sync_playwright
UI="http://127.0.0.1:8138"
def log(*a): print(*a); sys.stdout.flush()
def viewport(pg):
    return pg.evaluate("""() => { const ifr=document.querySelector('[data-testid="twin-graph-iframe"]');
      const cy=ifr&&ifr.contentWindow&&ifr.contentWindow.__twin&&ifr.contentWindow.__twin.cy;
      return cy? {zoom: cy.zoom(), pan: cy.pan()} : null; }""")
with sync_playwright() as p:
    b=p.chromium.launch(headless=True); pg=b.new_context(viewport={"width":1600,"height":950}).new_page()
    pg.goto(f"{UI}/twin-graph", wait_until="domcontentloaded")
    pg.wait_for_selector('[data-testid="twin-chat"]', timeout=20000)
    fr=pg.frame_locator('[data-testid="twin-graph-iframe"]'); fr.locator('#cy canvas').first.wait_for(timeout=20000)
    pg.wait_for_timeout(2500)
    # user pans/zooms to some view, then we must NOT move it
    pg.evaluate("""() => { const cy=document.querySelector('[data-testid="twin-graph-iframe"]').contentWindow.__twin.cy;
      cy.zoom(1.4); cy.pan({x:120,y:60}); }""")
    before=viewport(pg); log("viewport BEFORE ask:", before)
    ta=pg.locator('[data-testid="twin-chat-input"]'); ta.click()
    ta.fill("Why does SYS-002 fail? Name the node.")
    pg.locator('[data-testid="twin-chat-send"]').click()
    log("asked; awaiting highlight…")
    lit=None
    for _ in range(60):
        pg.wait_for_timeout(1000)
        st=pg.evaluate("""() => { const cy=document.querySelector('[data-testid="twin-graph-iframe"]').contentWindow.__twin.cy;
          return {ref: cy.nodes('.twinref').map(n=>n.id()), flash: cy.nodes('.twinflash').length}; }""")
        if st["ref"]: lit=st; break
    pg.screenshot(path="chat/12-flash.png")  # capture during/after flash
    after=viewport(pg); log("highlighted:", lit); log("viewport AFTER:", after)
    b.close()
    def close(a,bv): return abs(a["zoom"]-bv["zoom"])<1e-6 and abs(a["pan"]["x"]-bv["pan"]["x"])<0.5 and abs(a["pan"]["y"]-bv["pan"]["y"])<0.5
    moved = not (before and after and close(before,after))
    ok = lit and lit["ref"] and not moved
    print("RESULT:", "FLASH-NOT-FIT: nodes highlighted, viewport unchanged" if ok else f"FAIL (moved={moved}, lit={lit})")
