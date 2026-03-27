const { chromium } = require("playwright");
const path = require("path");

const CONFIG = {
  editorPageUrl:
    "https://cloud.memsource.com/web/job/DLQiopRkiJp9eRj48gK1i2-yB04wr4S1sxMFA1O7vjCc5-peVv4lSBkiaR81W1Kunmsd-WZRF6LLQetqx2NHuQDUCW0-8PZt6xKUU5Uc49tqenEec3-iE5KboWc0AMi8q7Bp6D130-sIgMVBD4YoqE0akwjywRx3-m6GNmy975tFv0OFC3dP08e-08crfwFuomjh2OF1O74obf-cnV11QRriiIyZQyTnJGv6f-POZGcs1RpSg0g4KcF4eHoe-r6InSimdSxUXaVKLG5BR07-F038ZES3OHjP3GJmZv7y02-2CC1EDR7xlPbhOA2jYqXS3-19jvwfW1LyBkUkWu77h0A9-NUx9DPVPdAG23twC36d7m0-q651j3ruP6MWlqrol2GBY2-Qd03dYPZrNOjnWnT2qm4S2-PVezO2pZk6FW1OxhgLZ0w5-p1juVCTxZGmrlikZlYOWp0-vSIxEeFximWG0iNkhphzZ3-e1C68052R8y2eQap1HiVDb-jdi66TYxFJVN2t1KKrSSn5-sTK5FgTfvvX821OShdVpr6-qBdMMeSfWE9W9VHRSt2fT0-2WhBFXUa2oVY8FFrfF1cm5-0NlaAoN9cvgS0QrtJuCNO5-vOt2HgCxcLFqcNFFjE0HN6/translate",

  targetLanguage: "cs", // "sk" | "cs" | "fi"
  userDataDir: path.join(__dirname, ".pw-memsource-profile"),

  headless: false,
  slowMo: 0,

  navigationTimeoutMs: 90000,
  defaultTimeoutMs: 12000,

  maxPasses: 500,
  maxRowsPerPass: 500,
  scrollStepPx: 1000,
  scrollWaitMs: 700,
  afterRowWaitMs: 180,

  deeplOutputTimeoutMs: 15000,
  deeplSettleMs: 300,
  deeplMaxAttemptsPerRow: 2,

  skipScores: new Set(["99", "100"]),
  skipAlreadyTranslated: true,
  confirmAfterFill: false,

  verbose: true,
};

function log(...args) {
  console.log(`[${new Date().toLocaleTimeString()}]`, ...args);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanText(s) {
  return (s || "").replace(/\s+/g, " ").trim();
}

function escapeCssAttrValue(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function makeRowKey(data) {
  return [
    data.segmentId || "",
    data.displayPosition || "",
    data.sourceText || "",
  ].join("|||");
}

async function launchContext() {
  const context = await chromium.launchPersistentContext(CONFIG.userDataDir, {
    headless: CONFIG.headless,
    slowMo: CONFIG.slowMo,
    viewport: { width: 1600, height: 1000 },
  });

  for (const page of context.pages()) {
    page.setDefaultTimeout(CONFIG.defaultTimeoutMs);
    page.setDefaultNavigationTimeout(CONFIG.navigationTimeoutMs);
  }

  context.on("page", (page) => {
    page.setDefaultTimeout(CONFIG.defaultTimeoutMs);
    page.setDefaultNavigationTimeout(CONFIG.navigationTimeoutMs);
  });

  return context;
}

async function safeGoto(page, url, attempts = 3) {
  let lastError = null;

  for (let i = 1; i <= attempts; i++) {
    try {
      log(`Navigating to page (attempt ${i}/${attempts})...`);
      await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: CONFIG.navigationTimeoutMs,
      });
      await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {});
      return;
    } catch (err) {
      lastError = err;
      log(`goto attempt ${i} failed: ${err.message}`);
      await sleep(1200);
    }
  }

  throw lastError;
}

async function openFreshUsablePage(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(CONFIG.defaultTimeoutMs);
  page.setDefaultNavigationTimeout(CONFIG.navigationTimeoutMs);
  return page;
}

async function openEditorPage(context) {
  const page = await openFreshUsablePage(context);
  await safeGoto(page, CONFIG.editorPageUrl);
  await sleep(1500);

  const iframe = page.locator("iframe").first();
  await iframe.waitFor({
    state: "visible",
    timeout: CONFIG.navigationTimeoutMs,
  });

  const handle = await iframe.elementHandle();
  if (!handle) throw new Error("Could not get editor iframe handle.");

  const frame = await handle.contentFrame();
  if (!frame) throw new Error("Could not access editor iframe.");

  return { page, frame };
}

async function openDeepLPage(context) {
  const targetUrl = `https://www.deepl.com/translator#en/${CONFIG.targetLanguage}/`;
  const page = await context.newPage();

  page.setDefaultTimeout(CONFIG.defaultTimeoutMs);
  page.setDefaultNavigationTimeout(CONFIG.navigationTimeoutMs);

  await safeGoto(page, targetUrl);

  const consentSelectors = [
    'button:has-text("Accept")',
    'button:has-text("Allow all")',
    'button:has-text("I agree")',
    '[data-testid="cookie-banner-accept-button"]',
  ];

  for (const sel of consentSelectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible()) {
        await btn.click();
        await sleep(200);
        break;
      }
    } catch {}
  }

  return page;
}

async function dismissEditorOverlays(frame) {
  const selectors = [
    'button:has-text("Got it")',
    'button:has-text("OK")',
    'button:has-text("Dismiss")',
    'button:has-text("Close")',
    '[aria-label="Close"]',
  ];

  for (const sel of selectors) {
    try {
      const btn = frame.locator(sel).first();
      if (await btn.isVisible()) {
        await btn.click();
        await sleep(120);
      }
    } catch {}
  }
}

async function getVisibleRowSnapshots(frame) {
  const rows = frame.locator(".segment-row[role='row']");

  return await rows.evaluateAll((elements) => {
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();

    return elements
      .map((el) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const visible =
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          style.opacity !== "0";

        if (!visible) return null;

        const sourceText = clean(
          el.querySelector(".twe_source .te_text_container")?.innerText || ""
        );

        const targetText = clean(
          el.querySelector(".twe_target .te_text_container")?.innerText || ""
        );

        let score = clean(
          el.querySelector(".twe_pretranslate .memory-result-score")?.innerText || ""
        );

        if (!score) {
          const pretranslateText = clean(
            el.querySelector(".twe_pretranslate")?.innerText || ""
          );
          if (/^\d{1,3}$/.test(pretranslateText)) score = pretranslateText;
        }

        const lockLabel = clean(
          el.querySelector(".lock_icon")?.getAttribute("aria-label") || ""
        );

        const confirmLabel = clean(
          el.querySelector(".twe_confirm_icon button")?.getAttribute("aria-label") || ""
        );

        const locked = /locked/i.test(lockLabel) && !/unlocked/i.test(lockLabel);
        const confirmed = /confirmed/i.test(confirmLabel);

        return {
          segmentId: el.getAttribute("id") || "",
          displayPosition: el.getAttribute("display-position") || "",
          sourceText,
          targetText,
          score,
          locked,
          confirmed,
        };
      })
      .filter(Boolean);
  });
}

function classifyRow(data, finishedKeys) {
  const key = makeRowKey(data);

  if (!data.sourceText) {
    return { skip: true, reason: "empty-source", key, final: true };
  }

  if (finishedKeys.has(key)) {
    return { skip: true, reason: "already-finished", key, final: true };
  }

  if (data.locked) {
    return { skip: true, reason: "locked", key, final: true };
  }

  if (data.score && CONFIG.skipScores.has(data.score)) {
    return { skip: true, reason: `score-${data.score}`, key, final: true };
  }

  if (CONFIG.skipAlreadyTranslated && data.targetText) {
    return { skip: true, reason: "already-has-target", key, final: true };
  }

  return { skip: false, reason: "", key, final: false };
}

async function firstVisibleLocator(page, selectors) {
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    try {
      if ((await loc.count()) && (await loc.isVisible())) {
        return loc;
      }
    } catch {}
  }
  return null;
}

async function readLocatorText(loc) {
  if (!loc) return "";
  try {
    return cleanText(await loc.innerText());
  } catch {}
  try {
    return cleanText(await loc.inputValue());
  } catch {}
  try {
    return cleanText(await loc.textContent());
  } catch {}
  return "";
}

async function getDeepLSourceLocator(page) {
  const selectors = [
    '[data-testid="translator-source-input"] [contenteditable="true"]',
    '[data-testid="translator-source-input"] textarea',
    '[contenteditable="true"][role="textbox"]',
    'textarea[dl-test="translator-source-input"]',
    "d-textarea textarea",
    "textarea",
  ];
  return await firstVisibleLocator(page, selectors);
}

async function getDeepLOutputLocator(page) {
  const selectors = [
    '[data-testid="translator-target-input"] [contenteditable="true"]',
    '[data-testid="translator-target-input"] textarea',
    '[data-testid="translator-target-text"]',
    '[contenteditable="true"][aria-label*="translation" i]',
  ];
  return await firstVisibleLocator(page, selectors);
}

async function clearAndSetDeepLSource(page, text) {
  const input = await getDeepLSourceLocator(page);
  if (!input) throw new Error("DeepL input field not found");

  await input.click().catch(() => {});
  await sleep(60);

  try {
    await input.fill("");
  } catch {
    await page.keyboard.press("Control+A").catch(() => {});
    await page.keyboard.press("Backspace").catch(() => {});
  }

  await sleep(60);

  try {
    await input.fill(text);
  } catch {
    await input.click().catch(() => {});
    await page.keyboard.insertText(text);
  }

  await sleep(CONFIG.deeplSettleMs);
}

async function verifyDeepLSource(page, expectedText) {
  const input = await getDeepLSourceLocator(page);
  if (!input) return false;

  const actual = await readLocatorText(input);
  if (!actual) return false;

  return actual === expectedText || actual.includes(expectedText) || expectedText.includes(actual);
}

async function waitForDeepLOutput(page, sourceText, previousSourceText) {
  const start = Date.now();
  let lastValue = "";

  while (Date.now() - start < CONFIG.deeplOutputTimeoutMs) {
    const outputLoc = await getDeepLOutputLocator(page);
    if (outputLoc) {
      const value = await readLocatorText(outputLoc);

      if (value) {
        lastValue = value;

        const isNotSameAsSource = value !== sourceText;

        // Important fix:
        // Only require "different from previous output" when the current source text
        // is different from the previous source text.
        const mustDifferFromPrevious = !!previousSourceText && previousSourceText !== sourceText;
        const passesPreviousCheck = !mustDifferFromPrevious || value !== lastValue;

        if (isNotSameAsSource) {
          // Wait briefly once more to avoid grabbing a transient stale value.
          await sleep(350);

          const outputLoc2 = await getDeepLOutputLocator(page);
          const confirmedValue = outputLoc2 ? await readLocatorText(outputLoc2) : value;

          if (confirmedValue && confirmedValue === value) {
            if (!mustDifferFromPrevious || confirmedValue !== statefulLastDeepLOutputHack.previousOutput) {
              return confirmedValue;
            }
          }
        }
      }
    }

    await sleep(250);
  }

  throw new Error(`DeepL output timeout. Last output: "${lastValue}"`);
}

// small state holder for final duplicate-output comparison after reconfirmation
const statefulLastDeepLOutputHack = {
  previousOutput: "",
};

async function translateWithDeepL(page, text, previousSourceText, previousOutput) {
  statefulLastDeepLOutputHack.previousOutput = previousOutput || "";

  for (let attempt = 1; attempt <= CONFIG.deeplMaxAttemptsPerRow; attempt++) {
    try {
      await clearAndSetDeepLSource(page, text);

      const sourceOk = await verifyDeepLSource(page, text);
      if (!sourceOk) {
        throw new Error("DeepL source verification failed");
      }

      return await waitForDeepLOutput(page, text, previousSourceText);
    } catch (err) {
      if (attempt === CONFIG.deeplMaxAttemptsPerRow) throw err;
      log(`DeepL attempt ${attempt} failed: ${err.message}. Retrying...`);
      await sleep(700);
    }
  }

  throw new Error("Unexpected DeepL translation failure");
}

async function findRowLocator(frame, data) {
  const escapedId = escapeCssAttrValue(data.segmentId || "");
  if (escapedId) {
    const byId = frame.locator(`.segment-row[role="row"]#${escapedId}`).first();
    try {
      if ((await byId.count()) && (await byId.isVisible())) return byId;
    } catch {}
  }

  if (data.displayPosition) {
    const escapedPos = escapeCssAttrValue(data.displayPosition);
    const byPos = frame
      .locator(`.segment-row[role="row"][display-position="${escapedPos}"]`)
      .first();
    try {
      if ((await byPos.count()) && (await byPos.isVisible())) {
        const src = cleanText(
          await byPos.locator(".twe_source .te_text_container").first().innerText().catch(() => "")
        );
        if (!data.sourceText || src === data.sourceText) return byPos;
      }
    } catch {}
  }

  const rows = frame.locator('.segment-row[role="row"]');
  const count = await rows.count();

  for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    try {
      if (!(await row.isVisible())) continue;

      const sourceText = cleanText(
        await row.locator(".twe_source .te_text_container").first().innerText().catch(() => "")
      );
      const segmentId = cleanText(await row.getAttribute("id"));
      const displayPosition = cleanText(await row.getAttribute("display-position"));

      const sameSource = sourceText === data.sourceText;
      const sameId = data.segmentId && segmentId === data.segmentId;
      const samePos = data.displayPosition && displayPosition === data.displayPosition;

      if (sameId || (samePos && sameSource) || sameSource) {
        return row;
      }
    } catch {}
  }

  return null;
}

async function verifyRowStillMatches(row, expected) {
  const sourceText = cleanText(
    await row.locator(".twe_source .te_text_container").first().innerText().catch(() => "")
  );
  const segmentId = cleanText(await row.getAttribute("id"));
  const displayPosition = cleanText(await row.getAttribute("display-position"));

  const sameSource = sourceText === expected.sourceText;
  const sameId = !expected.segmentId || segmentId === expected.segmentId;
  const samePos = !expected.displayPosition || displayPosition === expected.displayPosition;

  return sameSource && sameId && samePos;
}

async function activateTargetAndFill(frame, row, translatedText) {
  const page = frame.page();
  const targetWrapper = row.locator(".twe_target").first();

  await targetWrapper.scrollIntoViewIfNeeded().catch(() => {});
  await targetWrapper.click({ force: true });
  await sleep(120);

  const editableCandidates = [
    row.locator(".twe_target input.twe-main-input").first(),
    row.locator(".twe_target textarea").first(),
    row.locator(".twe_target [contenteditable='true']").first(),
  ];

  let editor = null;
  for (const candidate of editableCandidates) {
    try {
      if ((await candidate.count()) && (await candidate.isVisible())) {
        editor = candidate;
        break;
      }
    } catch {}
  }

  if (!editor) {
    throw new Error("Target editor not found on selected row");
  }

  await editor.click({ force: true }).catch(() => {});
  await sleep(80);

  try {
    await editor.fill("");
    await sleep(50);
    await editor.fill(translatedText);
  } catch {
    await page.keyboard.press("Control+A").catch(() => {});
    await sleep(40);
    await page.keyboard.press("Backspace").catch(() => {});
    await sleep(40);
    await page.keyboard.insertText(translatedText);
  }

  await sleep(120);

  await row.locator(".twe_source").first().click({ force: true }).catch(() => {});
  await sleep(120);
}

async function verifyRowFilled(row, expectedText) {
  const targetText = cleanText(
    await row.locator(".twe_target .te_text_container").first().innerText().catch(() => "")
  );

  if (!targetText) return false;
  if (targetText === expectedText) return true;

  return targetText.includes(expectedText) || expectedText.includes(targetText);
}

async function confirmRow(row) {
  const btn = row.locator(".twe_confirm_icon button[aria-label='Not confirmed']").first();
  try {
    if (await btn.isVisible()) {
      await btn.click();
      await sleep(80);
    }
  } catch {}
}

async function processOneRow(frame, deeplPage, data, finishedKeys, state) {
  const decision = classifyRow(data, finishedKeys);

  if (decision.skip) {
    if (decision.final) finishedKeys.add(decision.key);
    return { status: "skip", reason: decision.reason };
  }

  if (CONFIG.verbose) {
    log(
      `Row ${data.displayPosition || "?"} | score=${data.score || "-"} | source="${data.sourceText.slice(0, 100)}"`
    );
  }

  const translated = await translateWithDeepL(
    deeplPage,
    data.sourceText,
    state.lastSourceText,
    state.lastDeepLOutput
  );

  const row = await findRowLocator(frame, data);
  if (!row) {
    throw new Error("Could not relocate row before fill");
  }

  const stillMatches = await verifyRowStillMatches(row, data);
  if (!stillMatches) {
    throw new Error("Row changed before fill; aborting this row");
  }

  await activateTargetAndFill(frame, row, translated);

  if (CONFIG.confirmAfterFill) {
    await confirmRow(row);
  }

  await sleep(120);

  const filledOk = await verifyRowFilled(row, translated);
  if (!filledOk) {
    throw new Error("Post-fill verification failed");
  }

  state.lastSourceText = data.sourceText;
  state.lastDeepLOutput = translated;
  finishedKeys.add(decision.key);

  return { status: "done", translated };
}

async function scrollEditor(frame) {
  try {
    await frame.locator("body").evaluate((_, step) => {
      window.scrollBy(0, step);
    }, CONFIG.scrollStepPx);
  } catch {
    await frame.page().mouse.wheel(0, CONFIG.scrollStepPx);
  }

  await sleep(CONFIG.scrollWaitMs);
}

async function chooseNextCandidate(frame, finishedKeys) {
  const snapshots = await getVisibleRowSnapshots(frame);

  for (const snap of snapshots) {
    const decision = classifyRow(snap, finishedKeys);
    if (!decision.skip) {
      return { candidate: snap, snapshots };
    }
    if (decision.final) {
      finishedKeys.add(decision.key);
    }
  }

  return { candidate: null, snapshots };
}

async function main() {
  const context = await launchContext();

  try {
    const { frame } = await openEditorPage(context);
    await dismissEditorOverlays(frame);

    const deeplPage = await openDeepLPage(context);

    log("Make sure Memsource/Phrase and DeepL are already logged in.");
    log(`Target language: ${CONFIG.targetLanguage}`);
    log("Starting in 3 seconds...");
    await sleep(3000);

    const finishedKeys = new Set();
    const state = {
      lastSourceText: "",
      lastDeepLOutput: "",
    };

    let totalDone = 0;

    for (let pass = 1; pass <= CONFIG.maxPasses; pass++) {
      log(`--- Pass ${pass}/${CONFIG.maxPasses} ---`);

      let doneThisPass = 0;
      let checkedThisPass = 0;

      while (checkedThisPass < CONFIG.maxRowsPerPass) {
        const { candidate, snapshots } = await chooseNextCandidate(frame, finishedKeys);

        if (!snapshots.length) {
          log("No visible rows found.");
          break;
        }

        if (!candidate) {
          break;
        }

        checkedThisPass++;

        try {
          const result = await processOneRow(
            frame,
            deeplPage,
            candidate,
            finishedKeys,
            state
          );

          if (result.status === "done") {
            doneThisPass++;
            totalDone++;
            log(`Translated. Total: ${totalDone}`);
          } else {
            log(`Skipped: ${result.reason}`);
          }
        } catch (err) {
          log(`Row failed: ${err.message}`);
        }

        await sleep(CONFIG.afterRowWaitMs);
      }

      log(`Pass ${pass} finished. New translations: ${doneThisPass}`);
      await scrollEditor(frame);
    }

    log(`Finished. Total translated rows: ${totalDone}`);
  } catch (err) {
    console.error("Fatal error:", err);
  }
}

main();
