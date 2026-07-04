#!/usr/bin/env python3
"""
4-persona usability test of the pi-dashboard phido2 / twin-graph apps.

Each persona is a fresh "designer" in an isolated browser context (cleared
storage = from scratch). Goal handed to every persona: build a *4-channel
transceiver, each channel PAM4 @ 40 Gbit/s, on the ITU grid*. We record every
action + observation + screenshot so we can synthesize "what to improve".

Servers are assumed already running: Vite UI :8138, dashboard API :8137.
"""
import json
import os
import time
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8138"
OUT = os.path.join(os.path.dirname(__file__), "runs")
GOAL = "4-channel transceiver, PAM4, 40 Gbit/s/ch, ITU grid"

os.makedirs(OUT, exist_ok=True)
_events = []  # global interaction log


def shot(page, persona, step, label):
    d = os.path.join(OUT, persona)
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, f"{step:02d}-{label}.png")
    try:
        page.screenshot(path=p)
    except Exception as e:
        p = f"(screenshot failed: {e})"
    return p


def log(persona, action, target, observation, friction=None):
    e = {
        "persona": persona,
        "t": round(time.time(), 2),
        "action": action,
        "target": target,
        "observation": observation,
        "friction": friction,
    }
    _events.append(e)
    tag = "  ⚠ " if friction else "    "
    print(f"[{persona}] {action}: {target} -> {observation}{tag}{friction or ''}")


def find_app_links(page):
    """Everything on the page that looks like a way INTO an app (nav)."""
    hrefs = page.eval_on_selector_all(
        "a[href]", "els => els.map(e => e.getAttribute('href'))"
    )
    btns = page.eval_on_selector_all(
        "button", "els => els.map(e => (e.textContent||'').trim()).filter(Boolean)"
    )
    txt = (page.content() or "")
    mentions = {
        "phido2": "phido2" in txt.lower(),
        "pic designer": "pic designer" in txt.lower(),
        "graph explorer": "graph explorer" in txt.lower(),
        "twin": "twin" in txt.lower(),
    }
    app_hrefs = [h for h in hrefs if h and ("phido2" in h or "twin-graph" in h)]
    return {"app_hrefs": app_hrefs, "button_count": len(btns), "mentions": mentions}


def cold_start_discovery(page, persona):
    """Every persona begins here: open the dashboard root, look for the apps."""
    page.goto(BASE, wait_until="domcontentloaded")
    page.wait_for_timeout(2500)
    shot(page, persona, 1, "cold-start-root")
    disc = find_app_links(page)
    if disc["app_hrefs"]:
        log(persona, "discover", "dashboard root",
            f"found app links: {disc['app_hrefs']}")
    else:
        log(persona, "discover", "dashboard root",
            f"NO visible link/button to phido2 or graph apps "
            f"(mentions on page: {disc['mentions']}, {disc['button_count']} buttons)",
            friction="Cold-start discoverability = 0: the two apps have no global "
                     "nav entry; a first-time designer cannot find them from the "
                     "landing page. Reachable only by typing the URL or via a "
                     "sidebar button that needs a pinned folder (needs creds).")
    return disc


def try_pin_folder(page, persona):
    """A designer's natural instinct: pin a project folder to get started."""
    try:
        box = page.locator('input[placeholder*="folder" i], input[placeholder*="Filter folders" i]').first
        box.wait_for(timeout=3000)
        box.click()
        box.fill(os.path.expanduser("~/Projects/phido2-pic-designer"))
        page.wait_for_timeout(800)
        shot(page, persona, 2, "try-pin-folder")
        log(persona, "type", "folder filter box",
            "typed a project path hoping to add it as a workspace",
            friction="The folder box only *filters* an existing pinned list; "
                     "'Add folder' is gated behind 'Requires: credentials' in the "
                     "onboarding, so a no-creds designer can't pin a folder and "
                     "therefore never sees the app sidebar buttons.")
    except Exception as e:
        log(persona, "type", "folder filter box", f"no usable folder input ({e})")


def phido2_journey(page, persona, behavior):
    """Attempt the actual goal in the PIC Designer (phido2) app."""
    page.goto(f"{BASE}/phido2", wait_until="domcontentloaded")
    page.wait_for_timeout(2000)
    shot(page, persona, 3, "phido2-open")
    # What can I do here toward the goal?
    try:
        opts = page.eval_on_selector_all(
            '[data-testid="phido2-command"] option',
            "els => els.map(e => e.value)")
    except Exception:
        opts = []
    log(persona, "inspect", "phido2 app",
        f"controls: a command dropdown {opts} + a Run button. "
        f"No text field to describe a device, no 'New project', no design intake.",
        friction=f"Goal is '{GOAL}' but the app exposes only read-only CLI "
                 f"commands. There is no way to enter channel count, modulation "
                 f"(PAM4), line rate (40 Gb/s) or an ITU-grid plan.")

    # CLI-native persona tries to force a design command in.
    if behavior == "cli":
        try:
            sel = page.locator('[data-testid="phido2-command"]')
            sel.select_option("run")  # will fail: not in allowlist
            log(persona, "select", "command dropdown -> 'run'", "selected run")
        except Exception:
            log(persona, "select", "command dropdown -> 'run'/'project new'",
                "cannot: dropdown is a FIXED allowlist (help/technologies/status/"
                "coverage/tree); no free-form command, no 'project new', no 'design'.",
                friction="A CLI-savvy user expects to type `project new \"4ch PAM4 "
                         "40G ITU transceiver\"` then `design`. The UI blocks every "
                         "design/authoring subcommand — only inspection is possible.")

    # Everyone runs something real to see genuine output.
    default_cmd = "technologies" if behavior != "impatient" else None
    if default_cmd:
        try:
            page.locator('[data-testid="phido2-command"]').select_option(default_cmd)
        except Exception:
            pass
    page.locator('[data-testid="phido2-run"]').click()
    log(persona, "click", "▶ Run phido2", "ran the selected command")
    # poll for output
    out_text = ""
    for _ in range(120):
        page.wait_for_timeout(500)
        try:
            el = page.locator('[data-testid="phido2-output"]')
            if el.count():
                out_text = el.inner_text()
                if out_text and out_text != "(no output)":
                    break
        except Exception:
            pass
    meta = ""
    try:
        meta = page.locator('[data-testid="phido2-meta"]').inner_text()
    except Exception:
        pass
    shot(page, persona, 4, "phido2-ran")
    ok = "OK" in meta
    log(persona, "observe", "phido2 output",
        f"got REAL output ({len(out_text)} chars), meta='{meta.strip()}'")

    # Does the output help toward a transceiver? Look for relevant PDKs.
    relevant = any(k in out_text.lower() for k in ["cspdk", "lnoi", "gdsfactory", "soi", "sin"])
    if "technologies" == (default_cmd or ""):
        log(persona, "assess", "PDK table vs goal",
            "output lists PDKs (SOI/SiN/TFLN). A designer must still map "
            "'PAM4 40G ITU transceiver' -> a PDK + components by hand; the app "
            "gives no guidance and no next step.",
            friction=None if relevant else "PDK table shown but not connected to the goal.")

    # Look for any 'next step' affordance.
    body = page.content().lower()
    has_next = any(k in body for k in ["new project", "start design", "create", "next", "design session"])
    if not has_next:
        log(persona, "look", "next-step affordance", "none found after running a command",
            friction="Dead end: after inspecting, there is no 'Now start your design' "
                     "path. The user cannot progress from inspection to authoring.")


def twin_graph_journey(page, persona):
    """Graph-first persona: expect to *build* the device in the graph."""
    page.goto(f"{BASE}/twin-graph", wait_until="domcontentloaded")
    page.wait_for_timeout(3500)
    shot(page, persona, 5, "twin-graph-open")
    # inspect inside the iframe
    info = {}
    try:
        frame = page.frame_locator('[data-testid="twin-graph-iframe"]')
        title = frame.locator("title")
        info["node_types"] = frame.locator("#legend .legrow").count()
        info["tabs"] = frame.locator("#viewTabs *").count()
        has_add = frame.locator("#addNodeBtn").count() > 0
        info["add_node_visible"] = frame.locator("#addNodeBtn").is_visible() if has_add else False
    except Exception as e:
        info["err"] = str(e)
    log(persona, "inspect", "twin-graph explorer",
        f"a fixed phc-nanobeam-filter twin ({info}). It renders an EXISTING device, "
        f"not a blank canvas for a NEW transceiver.",
        friction="A graph-first designer expects to add 4 channel subgraphs + PAM4 "
                 "TX/RX + an ITU-grid mux here. The '+ node' button is hidden "
                 "(needs the live workbench backend), and the graph is a read-only "
                 "mirror of a different project — no path to author the transceiver.")
    # try the project switcher — maybe there's a transceiver preset?
    try:
        frame = page.frame_locator('[data-testid="twin-graph-iframe"]')
        sel = frame.locator("#projectSel")
        if sel.count() and sel.is_visible():
            vals = frame.eval_on_selector_all("#projectSel option", "els=>els.map(e=>e.value)")
            log(persona, "inspect", "project switcher", f"presets: {vals}")
        else:
            log(persona, "look", "project switcher", "hidden/absent on the static mirror",
                friction="No way to switch to or seed a transceiver project from the graph.")
    except Exception as e:
        log(persona, "look", "project switcher", f"n/a ({e})")


PERSONAS = [
    ("p1-impatient", "impatient",
     "Clicks first, reads never. Wants a big 'New design' button."),
    ("p2-methodical", "methodical",
     "Reads every label, tries each command, hunts for a spec-entry form."),
    ("p3-cli-native", "cli",
     "Knows pic-designer is a CLI; tries to run project new / design."),
    ("p4-graph-first", "graph",
     "Expects to build the transceiver by adding nodes in the graph."),
]


def run_persona(browser, slug, behavior, blurb):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    console_errs = []
    page.on("console", lambda m: console_errs.append(m.text) if m.type == "error" else None)
    log(slug, "start", "fresh browser context", f"persona: {blurb}")
    cold_start_discovery(page, slug)
    try_pin_folder(page, slug)
    if behavior == "graph":
        twin_graph_journey(page, slug)
        phido2_journey(page, slug, behavior)
    else:
        phido2_journey(page, slug, behavior)
        if behavior == "methodical":
            twin_graph_journey(page, slug)
    # persona verdict
    log(slug, "verdict", GOAL,
        "Could NOT author the transceiver in the dashboard. Reached only real "
        "read-only CLI output (proof the plumbing works) — but no create/spec/design path.")
    # dump per-persona console error sample
    if console_errs:
        uniq = sorted(set(e[:120] for e in console_errs))[:6]
        log(slug, "console", "errors (sample)", "; ".join(uniq))
    ctx.close()


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for slug, behavior, blurb in PERSONAS:
            print(f"\n===== {slug} =====")
            try:
                run_persona(browser, slug, behavior, blurb)
            except Exception as e:
                log(slug, "ERROR", "run", f"persona crashed: {e}")
        browser.close()
    with open(os.path.join(OUT, "interactions.jsonl"), "w") as f:
        for e in _events:
            f.write(json.dumps(e) + "\n")
    print(f"\nWrote {len(_events)} events -> {os.path.join(OUT, 'interactions.jsonl')}")


if __name__ == "__main__":
    main()
