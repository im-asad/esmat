import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import chromium from '@sparticuz/chromium';
import puppeteer, { TimeoutError, type Frame, type LaunchOptions, type Page } from 'puppeteer-core';
import { classifyAppointmentPage, sendAppointmentReviewEmail } from './page-monitor.mjs';
import { findProcedure, PROCEDURES, type Procedure } from './procedures';
import { decrypt } from '@/server/crypto';
import { db } from '@/server/db';
import { safeBrowserStartupDetail, safeWorkerErrorDetail, safeWorkerErrorReason } from './error-reason';

export const PORTAL_BASE_URL = process.env.ICP_BASE_URL || 'https://icp.administracionelectronica.gob.es/icpplustieb';
const TIMEOUT_MS = 25_000;
const SCRIPTS_WAIT_MS = 10_000;
const SELECTION_SETTLE_MS = 500;
const SELECTION_ATTEMPTS = 5;
const ALERT_GRACE_MS = 1_500;
// Where the portal lands after choosing Barcelona. Starting here skips the province page.
const PROCEDURE_PAGE_PATH = '/citar?p=8&locale=es';

type CheckRequest = {
  id: string;
  customerNameCiphertext: string;
  nieCiphertext: string;
  nationalityCiphertext: string;
  procedureLabel: string;
};

type CheckResult = { status: 'SUCCEEDED' | 'NEEDS_REVIEW'; state: string };

const FINAL_PAGE_PAUSE_MS = 10_000;

function showBrowser() {
  return process.env.NODE_ENV !== 'production' && process.env.CHECKER_SHOW_BROWSER === '1';
}

/** Vercel uses the bundled Linux Chromium; local development uses the installed Chrome. */
function localChromeOptions(): LaunchOptions | null {
  if (process.env.NODE_ENV === 'production') return null;
  const show = showBrowser();
  return {
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' as const }),
    defaultViewport: { width: 1280, height: 800 },
    headless: !show,
    slowMo: show ? 100 : 0,
  };
}

async function bundledChromiumOptions(setPhase: (phase: string) => void): Promise<LaunchOptions> {
  setPhase('extract-chromium-binary');
  const executablePath = await chromium.executablePath();
  setPhase('prepare-chromium-arguments');
  const args = await puppeteer.defaultArgs({ args: chromium.args, headless: 'shell' });
  return { args, defaultViewport: { width: 1280, height: 800 }, executablePath, headless: 'shell' };
}

class ReviewRequired extends Error {
  constructor(readonly state: string) {
    super(state);
  }
}

/** Progress for local runs only; production logs stay free of page details. */
function logStep(message: string) {
  if (process.env.NODE_ENV !== 'production') console.log(`  → ${message}`);
}

function normalized(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase();
}

/** Chrome's translation prompt also rewrites page text, which would break the Spanish text checks. */
async function createLocalProfile() {
  const directory = await mkdtemp(join(tmpdir(), 'esmat-chrome-'));
  await mkdir(join(directory, 'Default'));
  await writeFile(join(directory, 'Default', 'Preferences'), JSON.stringify({
    translate: { enabled: false },
    intl: { accept_languages: 'es-ES,es' },
  }));
  return directory;
}

/** Close the portal's cookie notice, which can sit on top of the buttons. */
async function dismissCookieNotice(page: Page) {
  await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('#cookie-law-info-bar');
    if (!bar || bar.offsetHeight === 0) return;
    document.querySelector<HTMLElement>('#cookie_action_close_header')?.click();
    bar.style.display = 'none';
  });
}

/** Print whatever the portal is showing when it refuses to continue. */
async function logPortalMessages(page: Page) {
  if (process.env.NODE_ENV === 'production') return;
  const messages = await page.$$eval('.jconfirm-box, .error_list li, .mf-msg__error', (elements) => elements
    .filter((element) => (element as HTMLElement).offsetHeight > 0)
    .map((element) => (element as HTMLElement).innerText.replace(/\s+/g, ' ').trim())).catch(() => []);
  for (const message of messages) logStep(`portal shows: ${message}`);
}

async function clickAndWait(page: Page, selector: string) {
  await page.waitForSelector(selector, { visible: true, timeout: TIMEOUT_MS });
  await dismissCookieNotice(page);

  let navigated = false;
  const onNavigated = (frame: Frame) => { if (frame === page.mainFrame()) navigated = true; };
  page.on('framenavigated', onNavigated);
  // An alert instead of a new page means the portal refused, so do not wait for the full timeout.
  let onAlert: () => void = () => undefined;
  const refused = new Promise<void>((resolve) => { onAlert = () => { setTimeout(resolve, ALERT_GRACE_MS); }; });
  page.on('dialog', onAlert);
  try {
    const loaded = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS }).catch(() => undefined);
    logStep(`click ${selector}`);
    // Activate the element itself: the portal scrolls while loading, so screen coordinates can miss it.
    await page.$eval(selector, (element) => (element as HTMLElement).click());
    await Promise.race([loaded, refused]);
    if (navigated) await loaded;
  } finally {
    page.off('dialog', onAlert);
    page.off('framenavigated', onNavigated);
  }
  if (!navigated) {
    await logPortalMessages(page);
    throw new ReviewRequired('page-did-not-advance');
  }
}

/** The portal's start-up scripts reset form fields, so let them finish before filling anything in. */
async function waitForPageScripts(page: Page) {
  await page.waitForFunction(() => {
    const { jQuery } = window as unknown as { jQuery?: { isReady?: boolean } };
    return document.readyState !== 'loading' && (!jQuery || jQuery.isReady === true);
  }, { polling: 100, timeout: SCRIPTS_WAIT_MS }).catch(() => undefined);
}

/** Visible text plus button captions, which innerText leaves out for <input> buttons. */
async function pageText(page: Page) {
  return page.evaluate(() => [
    document.body?.innerText ?? '',
    ...Array.from(document.querySelectorAll<HTMLInputElement>('input[type="button"], input[type="submit"]'), (input) => input.value),
  ].join('\n'));
}

async function requireNoAccessCheck(page: Page) {
  const text = normalized(await pageText(page));
  if (/captcha|codigo de verificacion|verificacion de seguridad|access denied|acceso denegado|requested url was rejected/.test(text)) {
    throw new ReviewRequired('captcha-or-access-check');
  }
  return text;
}

async function requireExpectedPage(page: Page, marker: string) {
  const text = await requireNoAccessCheck(page);
  if (!text.includes(normalized(marker))) throw new ReviewRequired('unexpected-portal-page');
}

async function chooseProcedure(page: Page, procedureLabel: string) {
  const procedure = findProcedure(procedureLabel);
  if (!procedure) throw new ReviewRequired('unsupported-procedure');

  // Immigration-office and police procedures are separate lists named tramiteGrupo[n].
  const listSelector = 'select[id^="tramiteGrupo"], select[id="tramite"]';
  const listsReady = await page.waitForSelector(listSelector, { visible: true, timeout: TIMEOUT_MS }).catch(() => null);
  if (!listsReady) {
    await requireNoAccessCheck(page);
    throw new ReviewRequired('procedure-list-not-found');
  }
  await waitForPageScripts(page);

  const options = await page.$$eval(listSelector, (selects) => selects.flatMap((element) => {
    const select = element as HTMLSelectElement;
    return Array.from(select.options)
      .filter((option) => option.value && option.value !== '-1')
      .map((option) => ({ listId: select.id, value: option.value, text: (option.textContent ?? '').trim() }));
  }));
  const missing = PROCEDURES.filter((item) => !options.some((option) => option.listId === item.listId && option.value === item.value));
  if (missing.length > 0) {
    logStep(`not offered: ${missing.map((item) => `${item.value} "${item.label}"`).join(', ')}. The portal lists:\n${options.map((option) => `      - ${option.value} ${option.text}`).join('\n')}`);
  }
  if (missing.includes(procedure)) throw new ReviewRequired('procedure-not-offered');

  // Fill in both lists. If the portal does not accept the pair, continue with the requested procedure alone.
  if (missing.length === 0) {
    if (await selectProcedures(page, PROCEDURES)) {
      try {
        await clickAndWait(page, '#btnAceptar');
        return;
      } catch (error) {
        if (!(error instanceof ReviewRequired)) throw error;
        logStep('the portal did not accept both procedures, continuing with the requested one');
      }
    } else {
      logStep('the portal cleared one of the lists, continuing with the requested procedure');
    }
  }
  if (!(await selectProcedures(page, [procedure]))) throw new ReviewRequired('procedure-selection-reset');
  await clickAndWait(page, '#btnAceptar');
}

/**
 * Choose exactly these procedures and confirm the portal keeps them.
 * Each list's change script clears the other list, so run it once per list and then restore
 * the values without running it again. Re-selecting normally would clear the lists in turn forever.
 */
async function selectProcedures(page: Page, wanted: readonly Procedure[]) {
  const expected = PROCEDURES.map((procedure) => ({
    listId: procedure.listId,
    value: wanted.includes(procedure) ? procedure.value : '-1',
  }));
  for (const procedure of wanted) await page.select(`select[id="${procedure.listId}"]`, procedure.value);

  for (let attempt = 0; attempt < SELECTION_ATTEMPTS; attempt += 1) {
    await page.evaluate((items) => {
      for (const { listId, value } of items) {
        const list = document.getElementById(listId);
        if (list instanceof HTMLSelectElement && list.value !== value) list.value = value;
      }
    }, expected);
    await new Promise((resolve) => setTimeout(resolve, SELECTION_SETTLE_MS));
    const kept = await page.evaluate((items) => items.every(({ listId, value }) => {
      const list = document.getElementById(listId);
      return list instanceof HTMLSelectElement ? list.value === value : value === '-1';
    }), expected);
    if (kept) {
      for (const procedure of wanted) logStep(`selected ${procedure.value} "${procedure.label}"`);
      return true;
    }
    logStep('the portal reset the lists, restoring the selection');
  }
  return false;
}

async function findLabeledControl(page: Page, pattern: RegExp, tagName: string) {
  return page.evaluate(({ source, flags, tag }) => {
    const pattern = new RegExp(source, flags);
    const elements = Array.from(document.querySelectorAll(tag));
    for (const element of elements) {
      const input = element as HTMLInputElement | HTMLSelectElement;
      const label = input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)?.textContent : '';
      const description = [label, input.getAttribute('aria-label'), input.getAttribute('placeholder'), input.id, input.getAttribute('name')].join(' ');
      if (pattern.test(description)) return input.id || input.getAttribute('name') || null;
    }
    for (const element of elements) {
      const input = element as HTMLInputElement | HTMLSelectElement;
      const nearby = input.closest('tr, .form-group, .form-row, .form-item, .mf-form--row')?.textContent ?? '';
      if (pattern.test(nearby)) return input.id || input.getAttribute('name') || null;
    }
    return null;
  }, { source: pattern.source, flags: pattern.flags, tag: tagName });
}

async function setInputValue(page: Page, idOrName: string, value: string) {
  const ok = await page.evaluate(({ key, nextValue }) => {
    const element = document.getElementById(key) ?? document.querySelector(`[name="${CSS.escape(key)}"]`);
    if (!(element instanceof HTMLInputElement)) return false;
    element.value = nextValue;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, { key: idOrName, nextValue: value });
  if (!ok) throw new ReviewRequired('identity-field-not-found');
}

async function enterIdentity(
  page: Page,
  values: { name: string; nie: string; nationality: string },
  setPhase: (phase: string) => void,
) {
  setPhase('verify-identity-page');
  await requireExpectedPage(page, 'N.I.E.');
  const nieKey = await findLabeledControl(page, /\bnie\b|n\.?i\.?e\.?|documento|txtidcitado/i, 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="radio"]):not([type="checkbox"])');
  const nameKey = await findLabeledControl(page, /nombre|apellidos/i, 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="radio"]):not([type="checkbox"])');
  const nationalityKey = await findLabeledControl(page, /nacionalidad|pais/i, 'select');
  if (!nieKey || !nameKey || !nationalityKey) throw new ReviewRequired('identity-fields-not-found');

  await waitForPageScripts(page);
  setPhase('fill-identity-fields');
  await setInputValue(page, nieKey, values.nie);
  await setInputValue(page, nameKey, values.name);
  const wanted = normalized(values.nationality);
  const selected = await page.evaluate(({ key, target }) => {
    const select = document.getElementById(key) ?? document.querySelector(`select[name="${CSS.escape(key)}"]`);
    if (!(select instanceof HTMLSelectElement)) return false;
    const option = Array.from(select.options).find((item) => {
      const text = (item.textContent || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase();
      return text === target && Boolean(item.value);
    });
    if (!option) return false;
    select.value = option.value;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, { key: nationalityKey, target: wanted });
  if (!selected) throw new ReviewRequired('nationality-option-not-found');

  setPhase('submit-identity');
  await clickAndWait(page, '#btnEnviar');
  setPhase('validate-identity');
  const reviewButton = await page.$eval('#btnEnviar', (element) => {
    const control = element as HTMLInputElement | HTMLButtonElement;
    return control instanceof HTMLInputElement ? control.value : control.innerText;
  }).catch(() => '');
  if (!normalized(reviewButton).includes('solicitar cita')) throw new ReviewRequired('unexpected-validation-page');
  const review = normalized(await pageText(page));
  if (!review.includes(normalized(values.nie)) || !review.includes(normalized(values.name))) {
    throw new ReviewRequired('identity-review-mismatch');
  }
  setPhase('request-appointment-page');
  await clickAndWait(page, '#btnEnviar');
  setPhase('verify-appointment-page');
  await requireExpectedPage(page, 'Paso 1 de 5');
}

async function recordAndNotify(requestId: string, state: string, fingerprint: string) {
  const availability = `${state}:${fingerprint}`;
  const previous = await db.availabilityObservation.findFirst({
    where: { requestId },
    orderBy: { observedAt: 'desc' },
    select: { availability: true },
  });
  if (previous?.availability === availability) return;
  const observation = await db.availabilityObservation.create({
    data: { requestId, availability, source: 'vercel-browser' },
  });
  if (state === 'known-empty') return;

  if (state !== 'possible-availability') {
    const recentSameAlert = await db.availabilityObservation.findFirst({
      where: { id: { not: observation.id }, availability, observedAt: { gte: new Date(Date.now() - 6 * 60 * 60 * 1000) } },
      select: { id: true },
    });
    if (recentSameAlert) return;
  }

  const recipients = (process.env.ADMIN_EMAILS ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  const notification = await db.adminNotification.create({
    data: { observationId: observation.id, recipient: recipients.join(',') },
  });
  try {
    await sendAppointmentReviewEmail({ state, fingerprint, requestId });
    await db.adminNotification.update({ where: { id: notification.id }, data: { status: 'SENT', sentAt: new Date() } });
  } catch {
    await db.adminNotification.update({ where: { id: notification.id }, data: { status: 'FAILED', errorCode: 'SMTP_DELIVERY_FAILED' } });
    throw new ReviewRequired('admin-email-failed');
  }
}

export async function checkPortalAppointment(request: CheckRequest): Promise<CheckResult> {
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
  let phase = 'decrypt-identity';
  let profileDirectory: string | undefined;
  const setPhase = (nextPhase: string) => {
    phase = nextPhase;
    logStep(nextPhase.replace(/-/g, ' '));
  };
  try {
    const values = {
      name: decrypt(request.customerNameCiphertext),
      nie: decrypt(request.nieCiphertext),
      nationality: decrypt(request.nationalityCiphertext),
    };
    const localOptions = localChromeOptions();
    if (localOptions) profileDirectory = await createLocalProfile();
    const launchOptions = localOptions
      ? { ...localOptions, userDataDir: profileDirectory }
      : await bundledChromiumOptions(setPhase);
    setPhase('launch-chromium-process');
    browser = await puppeteer.launch(launchOptions);
    setPhase('create-browser-page');
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(TIMEOUT_MS);
    page.setDefaultTimeout(TIMEOUT_MS);
    // An unanswered JavaScript pop-up freezes the page. Acknowledge alerts and decline anything else.
    page.on('dialog', (dialog) => {
      logStep(`portal message: ${dialog.message()}`);
      const answer = ['alert', 'beforeunload'].includes(dialog.type()) ? dialog.accept() : dialog.dismiss();
      void answer.catch(() => undefined);
    });

    setPhase('open-procedure-page');
    await page.goto(`${PORTAL_BASE_URL.replace(/\/$/, '')}${PROCEDURE_PAGE_PATH}`, { waitUntil: 'domcontentloaded' })
      // A slow third-party script can hold up loading after the form is already usable.
      .catch((error) => { if (!(error instanceof TimeoutError)) throw error; });
    setPhase('select-procedure');
    await chooseProcedure(page, request.procedureLabel);

    setPhase('verify-no-clave-page');
    await requireExpectedPage(page, 'Presentación sin Cl@ve');
    setPhase('open-no-clave-flow');
    await clickAndWait(page, '#btnEntrar');
    await enterIdentity(page, values, setPhase);

    setPhase('read-appointment-page');
    const html = await page.content();
    setPhase('classify-appointment-page');
    const result = classifyAppointmentPage(html);
    setPhase('record-appointment-observation');
    await recordAndNotify(request.id, result.state, result.fingerprint);
    if (result.shouldNotify) return { status: 'NEEDS_REVIEW', state: result.state };
    return { status: 'SUCCEEDED', state: result.state };
  } catch (error) {
    const state = error instanceof ReviewRequired ? `${error.state}-at-${phase}` : safeWorkerErrorReason(error, phase);
    if (!(error instanceof ReviewRequired)) {
      const candidate = error as { name?: unknown; code?: unknown } | null;
      console.error('[appointment-checker] portal task needs review', {
        requestId: request.id,
        reason: state,
        phase,
        errorName: typeof candidate?.name === 'string' ? candidate.name : 'UnknownError',
        errorCode: typeof candidate?.code === 'string' ? candidate.code : undefined,
        detail: (phase.includes('chromium') || phase === 'create-browser-page')
          ? safeBrowserStartupDetail(error) ?? safeWorkerErrorDetail(error)
          : safeWorkerErrorDetail(error),
      });
    }
    const fingerprint = state;
    await recordAndNotify(request.id, state, fingerprint);
    return { status: 'NEEDS_REVIEW', state };
  } finally {
    // Leave the last page visible long enough to see where the check ended.
    if (browser?.connected && showBrowser()) await new Promise((resolve) => setTimeout(resolve, FINAL_PAGE_PAUSE_MS));
    await browser?.close().catch(() => undefined);
    if (profileDirectory) await rm(profileDirectory, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}
