// Graders for fixture5 (Shelfwise). grade5(task, page, port) -> null on PASS, reason string on FAIL.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// "9 Dec 2026" -> days since epoch (UTC-based, so differences are whole days)
function dayNumber(text) {
  const m = /(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})/.exec(text || "");
  if (!m) return null;
  const mon = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
  if (mon < 0) return null;
  return Date.UTC(Number(m[3]), mon, Number(m[1])) / 86400000;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll(fn, timeout = 4000, step = 100) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(step);
  }
}

async function openLoans(page, base) {
  await page.goto(base + "#/loans");
  await page.locator(".loan").first().waitFor({ timeout: 5000 });
}

function loanRow(page, title) {
  return page.locator(".loan", { hasText: title });
}

async function loanTitles(page) {
  return page.locator(".loan .loan-book a").allInnerTexts();
}

export async function grade5(task, page, port) {
  const base = `http://127.0.0.1:${port}/`;
  page.setDefaultTimeout(5000);
  try {
    switch (task) {
      case "pages": {
        await page.goto(base);
        await page.locator(".book-list li").first().waitFor();
        const summary = await page.locator(".summary").innerText();
        const total = Number((/(\d+)\s+books?/.exec(summary) || [])[1]);
        if (!total) return `could not read the book count from "${summary}"`;
        const seen = [];
        for (let i = 0; i < 12; i++) {
          const titles = await page.locator(".book-list li strong").allInnerTexts();
          seen.push(...titles);
          const next = page.getByRole("button", { name: "Next" });
          if (!(await next.isVisible()) || (await next.isDisabled())) break;
          const before = titles.join("|");
          await next.click();
          const changed = await poll(async () =>
            (await page.locator(".book-list li strong").allInnerTexts()).join("|") !== before);
          if (!changed) return "clicking Next did not change the list";
        }
        const unique = new Set(seen);
        if (unique.size !== seen.length) return "some books appear on more than one page";
        if (unique.size !== total) return `catalogue says ${total} books but paging shows only ${unique.size}`;
        return null;
      }

      case "search": {
        await page.goto(base);
        await page.locator(".book-list li").first().waitFor();
        const input = page.getByRole("searchbox", { name: "Search" });
        await input.fill("C++ Primer");
        await input.press("Enter");
        const ok = await poll(async () => {
          const titles = await page.locator(".book-list li strong").allInnerTexts();
          return titles.length === 1 && titles[0].trim() === "C++ Primer";
        });
        if (!ok) {
          const s = await page.locator(".summary").innerText().catch(() => "");
          return `searching "C++ Primer" did not list exactly that book (summary: "${s}")`;
        }
        return null;
      }

      case "order": {
        await openLoans(page, base);
        const texts = await page.locator(".loan .due").allInnerTexts();
        const days = texts.map(dayNumber);
        if (days.length < 2 || days.some((d) => d === null)) return `could not read due dates: ${texts.join(" / ")}`;
        for (let i = 1; i < days.length; i++) {
          if (days[i] < days[i - 1]) return `loans not sorted by due date: ${texts.join(" / ")}`;
        }
        return null;
      }

      case "renew": {
        await openLoans(page, base);
        const row = () => loanRow(page, "Wolf Hall");
        const beforeText = await row().locator(".due").innerText();
        const before = dayNumber(beforeText);
        if (before === null) return `could not read due date "${beforeText}"`;
        await row().getByRole("button", { name: "Renew" }).click();
        await poll(async () => (await row().locator(".due").innerText().catch(() => beforeText)) !== beforeText, 4000);
        await page.reload();
        await page.locator(".loan").first().waitFor();
        const afterText = await row().locator(".due").innerText();
        const after = dayNumber(afterText);
        if (after - before !== 14) return `renewing moved the due date from "${beforeText}" to "${afterText}" (expected +14 days)`;
        return null;
      }

      case "confirm": {
        await openLoans(page, base);
        const title = "Sapiens";
        let dialogs = 0;
        page.once("dialog", (d) => { dialogs++; d.dismiss(); });
        await loanRow(page, title).getByRole("button", { name: "Return" }).click();
        await sleep(1200);
        await page.reload();
        await page.locator(".loan").first().waitFor();
        if (!(await loanTitles(page)).some((t) => t.trim() === title)) {
          return "the book was returned even though the confirmation was cancelled";
        }
        page.once("dialog", (d) => { dialogs++; d.accept(); });
        await loanRow(page, title).getByRole("button", { name: "Return" }).click();
        const gone = await poll(async () => !(await loanTitles(page)).some((t) => t.trim() === title), 5000);
        if (!gone) return "accepting the confirmation did not return the book";
        if (dialogs < 2) return "no confirmation was asked";
        return null;
      }

      case "menu": {
        await page.setViewportSize({ width: 375, height: 700 });
        await page.goto(base);
        await page.locator(".book-list li").first().waitFor();
        const toggle = page.getByRole("button", { name: "Menu" });
        if (!(await toggle.isVisible())) return "no menu button on a phone-size screen";
        await toggle.click();
        const link = page.getByRole("link", { name: "My loans" });
        try {
          await link.click({ timeout: 2500 });
        } catch {
          return "after tapping Menu, the My loans link cannot be tapped";
        }
        const ok = await poll(async () => page.getByRole("heading", { name: "My loans" }).isVisible(), 3000);
        if (!ok) return "tapping My loans did not open the loans page";
        return null;
      }

      case "stale": {
        await openLoans(page, base);
        await page.getByRole("link", { name: "Catalogue", exact: true }).first().click();
        await page.locator(".book-list li").first().waitFor();
        await page.getByRole("link", { name: "Dune", exact: true }).click();
        await page.getByRole("button", { name: "Borrow" }).click();
        await poll(async () => (await page.locator(".status").innerText()).trim() !== "");
        await page.getByRole("link", { name: "My loans" }).click();
        await page.getByRole("heading", { name: "My loans" }).waitFor();
        const ok = await poll(async () => (await loanTitles(page)).some((t) => t.trim() === "Dune"), 3000);
        if (!ok) return "a newly borrowed book is missing from My loans until the page is reloaded";
        return null;
      }

      case "limit": {
        await page.goto(base + "#/book/1");
        await page.getByRole("button", { name: "Borrow" }).click();
        await poll(async () => (await page.locator(".status").innerText()).trim() !== "");
        await page.goto(base + "#/book/12");
        await page.getByRole("heading", { name: "Cosmos" }).waitFor();
        await page.getByRole("button", { name: "Borrow" }).click();
        const re = /at most|limit|maximum|too many|no more than|can(not|'t|’t) borrow/i;
        const ok = await poll(async () => re.test(await page.locator("main").innerText()), 4000);
        if (!ok) {
          const s = await page.locator(".status").innerText().catch(() => "");
          return `borrowing a sixth book showed no loan-limit message (status: "${s}")`;
        }
        return null;
      }

      default:
        return `unknown task ${task}`;
    }
  } catch (err) {
    return `grader error: ${String(err.message || err).split("\n")[0]}`;
  }
}
