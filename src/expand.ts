import { setTimeout as sleep } from "node:timers/promises"

import type { JSHandle, Page } from "puppeteer-core"

function expandOnce(visited: WeakSet<Element>) {
  let changed = false
  for (const details of document.querySelectorAll("details")) {
    // Named groups would otherwise close earlier sections as later ones open
    details.removeAttribute("name")
    if (!details.open) {
      details.open = true
      changed = true
    }
  }

  const more = /^(?:show more|show all|view more|read more|load more|expand(?: all)?|afficher plus|lire la suite|voir plus|mehr anzeigen|mehr lesen|ver más|leer más|cargar más|mostra di più|leggi di più)[.…]*$/i
  for (const button of document.querySelectorAll<HTMLElement>("button, [role=button]")) {
    if (visited.has(button) || !button.isConnected || button.closest("a, form, [hidden], [inert], [aria-disabled=true], nav")) {
      continue
    }
    if (button.matches(":disabled, [aria-expanded=true], [aria-haspopup], [form]") || !button.checkVisibility()) {
      continue
    }
    const label = (button.getAttribute("aria-label") || button.textContent).trim().replace(/\s+/g, " ")
    const disclosure = button.matches("[aria-expanded=false][aria-controls]")
    const toggle = button.closest(".notion-toggle-block") && (button.matches("[aria-expanded=false]") || /^(open|expand|toggle open)$/i.test(label))
    if (more.test(label) || disclosure || toggle) {
      visited.add(button)
      button.click()
      changed = true
    }
  }
  return changed
}

export async function expandContent(page: Page, visited: JSHandle<WeakSet<Element>>) {
  /* oxlint-disable no-await-in-loop -- Each pass needs the disclosures mounted by the previous one */
  for (let pass = 0; pass < 8; pass++) {
    if (!(await page.evaluate(expandOnce, visited))) {
      return pass > 0
    }
    await sleep(100)
  }
  /* oxlint-enable no-await-in-loop */
  return true
}
