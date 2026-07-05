#!/usr/bin/env python3
"""Verify the conversational twin: chat panel renders, node click focuses, a
question returns a real grounded answer."""
import sys
from playwright.sync_api import sync_playwright
UI="http://127.0.0.1:8138"
def log(*a): print(*a); sys.stdout.flush()
with sync_playwright() as p:
    b=p.chromium.launch(headless=True); pg=b.new_context(viewport={"width":1600,"height":950}).new_page()
    pg.goto(f"{UI}/twin-graph", wait_until="domcontentloaded")
    pg.wait_for_selector('[data-testid="twin-chat"]', timeout=20000)
    log("chat panel present:", pg.locator('[data-testid="twin-chat"]').count())
    # wait for the explorer + cytoscape to be ready inside the iframe
    fr = pg.frame_locator('[data-testid="twin-graph-iframe"]')
    fr.locator('#cy canvas').first.wait_for(timeout=20000)
    pg.wait_for_timeout(2500)

    # simulate a node tap via the exposed cytoscape instance
    tapped = pg.evaluate("""() => {
      const ifr = document.querySelector('[data-testid="twin-graph-iframe"]');
      const cy = ifr && ifr.contentWindow && ifr.contentWindow.__twin && ifr.contentWindow.__twin.cy;
      if (!cy) return {ok:false, why:'no __twin.cy'};
      const n = cy.nodes().filter(n => n.data('label')).first();
      if (!n || n.length===0) return {ok:false, why:'no node'};
      n.emit('tap');
      return {ok:true, label:n.data('label'), type:n.data('type')};
    }""")
    log("node tap:", tapped)
    pg.wait_for_timeout(600)
    foc = pg.locator('[data-testid="twin-focus"]')
    log("focus chip visible:", foc.count(), "text:", (foc.inner_text() if foc.count() else None))

    # ask a question
    ta = pg.locator('[data-testid="twin-chat-input"]')
    ta.click(); ta.fill("In one sentence, what kind of device is this twin and at what wavelength?")
    pg.locator('[data-testid="twin-chat-send"]').click()
    log("question sent; awaiting grounded answer…")
    got=False; ans=""
    for _ in range(60):
        pg.wait_for_timeout(1000)
        tw = pg.locator('[data-testid="twin-msg-twin"]')
        if tw.count():
            ans = tw.last.inner_text()
            if ans and "thinking" not in ans.lower(): got=True; break
    pg.screenshot(path="chat/10-twin-chat.png")
    log("=== TWIN ANSWER ==="); log(ans[:400])
    b.close()
    print("RESULT:", "CONVERSATIONAL TWIN WORKS" if got and ("1300" in ans or "nanobeam" in ans.lower() or "filter" in ans.lower()) else ("answer returned" if got else "NO ANSWER"))
