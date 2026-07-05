#!/usr/bin/env python3
"""Verify the Living Graph: an answer's referenced nodes get highlighted in cy."""
import sys
from playwright.sync_api import sync_playwright
UI="http://127.0.0.1:8138"
def log(*a): print(*a); sys.stdout.flush()
with sync_playwright() as p:
    b=p.chromium.launch(headless=True); pg=b.new_context(viewport={"width":1600,"height":950}).new_page()
    pg.goto(f"{UI}/twin-graph", wait_until="domcontentloaded")
    pg.wait_for_selector('[data-testid="twin-chat"]', timeout=20000)
    fr=pg.frame_locator('[data-testid="twin-graph-iframe"]'); fr.locator('#cy canvas').first.wait_for(timeout=20000)
    pg.wait_for_timeout(2500)
    ta=pg.locator('[data-testid="twin-chat-input"]'); ta.click()
    ta.fill("Why do SYS-002 and SYS-003 fail, and how is the coupling gap involved? Name the nodes.")
    pg.locator('[data-testid="twin-chat-send"]').click()
    log("asked multi-node question; awaiting answer + highlight…")
    refs=[]
    for _ in range(60):
        pg.wait_for_timeout(1000)
        if pg.locator('[data-testid="twin-refs"]').count():
            refs=[c.strip() for c in pg.locator('[data-testid="twin-refs"] .refchip').all_inner_texts()]
            break
    log("ref chips shown:", refs)
    pg.wait_for_timeout(1200)  # let the fit animation + class apply
    highlighted = pg.evaluate("""() => {
      const ifr=document.querySelector('[data-testid="twin-graph-iframe"]');
      const cy=ifr && ifr.contentWindow && ifr.contentWindow.__twin && ifr.contentWindow.__twin.cy;
      if(!cy) return {ok:false};
      return {ok:true, nodes: cy.nodes('.twinref').map(n=>n.id()), edges: cy.edges('.twinref').length};
    }""")
    log("cy highlighted:", highlighted)
    pg.screenshot(path="chat/11-twin-highlight.png")
    b.close()
    ids=set(highlighted.get("nodes",[]) if highlighted else [])
    ok = highlighted and highlighted.get("ok") and ("SYS-002" in ids) and len(ids)>=2
    print("RESULT:", "LIVING GRAPH — answer highlights referenced nodes" if ok else f"highlight incomplete: {ids}")
