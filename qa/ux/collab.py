#!/usr/bin/env python3
"""
4-user COLLABORATION test of the phido2 Design Room.

Four isolated browser contexts (= four designers) open /phido2 at once. We drive
real co-editing + chat + an agent invocation, and assert every user SEES the
others' changes through the shared room. Captures a screenshot per user.
"""
import os
import time
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8138"
OUT = os.path.join(os.path.dirname(__file__), "collab")
os.makedirs(OUT, exist_ok=True)
USERS = ["u1-lead", "u2-rf", "u3-photonics", "u4-verify"]


def open_room(ctx, slug):
    page = ctx.new_page()
    page.goto(f"{BASE}/phido2", wait_until="domcontentloaded")
    # Design Room is the default tab.
    page.wait_for_selector('[data-testid="phido2-room"]', timeout=20000)
    page.wait_for_timeout(1500)  # let presence heartbeat + first poll land
    return page


def main():
    results = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctxs = [browser.new_context(viewport={"width": 1400, "height": 900}) for _ in USERS]
        pages = [open_room(c, s) for c, s in zip(ctxs, USERS)]

        # Give presence time to converge across all four.
        time.sleep(3)
        # How many people does user 1 see in the room?
        seen0 = pages[0].locator('[data-testid="room-presence"]').count()
        print(f"[presence] u1 sees {seen0} participants in the room")

        # u1 (lead) sets the PDK on the shared spec (real select -> commits on change).
        pages[0].locator('[data-testid="room-pdk"]').select_option("cspdk.sin300")
        print("[edit] u1 set PDK -> cspdk.sin300")

        # u2 (rf) edits notes.
        notes = pages[1].locator('[data-testid="room-notes"]')
        notes.click()
        notes.fill("PAM4, 4 lambda on 100 GHz ITU grid; DSP-free direct detect target.")
        pages[1].locator('[data-testid="room-title"]').click()  # blur notes -> commit
        print("[edit] u2 edited notes")

        # u3 (photonics) posts a chat message.
        msg = pages[2].locator('[data-testid="room-message"]')
        msg.click()
        msg.fill("SiN 300 gives low loss for the DWDM mux — good call.")
        pages[2].locator('[data-testid="room-send"]').click()
        print("[chat] u3 sent a message")

        # u4 (verify) pulls the AGENT into the room (real pic-designer run).
        pages[3].locator('[data-testid="room-ask-agent"]').click()
        print("[agent] u4 asked the phido2 agent to run 'technologies'")

        # Let everything propagate (agent run ~1.5s + polls @1.5s).
        time.sleep(6)

        # Now ASSERT cross-user visibility from OTHER users' screens.
        def read(page):
            pdk = page.eval_on_selector('[data-testid="room-pdk"]', "el => el.value")
            notes = page.evaluate("""() => { const t=document.querySelector('[data-testid=\"room-notes\"]'); return t?t.value:''; }""")
            feed = page.inner_text('[data-testid="phido2-room"]')
            return {
                "pdk_seen": pdk,
                "notes_seen": ("DSP-free" in notes),
                "u3_msg_seen": ("low loss for the DWDM mux" in feed),
                "agent_reply_seen": ("phido2 agent" in feed and "Foundry PDKs" in feed),
                "presence": page.locator('[data-testid="room-presence"]').count(),
            }

        for slug, page in zip(USERS, pages):
            r = read(page)
            results[slug] = r
            page.screenshot(path=os.path.join(OUT, f"{slug}.png"))
            print(f"[verify] {slug}: {r}")

        browser.close()

    # Summarize
    print("\n===== COLLAB VERIFICATION =====")
    ok = True
    for slug, r in results.items():
        cross = (r["pdk_seen"] == "cspdk.sin300" and r["notes_seen"] and r["u3_msg_seen"] and r["agent_reply_seen"])
        ok = ok and cross and r["presence"] >= 4
        print(f"{slug}: sees_pdk={r['pdk_seen']=='cspdk.sin300'} notes={r['notes_seen']} "
              f"u3msg={r['u3_msg_seen']} agent={r['agent_reply_seen']} presence={r['presence']} -> {'PASS' if cross else 'FAIL'}")
    print("RESULT:", "ALL USERS IN SYNC (users + agent collaborating)" if ok else "SYNC INCOMPLETE")


if __name__ == "__main__":
    main()
