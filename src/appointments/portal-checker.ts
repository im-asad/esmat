import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import chromium from '@sparticuz/chromium';
import puppeteer, { type LaunchOptions, type Page } from 'puppeteer-core';
import { classifyAppointmentPage, sendAppointmentReviewEmail } from './page-monitor.mjs';
import { decrypt } from '@/server/crypto';
import { db } from '@/server/db';
import { safeBrowserStartupDetail, safeWorkerErrorDetail, safeWorkerErrorReason } from './error-reason';

export const PORTAL_BASE_URL = process.env.ICP_BASE_URL || 'https://icp.administracionelectronica.gob.es/icpplustieb';
const TIMEOUT_MS = 25_000;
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

async function clickAndWait(page: Page, selector: string) {
  await page.waitForSelector(selector, { visible: true, timeout: TIMEOUT_MS });
  await dismissCookieNotice(page);
  const covered = await page.$eval(selector, (element) => {
    element.scrollIntoView({ block: 'center' });
    const box = element.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return !top || !(element === top || element.contains(top));
  });
  const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS })
    .then(() => true, () => false);
  // A mouse click would hit whatever covers the button, so activate the button itself.
  if (covered) await page.$eval(selector, (element) => (element as HTMLElement).click());
  else await page.click(selector);
  if (!(await navigation)) throw new ReviewRequired('page-did-not-advance');
}

/** Visible text plus button captions, which innerText leaves out for <input> buttons. */
async function pageText(page: Page) {
  return page.evaluate(() => [
    document.body?.innerText ?? '',
    ...Array.from(document.querySelectorAll<HTMLInputElement>('input[type="button"], input[type="submit"]'), (input) => input.value),
  ].join('\n'));
}

async function requireExpectedPage(page: Page, marker: string) {
  const text = normalized(await pageText(page));
  if (/captcha|codigo de verificacion|verificacion de seguridad|access denied|acceso denegado/i.test(text)) {
    throw new ReviewRequired('captcha-or-access-check');
  }
  if (!text.includes(normalized(marker))) throw new ReviewRequired('unexpected-portal-page');
}

async function chooseProcedure(page: Page, procedureLabel: string) {
  const wanted = normalized(procedureLabel);
  const phrase = wanted.includes('presentacion de documentos')
    ? 'presentacion de documentos'
    : wanted.includes('toma de huellas')
      ? 'toma de huellas'
      : null;
  if (!phrase) throw new ReviewRequired('unsupported-procedure');

  // The page has separate immigration-office and police lists; the procedure is in one of them.
  await page.waitForFunction((target) => Array.from(document.querySelectorAll('option')).some((item) => (
    item.value && (item.textContent || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase().includes(target)
  )), { timeout: TIMEOUT_MS }, phrase).catch(() => { throw new ReviewRequired('procedure-option-not-found'); });

  const selected = await page.evaluate((target) => {
    const selects = Array.from(document.querySelectorAll('select'));
    for (const select of selects) {
      const option = Array.from(select.options).find((item) => {
        const text = (item.textContent || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase();
        return text.includes(target);
      });
      if (!option || !option.value) continue;
      select.value = option.value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return false;
  }, phrase);
  if (!selected) throw new ReviewRequired('procedure-option-not-found');
  await clickAndWait(page, '#btnAceptar');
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
    if (process.env.NODE_ENV !== 'production') console.log(`  → ${nextPhase.replace(/-/g, ' ')}`);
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
      const answer = ['alert', 'beforeunload'].includes(dialog.type()) ? dialog.accept() : dialog.dismiss();
      void answer.catch(() => undefined);
    });

    setPhase('open-procedure-page');
    await page.goto(`${PORTAL_BASE_URL.replace(/\/$/, '')}${PROCEDURE_PAGE_PATH}`, { waitUntil: 'domcontentloaded' });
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
